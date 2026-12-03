// Progression League — Cloudflare Worker API
// Static frontend is served from /public via the ASSETS binding; everything under /api/* lands here.

import { parseList, deckCards, tally, normName, countCards, BASICS } from '../public/js/cardlist.js';

import { planCycle, podSizes, pairWeights, pairKey, cycleWindow, addDays, shuffle } from './pods.js';

const SESSION_DAYS = 30;
const LEGACY_ITER = 100000;          // hashes written before iterations were stored
const LOGIN_WINDOW_MIN = 15;
const LOGIN_LIMIT_USER = 8;          // failed logins per username per window
const LOGIN_LIMIT_IP = 30;           // failed logins per IP per window
const REGISTER_LIMIT_IP = 10;        // bad league codes per IP per window

// ---------------------------------------------------------------- helpers
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: {
    'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
const bad = (msg) => { throw new HttpError(400, msg); };
const need = (cond, status, msg) => { if (!cond) throw new HttpError(status, msg); };

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const randToken = (bytes = 32) => {
  const a = new Uint8Array(bytes); crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
};
const sha256hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
  .map(b => b.toString(16).padStart(2, '0')).join('');
function safeEqual(a, b) {
  a = String(a); b = String(b);
  let r = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) r |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return r === 0;
}

// Passwords: PBKDF2-SHA256. New hashes are stored as "pbkdf2$<iterations>$<base64>" so the cost can change later.
const iterationsFor = (env) => Math.min(100000, Math.max(10000, +(env.PBKDF2_ITERATIONS || 100000))); // Workers caps PBKDF2 at 100k
async function pbkdf2(password, saltB64, iterations) {
  const salt = Uint8Array.from(atob(saltB64), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256));
}
async function makePassword(env, password) {
  const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
  const it = iterationsFor(env);
  return { hash: `pbkdf2$${it}$${await pbkdf2(password, salt, it)}`, salt };
}
async function checkPassword(stored, salt, password) {
  const m = /^pbkdf2\$(\d+)\$(.+)$/.exec(stored || '');
  const it = m ? +m[1] : LEGACY_ITER, want = m ? m[2] : stored;
  return { ok: safeEqual(await pbkdf2(password, salt, it), want || ''), iterations: it };
}
const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);
const intOrNull = (v) => (v === '' || v == null || isNaN(+v) ? null : Math.trunc(+v));
const isUrl = (v) => !v || /^https?:\/\/[^\s<>"']+$/i.test(v);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v + 'T00:00:00Z'));
const today = () => new Date().toISOString().slice(0, 10);
const clientIp = (req) => req.headers.get('cf-connecting-ip') || 'unknown';

// ---------------------------------------------------------------- db helpers
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = (db, sql, ...p) => db.prepare(sql).bind(...p).first();
const run = (db, sql, ...p) => db.prepare(sql).bind(...p).run();
const stmt = (db, sql, ...p) => db.prepare(sql).bind(...p);

async function audit(db, userId, action, detail = '') {
  await run(db, 'INSERT INTO audit_log (user_id, action, detail) VALUES (?,?,?)', userId ?? null, action, String(detail).slice(0, 1000));
}

// ---------------------------------------------------------------- rate limiting (D1-backed, fixed window)
async function overLimit(db, checks) {
  for (const [key, limit] of checks) {
    const r = await one(db, `SELECT count FROM login_attempts WHERE key = ? AND window_start >= datetime('now', '-${LOGIN_WINDOW_MIN} minutes')`, key);
    if (r && r.count >= limit) return true;
  }
  return false;
}
async function countFailure(db, keys) {
  await db.batch(keys.map((k) => stmt(db, `INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start < datetime('now', '-${LOGIN_WINDOW_MIN} minutes') THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN window_start < datetime('now', '-${LOGIN_WINDOW_MIN} minutes') THEN datetime('now') ELSE window_start END`, k)));
}

// ---------------------------------------------------------------- auth
function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function sessionCookie(token, maxAge) {
  return `pl_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
// Only the SHA-256 of a session token is stored, so a database leak doesn't hand out live sessions.
async function currentUser(env, req) {
  const token = cookie(req, 'pl_session');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  return one(env.DB,
    `SELECT u.id, u.username, u.display_name, u.role, u.avatar_card, u.active FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > datetime('now') AND u.active = 1`, await sha256hex(token));
}
async function createSession(env, userId) {
  const token = randToken();
  await run(env.DB, `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`, await sha256hex(token), userId);
  return token;
}

// ---------------------------------------------------------------- stats
async function playerStats(db) {
  return all(db, `
    SELECT u.id, u.username, u.display_name, u.avatar_card, u.role,
      COUNT(g.id) AS games,
      COALESCE(SUM(CASE WHEN g.winner_id = u.id THEN 1 ELSE 0 END), 0) AS wins
    FROM users u
    LEFT JOIN game_players gp ON gp.user_id = u.id
    LEFT JOIN games g ON g.id = gp.game_id AND g.status = 'confirmed'
    WHERE u.active = 1
    GROUP BY u.id
    ORDER BY u.display_name COLLATE NOCASE`).then(rows => rows.map(r => ({
      ...r, losses: r.games - r.wins, winrate: r.games ? r.wins / r.games : null,
    })));
}

async function bannedSet(db) {
  // A card is banned if its most recent ban/unban action is 'ban'.
  const rows = await all(db, `SELECT card_name, action FROM bans WHERE action IN ('ban','unban') ORDER BY created_at, id`);
  const m = new Map();
  for (const r of rows) m.set(normName(r.card_name), r.action === 'ban' ? r.card_name : null);
  return new Map([...m].filter(([, v]) => v));
}

async function poolFor(db, userId) {
  const subs = await all(db, `SELECT raw_text, status FROM pool_submissions WHERE user_id = ? AND status != 'rejected'`, userId);
  const verified = new Map(), pending = new Map();
  for (const s of subs) {
    const target = s.status === 'verified' ? verified : pending;
    for (const [k, v] of tally(parseList(s.raw_text).cards)) {
      const cur = target.get(k) || { name: v.name, qty: 0 }; cur.qty += v.qty; target.set(k, cur);
    }
  }
  const picks = await all(db, `SELECT card_name FROM bans WHERE action = 'pick' AND for_user = ?`, userId);
  for (const p of picks) {
    const k = normName(p.card_name);
    const cur = verified.get(k) || { name: p.card_name, qty: 0 }; cur.qty += 1; verified.set(k, cur);
  }
  return { verified, pending };
}

async function checkDeck(db, userId, rawText, commander, partner) {
  const cards = deckCards(rawText);
  const deck = tally(cards);
  // Make sure the commander(s) are counted even if the list didn't include them.
  for (const c of [commander, partner].filter(Boolean)) {
    const k = normName(c);
    if (!deck.has(k)) deck.set(k, { name: c, qty: 1 });
  }
  const total = [...deck.values()].reduce((n, c) => n + c.qty, 0);
  const { verified, pending } = await poolFor(db, userId);
  const banned = await bannedSet(db);
  const missing = [], bannedHits = [], dupes = [];
  for (const [k, c] of deck) {
    if (banned.has(k)) bannedHits.push(c.name);
    if (BASICS.has(k)) continue;
    if (c.qty > 1) dupes.push(c.name);
    const have = verified.get(k)?.qty || 0;
    if (have < c.qty) missing.push({ name: c.name, need: c.qty, have, pending: pending.get(k)?.qty || 0 });
  }
  return {
    total, size_ok: total === 100, missing, banned: bannedHits, singleton_breaks: dupes,
    legal: total === 100 && !missing.length && !bannedHits.length && !dupes.length,
  };
}

// ---------------------------------------------------------------- router
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, handler, ...opts });
};

// ---- auth & me
route('POST', '/api/auth/register', async ({ env, req, body }) => {
  const db = env.DB, ip = clientIp(req);
  need(!(await overLimit(db, [['reg:' + ip, REGISTER_LIMIT_IP]])), 429, 'Too many sign-up attempts — wait 15 minutes and try again');
  if (env.LEAGUE_CODE && !safeEqual(str(body.league_code, 100), env.LEAGUE_CODE)) {
    await countFailure(db, ['reg:' + ip]);
    console.log(JSON.stringify({ event: 'register_bad_code', ip }));
    throw new HttpError(403, 'That league code is not right — ask an organiser');
  }
  const username = str(body.username, 32).toLowerCase();
  const display = str(body.display_name, 48) || username;
  need(/^[a-z0-9_.-]{3,32}$/.test(username), 400, 'Username must be 3–32 characters: letters, numbers, _ . -');
  need(String(body.password || '').length >= 8, 400, 'Password must be at least 8 characters');
  need(String(body.password).length <= 200, 400, 'That password is too long');
  need(!(await one(db, 'SELECT id FROM users WHERE username = ?', username)), 409, 'That username is taken');
  const count = (await one(db, 'SELECT COUNT(*) AS n FROM users')).n;
  const { hash, salt } = await makePassword(env, String(body.password));
  const role = count === 0 ? 'admin' : 'player'; // first account becomes the organiser
  const r = await run(db, 'INSERT INTO users (username, display_name, pass_hash, pass_salt, role) VALUES (?,?,?,?,?)', username, display, hash, salt, role);
  await audit(db, r.meta.last_row_id, 'register', `${username} (${role})`);
  const token = await createSession(env, r.meta.last_row_id);
  return json({ ok: true, role }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}, { public: true });

route('POST', '/api/auth/login', async ({ env, req, body }) => {
  const db = env.DB, ip = clientIp(req);
  const username = str(body.username, 32).toLowerCase();
  const keys = ['u:' + username, 'ip:' + ip];
  need(!(await overLimit(db, [[keys[0], LOGIN_LIMIT_USER], [keys[1], LOGIN_LIMIT_IP]])), 429, 'Too many failed logins — wait 15 minutes and try again');
  const u = await one(db, 'SELECT * FROM users WHERE username = ?', username);
  // Always run the hash, even for unknown users, so response time doesn't reveal which usernames exist
  const res = await checkPassword(u?.pass_hash || `pbkdf2$${iterationsFor(env)}$x`, u?.pass_salt || b64(new Uint8Array(16)), String(body.password || '').slice(0, 200));
  if (!(u && u.active && res.ok)) {
    await countFailure(db, keys);
    console.log(JSON.stringify({ event: 'login_failed', username, ip }));
    throw new HttpError(401, 'Wrong username or password');
  }
  if (res.iterations !== iterationsFor(env) || !u.pass_hash.startsWith('pbkdf2$')) { // upgrade old hashes on successful login
    const n = await makePassword(env, String(body.password));
    await run(db, 'UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', n.hash, n.salt, u.id);
  }
  await run(db, 'DELETE FROM login_attempts WHERE key = ?', keys[0]);
  const token = await createSession(env, u.id);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}, { public: true });

route('POST', '/api/auth/logout', async ({ env, req }) => {
  const t = cookie(req, 'pl_session');
  if (t) await run(env.DB, 'DELETE FROM sessions WHERE token = ?', await sha256hex(t));
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) });
}, { public: true });

route('GET', '/api/me', async ({ env, user }) => {
  const users = (await one(env.DB, 'SELECT COUNT(*) AS n FROM users')).n;
  return json({
    user, league: { name: env.LEAGUE_NAME || 'Progression League', needs_code: !!env.LEAGUE_CODE, first_user: users === 0, private: env.PRIVATE === 'true' },
  });
}, { public: true });

route('PUT', '/api/me', async ({ env, user, body }) => {
  need(isUrl(str(body.cube_url, 300)), 400, 'Cube link must be a web address');
  await run(env.DB, `UPDATE users SET display_name = ?, bio = ?, avatar_card = ?, playgroup_name = ?, discord_name = ?, cube_url = ?, in_rotation = ? WHERE id = ?`,
    str(body.display_name, 48) || user.username, str(body.bio, 2000), str(body.avatar_card, 150),
    str(body.playgroup_name, 64), str(body.discord_name, 64), str(body.cube_url, 300), body.in_rotation === false ? 0 : 1, user.id);
  return json({ ok: true });
});

route('PUT', '/api/me/password', async ({ env, req, user, body }) => {
  const u = await one(env.DB, 'SELECT * FROM users WHERE id = ?', user.id);
  const res = await checkPassword(u.pass_hash, u.pass_salt, String(body.current || '').slice(0, 200));
  need(res.ok, 403, 'Current password is wrong');
  need(String(body.password || '').length >= 8 && String(body.password).length <= 200, 400, 'New password must be 8–200 characters');
  const n = await makePassword(env, String(body.password));
  const keep = await sha256hex(cookie(req, 'pl_session') || '');
  await env.DB.batch([
    stmt(env.DB, 'UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', n.hash, n.salt, user.id),
    stmt(env.DB, 'DELETE FROM sessions WHERE user_id = ? AND token != ?', user.id, keep), // sign out other devices
  ]);
  await audit(env.DB, user.id, 'password_change', 'own password');
  return json({ ok: true });
});

// ---- dashboard
route('GET', '/api/dashboard', async ({ env, user }) => {
  const db = env.DB;
  const stats = await playerStats(db);
  const minGames = +(env.MIN_GAMES_FOR_RANK || 3);
  const ranked = stats.filter(s => s.games >= minGames).sort((a, b) => b.winrate - a.winrate || b.wins - a.wins);
  const recent = await gamesList(db, 'WHERE 1=1', [], 8);
  const events = await all(db, `SELECT e.*, (SELECT COUNT(*) FROM event_entrants WHERE event_id = e.id AND dropped = 0) AS entrants
                                FROM events e WHERE status != 'finished' AND kind = 'event' ORDER BY COALESCE(starts_at, created_at) LIMIT 6`);
  const sets = await all(db, `SELECT code, name, release_date, boosters, league_block, league_release, released FROM sets
                              WHERE league_block IS NOT NULL ORDER BY sort_order`);
  const banned = await bannedSet(db);
  const recentBans = await all(db, `SELECT b.*, u.display_name AS chosen_by_name FROM bans b LEFT JOIN users u ON u.id = b.chosen_by
                                    WHERE category != 'starting' ORDER BY b.created_at DESC, b.id DESC LIMIT 6`);
  const counts = await one(db, `SELECT
      (SELECT COUNT(*) FROM games WHERE status = 'confirmed') AS games,
      (SELECT COUNT(*) FROM decks) AS decks,
      (SELECT COUNT(*) FROM users WHERE active = 1) AS players,
      (SELECT COUNT(*) FROM pool_submissions WHERE status = 'pending') AS pending_pools,
      (SELECT COUNT(*) FROM games WHERE status IN ('pending','disputed')) AS pending_games`);
  let mine = null;
  if (user) {
    const toConfirm = await all(db, `SELECT g.id FROM games g JOIN game_players gp ON gp.game_id = g.id
       WHERE gp.user_id = ? AND gp.confirmed = 0 AND g.status = 'pending'`, user.id);
    const myPods = await all(db, `SELECT p.id AS pod_id, p.pod_no, p.table_link, r.round_no, e.id AS event_id, e.name AS event_name
       FROM pod_players pp JOIN pods p ON p.id = pp.pod_id JOIN rounds r ON r.id = p.round_id JOIN events e ON e.id = r.event_id
       WHERE pp.user_id = ? AND p.game_id IS NULL AND e.status != 'finished' ORDER BY r.created_at DESC`, user.id);
    mine = { to_confirm: toConfirm.map(r => r.id), pods: myPods };
  }
  return json({
    leaderboard: ranked.slice(0, 10), unranked: stats.filter(s => s.games < minGames).length, min_games: minGames,
    highest: ranked[0] || null, lowest: ranked.length > 1 ? ranked[ranked.length - 1] : null,
    recent, events, sets, banned_count: banned.size, recent_bans: recentBans, counts, mine,
  });
});

// ---- users
route('GET', '/api/users', async ({ env }) => json(await playerStats(env.DB)));

route('GET', '/api/users/:id', async ({ env, params }) => {
  const db = env.DB;
  const u = await one(db, `SELECT id, username, display_name, role, bio, avatar_card, playgroup_name, discord_name, cube_url, in_rotation, created_at
                           FROM users WHERE id = ?`, params.id);
  need(u, 404, 'Player not found');
  const stats = (await playerStats(db)).find(s => s.id === u.id) || { games: 0, wins: 0, losses: 0, winrate: null };
  const decks = await decksList(db, 'WHERE d.user_id = ?', [u.id]);
  const pool = await all(db, `SELECT p.id, p.set_code, s.name AS set_name, p.card_count, p.status, p.admin_note, p.created_at, p.reviewed_at
                              FROM pool_submissions p JOIN sets s ON s.code = p.set_code WHERE p.user_id = ?
                              ORDER BY s.sort_order, p.created_at`, u.id);
  const games = await gamesList(db, 'WHERE g.id IN (SELECT game_id FROM game_players WHERE user_id = ?)', [u.id], 30);
  const picks = await all(db, `SELECT card_name, month, reason FROM bans WHERE action = 'pick' AND for_user = ?`, u.id);
  return json({ user: u, stats, decks, pool, games, picks });
});

route('GET', '/api/users/:id/pool', async ({ env, params }) => {
  const { verified, pending } = await poolFor(env.DB, params.id);
  const out = (m) => [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  return json({ verified: out(verified), pending: out(pending) });
});

// ---- sets
route('GET', '/api/sets', async ({ env }) => json(await all(env.DB, 'SELECT * FROM sets ORDER BY sort_order')));
route('PUT', '/api/sets/:code', async ({ env, user, params, body }) => {
  await run(env.DB, `UPDATE sets SET released = ?, league_block = ?, league_release = ?, boosters = ? WHERE code = ?`,
    body.released ? 1 : 0, str(body.league_block, 40) || null, /^\d{4}-\d{2}$/.test(body.league_release || '') ? body.league_release : null, intOrNull(body.boosters), params.code);
  await audit(env.DB, user.id, 'set_change', `${params.code} ${body.released ? 'open' : 'closed'}`);
  return json({ ok: true });
}, { admin: true });

// ---- pool submissions
route('GET', '/api/pool', async ({ env, url }) => {
  const status = url.searchParams.get('status');
  const where = status ? 'WHERE p.status = ?' : 'WHERE 1=1';
  const rows = await all(env.DB, `SELECT p.id, p.user_id, u.display_name, p.set_code, s.name AS set_name, s.boosters, p.card_count, p.status,
      p.admin_note, p.created_at, p.reviewed_at,
      (SELECT COUNT(*) FROM pool_submissions x WHERE x.user_id = p.user_id AND x.set_code = p.set_code AND x.id != p.id AND x.status != 'rejected') AS others_for_set
    FROM pool_submissions p JOIN users u ON u.id = p.user_id JOIN sets s ON s.code = p.set_code ${where}
    ORDER BY p.created_at DESC LIMIT 300`, ...(status ? [status] : []));
  return json(rows);
});

route('GET', '/api/pool/:id', async ({ env, params }) => {
  const p = await one(env.DB, `SELECT p.*, u.display_name, s.name AS set_name, s.boosters FROM pool_submissions p
    JOIN users u ON u.id = p.user_id JOIN sets s ON s.code = p.set_code WHERE p.id = ?`, params.id);
  need(p, 404, 'Submission not found');
  p.others_for_set = (await one(env.DB, `SELECT COUNT(*) AS n FROM pool_submissions WHERE user_id = ? AND set_code = ? AND id != ? AND status != 'rejected'`, p.user_id, p.set_code, p.id)).n;
  const cards = [...tally(parseList(p.raw_text).cards).values()].sort((a, b) => a.name.localeCompare(b.name));
  return json({ ...p, cards, check: p.check_json ? JSON.parse(p.check_json) : null });
});

route('POST', '/api/pool', async ({ env, user, body }) => {
  const set = await one(env.DB, 'SELECT * FROM sets WHERE code = ?', str(body.set_code, 10).toUpperCase());
  need(set, 400, 'Pick a set');
  need(set.released || user.role === 'admin', 400, `${set.name} isn't open in the league yet`);
  const text = String(body.raw_text || '').slice(0, 200000);
  const cards = parseList(text).cards;
  need(cards.length, 400, 'No cards found in that list');
  const forUser = user.role === 'admin' && body.user_id ? intOrNull(body.user_id) : user.id;
  const r = await run(env.DB, 'INSERT INTO pool_submissions (user_id, set_code, raw_text, card_count) VALUES (?,?,?,?)',
    forUser, set.code, text, countCards(cards));
  return json({ id: r.meta.last_row_id });
});

route('DELETE', '/api/pool/:id', async ({ env, user, params }) => {
  const p = await one(env.DB, 'SELECT * FROM pool_submissions WHERE id = ?', params.id);
  need(p, 404, 'Not found');
  need(user.role === 'admin' || (p.user_id === user.id && p.status === 'pending'), 403, 'Only pending submissions can be withdrawn');
  await run(env.DB, 'DELETE FROM pool_submissions WHERE id = ?', p.id);
  return json({ ok: true });
});

route('POST', '/api/pool/:id/review', async ({ env, user, params, body }) => {
  need(['pending', 'verified', 'rejected'].includes(body.status), 400, 'Bad status');
  await run(env.DB, `UPDATE pool_submissions SET status = ?, admin_note = ?, check_json = COALESCE(?, check_json), reviewed_by = ?, reviewed_at = datetime('now') WHERE id = ?`,
    body.status, str(body.admin_note, 1000), body.check ? JSON.stringify(body.check).slice(0, 100000) : null, user.id, params.id);
  await audit(env.DB, user.id, 'pool_review', `submission #${params.id} → ${body.status}`);
  return json({ ok: true });
}, { admin: true });

// ---- decks
async function decksList(db, where, params, limit = 500) {
  return all(db, `
    SELECT d.id, d.user_id, u.display_name, d.name, d.description, d.status, d.created_at, d.updated_at,
      v.id AS version_id, v.version_no, v.commander, v.partner, v.card_count,
      (SELECT COUNT(*) FROM game_players gp JOIN games g ON g.id = gp.game_id AND g.status = 'confirmed' WHERE gp.deck_id = d.id) AS games,
      (SELECT COUNT(*) FROM game_players gp JOIN games g ON g.id = gp.game_id AND g.status = 'confirmed' AND g.winner_id = gp.user_id WHERE gp.deck_id = d.id) AS wins
    FROM decks d JOIN users u ON u.id = d.user_id
    LEFT JOIN deck_versions v ON v.deck_id = d.id AND v.version_no = (SELECT MAX(version_no) FROM deck_versions WHERE deck_id = d.id)
    ${where} ORDER BY d.status, d.updated_at DESC LIMIT ${limit}`, ...params);
}

route('GET', '/api/decks', async ({ env, url }) => {
  const where = [], p = [];
  if (url.searchParams.get('user_id')) { where.push('d.user_id = ?'); p.push(url.searchParams.get('user_id')); }
  if (url.searchParams.get('status')) { where.push('d.status = ?'); p.push(url.searchParams.get('status')); }
  return json(await decksList(env.DB, where.length ? 'WHERE ' + where.join(' AND ') : '', p));
});

route('GET', '/api/decks/:id', async ({ env, params, url }) => {
  const db = env.DB;
  const d = (await decksList(db, 'WHERE d.id = ?', [params.id]))[0];
  need(d, 404, 'Deck not found');
  const versions = await all(db, 'SELECT id, version_no, commander, partner, card_count, notes, created_at FROM deck_versions WHERE deck_id = ? ORDER BY version_no DESC', d.id);
  const vno = intOrNull(url.searchParams.get('v')) || d.version_no;
  const v = await one(db, 'SELECT * FROM deck_versions WHERE deck_id = ? AND version_no = ?', d.id, vno);
  need(v, 404, 'Version not found');
  const cards = deckCards(v.raw_text);
  const check = await checkDeck(db, d.user_id, v.raw_text, v.commander, v.partner);
  const games = await gamesList(db, 'WHERE g.id IN (SELECT game_id FROM game_players WHERE deck_id = ?)', [d.id], 30);
  // Diff against the previous version
  let diff = null;
  const prev = await one(db, 'SELECT raw_text, version_no FROM deck_versions WHERE deck_id = ? AND version_no < ? ORDER BY version_no DESC LIMIT 1', d.id, vno);
  if (prev) {
    const a = tally(deckCards(prev.raw_text)), b = tally(cards);
    diff = { from: prev.version_no, added: [], removed: [] };
    for (const [k, c] of b) { const q = c.qty - (a.get(k)?.qty || 0); if (q > 0) diff.added.push({ name: c.name, qty: q }); }
    for (const [k, c] of a) { const q = c.qty - (b.get(k)?.qty || 0); if (q > 0) diff.removed.push({ name: c.name, qty: q }); }
  }
  return json({ deck: d, versions, version: { ...v, cards }, check, games, diff });
});

function validateDeckBody(body) {
  const raw = String(body.raw_text || '').slice(0, 100000);
  const cards = deckCards(raw);
  need(cards.length, 400, 'No cards found in that decklist');
  let commander = str(body.commander, 150);
  let partner = str(body.partner, 150);
  if (!commander) {
    const cmd = cards.filter(c => c.section === 'commander');
    commander = cmd[0]?.name || ''; partner = partner || cmd[1]?.name || '';
  }
  need(commander, 400, 'Tell us who the commander is');
  return { raw, commander, partner, count: countCards(cards) };
}

route('POST', '/api/decks', async ({ env, user, body }) => {
  const name = str(body.name, 80); need(name, 400, 'Give the deck a name');
  const v = validateDeckBody(body);
  const r = await run(env.DB, 'INSERT INTO decks (user_id, name, description) VALUES (?,?,?)', user.id, name, str(body.description, 4000));
  const id = r.meta.last_row_id;
  await run(env.DB, 'INSERT INTO deck_versions (deck_id, version_no, commander, partner, raw_text, card_count, notes) VALUES (?,?,?,?,?,?,?)',
    id, 1, v.commander, v.partner, v.raw, v.count, str(body.notes, 1000));
  return json({ id });
});

async function ownDeck(env, user, id) {
  const d = await one(env.DB, 'SELECT * FROM decks WHERE id = ?', id);
  need(d, 404, 'Deck not found');
  need(d.user_id === user.id || user.role === 'admin', 403, "That's not your deck");
  return d;
}

route('PUT', '/api/decks/:id', async ({ env, user, params, body }) => {
  const d = await ownDeck(env, user, params.id);
  await run(env.DB, `UPDATE decks SET name = ?, description = ?, status = ?, updated_at = datetime('now') WHERE id = ?`,
    str(body.name, 80) || d.name, str(body.description ?? d.description, 4000), body.status === 'retired' ? 'retired' : 'current', d.id);
  return json({ ok: true });
});

route('POST', '/api/decks/:id/versions', async ({ env, user, params, body }) => {
  const d = await ownDeck(env, user, params.id);
  const v = validateDeckBody(body);
  const n = (await one(env.DB, 'SELECT COALESCE(MAX(version_no),0) + 1 AS n FROM deck_versions WHERE deck_id = ?', d.id)).n;
  await run(env.DB, 'INSERT INTO deck_versions (deck_id, version_no, commander, partner, raw_text, card_count, notes) VALUES (?,?,?,?,?,?,?)',
    d.id, n, v.commander, v.partner, v.raw, v.count, str(body.notes, 1000));
  await run(env.DB, `UPDATE decks SET updated_at = datetime('now'), status = 'current' WHERE id = ?`, d.id);
  return json({ version_no: n });
});

route('DELETE', '/api/decks/:id', async ({ env, user, params }) => {
  const d = await ownDeck(env, user, params.id);
  await run(env.DB, 'UPDATE game_players SET deck_id = NULL, deck_version_id = NULL WHERE deck_id = ?', d.id);
  await run(env.DB, 'UPDATE event_entrants SET deck_id = NULL WHERE deck_id = ?', d.id);
  await run(env.DB, 'DELETE FROM decks WHERE id = ?', d.id);
  return json({ ok: true });
});

route('POST', '/api/decks/check', async ({ env, user, body }) => {
  return json(await checkDeck(env.DB, user.id, String(body.raw_text || ''), str(body.commander, 150), str(body.partner, 150)));
});

// ---- games
async function gamesList(db, where, params, limit = 100) {
  const games = await all(db, `SELECT g.*, w.display_name AS winner_name, c.display_name AS created_by_name, e.name AS event_name, e.id AS event_id, r.round_no
    FROM games g LEFT JOIN users w ON w.id = g.winner_id LEFT JOIN users c ON c.id = g.created_by
    LEFT JOIN pods p ON p.id = g.pod_id LEFT JOIN rounds r ON r.id = p.round_id LEFT JOIN events e ON e.id = r.event_id
    ${where} ORDER BY g.played_on DESC, g.id DESC LIMIT ${limit}`, ...params);
  if (!games.length) return [];
  const ids = games.map(g => g.id), players = [];
  for (let i = 0; i < ids.length; i += 90) { // D1 allows at most 100 bound parameters per query
    const part = ids.slice(i, i + 90);
    players.push(...await all(db, `SELECT gp.*, u.display_name, d.name AS deck_name, v.commander, v.version_no
      FROM game_players gp JOIN users u ON u.id = gp.user_id LEFT JOIN decks d ON d.id = gp.deck_id LEFT JOIN deck_versions v ON v.id = gp.deck_version_id
      WHERE gp.game_id IN (${part.map(() => '?').join(',')})`, ...part));
  }
  for (const g of games) g.players = players.filter(p => p.game_id === g.id);
  return games;
}

route('GET', '/api/games', async ({ env, url }) => {
  const status = url.searchParams.get('status');
  return json(await gamesList(env.DB, status ? 'WHERE g.status = ?' : 'WHERE 1=1', status ? [status] : [], 200));
});

route('GET', '/api/games/:id', async ({ env, params }) => {
  const g = (await gamesList(env.DB, 'WHERE g.id = ?', [params.id]))[0];
  need(g, 404, 'Game not found');
  return json(g);
});

async function createGame(env, user, body, podId = null) {
  const db = env.DB;
  const players = Array.isArray(body.players) ? body.players.slice(0, 7) : [];
  need(players.length >= 2 && players.length <= 6, 400, 'A game needs 2–6 players');
  const ids = players.map(p => intOrNull(p.user_id));
  need(new Set(ids).size === ids.length && ids.every(Boolean), 400, 'Each player can only be in the game once');
  const known = await all(db, `SELECT id FROM users WHERE active = 1 AND id IN (${ids.map(() => '?').join(',')})`, ...ids);
  need(known.length === ids.length, 400, 'One of those players does not exist');
  const winner = intOrNull(body.winner_id);
  need(winner === null || ids.includes(winner), 400, 'The winner has to be one of the players');
  need(isUrl(str(body.table_link, 300)), 400, 'Table link must be a web address');
  const isAdmin = user.role === 'admin';
  need(isAdmin || ids.includes(user.id), 403, 'You can only log games you played in');
  const played = isDate(body.played_on) ? body.played_on : today();
  need(played <= addDays(today(), 1), 400, "That date hasn't happened yet");
  // Latest version of each named deck, but only if the deck belongs to that player
  const deckIds = players.map(p => intOrNull(p.deck_id)).filter(Boolean);
  const versions = deckIds.length ? await all(db, `SELECT d.id AS deck_id, d.user_id, MAX(v.id) AS version_id FROM decks d JOIN deck_versions v ON v.deck_id = d.id
      WHERE d.id IN (${deckIds.map(() => '?').join(',')}) GROUP BY d.id`, ...deckIds) : [];
  const vOf = new Map(versions.map(v => [v.deck_id, v]));
  const gameRef = '(SELECT MAX(id) FROM games)'; // safe: a D1 batch is one transaction
  const stmts = [stmt(db, `INSERT INTO games (played_on, duration_min, winner_id, notes, table_link, platform, pod_id, status, created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
    played, Math.min(600, Math.max(1, intOrNull(body.duration_min) || 0)) || null, winner, str(body.notes, 4000), str(body.table_link, 300),
    str(body.platform, 40) || 'Playgroup Live', podId, isAdmin ? 'confirmed' : 'pending', user.id)];
  for (const p of players) {
    const uid = intOrNull(p.user_id), v = vOf.get(intOrNull(p.deck_id));
    const ok = v && v.user_id === uid;
    stmts.push(stmt(db, `INSERT INTO game_players (game_id, user_id, deck_id, deck_version_id, confirmed) VALUES (${gameRef},?,?,?,?)`,
      uid, ok ? v.deck_id : null, ok ? v.version_id : null, (uid === user.id || isAdmin) ? 1 : 0));
  }
  if (podId) stmts.push(stmt(db, `UPDATE pods SET game_id = ${gameRef} WHERE id = ? AND game_id IS NULL`, podId));
  stmts.push(stmt(db, 'SELECT MAX(id) AS id FROM games'));
  const res = await db.batch(stmts);
  return res[res.length - 1].results[0].id;
}

async function refreshGameStatus(db, gameId) {
  const g = await one(db, 'SELECT status FROM games WHERE id = ?', gameId);
  if (!g || g.status === 'confirmed') return;
  const rows = await all(db, 'SELECT confirmed FROM game_players WHERE game_id = ?', gameId);
  const yes = rows.filter(r => r.confirmed === 1).length, no = rows.filter(r => r.confirmed === -1).length;
  const status = no ? 'disputed' : yes >= 2 ? 'confirmed' : 'pending';
  await run(db, 'UPDATE games SET status = ? WHERE id = ?', status, gameId);
}

route('POST', '/api/games', async ({ env, user, body }) => {
  const id = await createGame(env, user, body);
  await refreshGameStatus(env.DB, id);
  return json({ id });
});

route('POST', '/api/games/:id/confirm', async ({ env, user, params, body }) => {
  const gp = await one(env.DB, 'SELECT * FROM game_players WHERE game_id = ? AND user_id = ?', params.id, user.id);
  need(gp, 403, "You weren't in that game");
  await run(env.DB, 'UPDATE game_players SET confirmed = ? WHERE game_id = ? AND user_id = ?', body.agree === false ? -1 : 1, params.id, user.id);
  await refreshGameStatus(env.DB, params.id);
  return json({ ok: true });
});

route('PUT', '/api/games/:id', async ({ env, user, params, body }) => {
  const db = env.DB;
  const g = await one(db, 'SELECT * FROM games WHERE id = ?', params.id);
  need(g, 404, 'Game not found');
  const ids = (await all(db, 'SELECT user_id FROM game_players WHERE game_id = ?', g.id)).map(r => r.user_id);
  const winner = body.winner_id === undefined ? g.winner_id : intOrNull(body.winner_id);
  need(winner === null || ids.includes(winner), 400, 'The winner has to be one of the players');
  const status = ['pending', 'confirmed', 'disputed'].includes(body.status) ? body.status : g.status;
  await run(db, 'UPDATE games SET winner_id = ?, status = ?, notes = ?, duration_min = ?, played_on = ? WHERE id = ?',
    winner, status, str(body.notes ?? g.notes, 4000), body.duration_min === undefined ? g.duration_min : intOrNull(body.duration_min),
    /^\d{4}-\d{2}-\d{2}$/.test(body.played_on || '') ? body.played_on : g.played_on, g.id);
  if (status === 'confirmed') await run(db, 'UPDATE game_players SET confirmed = 1 WHERE game_id = ? AND confirmed = -1', g.id);
  await audit(db, user.id, 'game_edit', `game #${g.id}: winner ${winner ?? 'none'}, ${status}`);
  return json({ ok: true });
}, { admin: true });

route('DELETE', '/api/games/:id', async ({ env, user, params }) => {
  await env.DB.batch([
    stmt(env.DB, 'UPDATE pods SET game_id = NULL WHERE game_id = ?', params.id),
    stmt(env.DB, 'DELETE FROM games WHERE id = ?', params.id),
  ]);
  await audit(env.DB, user.id, 'game_delete', `game #${params.id}`);
  return json({ ok: true });
}, { admin: true });

// ---- events / brackets
async function eventDetail(db, id) {
  const e = await one(db, 'SELECT * FROM events WHERE id = ?', id);
  need(e, 404, 'Event not found');
  const [entrants, rounds, pods, pp, cycle] = await Promise.all([
    all(db, `SELECT ee.*, u.display_name, u.avatar_card, d.name AS deck_name FROM event_entrants ee
      JOIN users u ON u.id = ee.user_id LEFT JOIN decks d ON d.id = ee.deck_id WHERE ee.event_id = ? ORDER BY u.display_name COLLATE NOCASE`, id),
    all(db, 'SELECT * FROM rounds WHERE event_id = ? ORDER BY round_no', id),
    all(db, `SELECT p.*, g.winner_id, g.status AS game_status, w.display_name AS winner_name FROM pods p
      JOIN rounds r ON r.id = p.round_id LEFT JOIN games g ON g.id = p.game_id LEFT JOIN users w ON w.id = g.winner_id
      WHERE r.event_id = ? ORDER BY p.pod_no`, id),
    // Each seat carries the deck the player is bringing: the one they registered for this event,
    // else their most recently updated current deck — plus their overall record for the sleeve card.
    all(db, `SELECT pp.*, u.display_name, u.avatar_card, d.id AS deck_id, d.name AS deck_name, v.commander, v.partner,
        (SELECT COUNT(*) FROM game_players gp JOIN games g ON g.id = gp.game_id AND g.status = 'confirmed' WHERE gp.user_id = pp.user_id) AS games,
        (SELECT COUNT(*) FROM games g WHERE g.winner_id = pp.user_id AND g.status = 'confirmed') AS wins
      FROM pod_players pp JOIN users u ON u.id = pp.user_id
      JOIN pods p ON p.id = pp.pod_id JOIN rounds r ON r.id = p.round_id
      LEFT JOIN event_entrants ee ON ee.event_id = r.event_id AND ee.user_id = pp.user_id
      LEFT JOIN decks d ON d.id = COALESCE(ee.deck_id, (SELECT x.id FROM decks x WHERE x.user_id = pp.user_id AND x.status = 'current' ORDER BY x.updated_at DESC LIMIT 1))
      LEFT JOIN deck_versions v ON v.deck_id = d.id AND v.version_no = (SELECT MAX(version_no) FROM deck_versions WHERE deck_id = d.id)
      WHERE r.event_id = ? ORDER BY pp.seat`, id),
    one(db, 'SELECT * FROM cycles WHERE event_id = ?', id),
  ]);
  for (const p of pods) p.players = pp.filter(x => x.pod_id === p.id);
  for (const r of rounds) r.pods = pods.filter(p => p.round_id === r.id);
  if (cycle) cycle.byes = await all(db, `SELECT b.round_no, b.user_id, u.display_name FROM cycle_byes b JOIN users u ON u.id = b.user_id WHERE b.cycle_id = ? ORDER BY b.round_no, u.display_name`, cycle.id);
  // standings: wins within the event
  const standing = new Map(entrants.map(en => [en.user_id, { user_id: en.user_id, display_name: en.display_name, played: 0, wins: 0 }]));
  for (const p of pods) {
    if (!p.game_id || p.game_status !== 'confirmed') continue;
    for (const pl of p.players) {
      const s = standing.get(pl.user_id) || { user_id: pl.user_id, display_name: pl.display_name, played: 0, wins: 0 };
      s.played++; if (p.winner_id === pl.user_id) s.wins++;
      standing.set(pl.user_id, s);
    }
  }
  const standings = [...standing.values()].sort((a, b) => b.wins - a.wins || a.played - b.played || a.display_name.localeCompare(b.display_name));
  return { event: e, entrants, rounds, standings, cycle };
}

// Writes planned rounds (from planCycle) for an event in as few D1 calls as possible.
async function saveRounds(db, eventId, plan, seeding, firstRoundNo, extra = []) {
  const stmts = [...extra];
  plan.forEach((round, i) => {
    const no = firstRoundNo + i;
    const roundRef = `(SELECT id FROM rounds WHERE event_id = ${+eventId} AND round_no = ${+no})`;
    stmts.push(stmt(db, 'INSERT INTO rounds (event_id, round_no, seeding) VALUES (?,?,?)', eventId, no, seeding));
    round.pods.forEach((pod, j) => {
      stmts.push(stmt(db, `INSERT INTO pods (round_id, pod_no) VALUES (${roundRef}, ?)`, j + 1));
      const podRef = `(SELECT id FROM pods WHERE round_id = ${roundRef} AND pod_no = ${j + 1})`;
      pod.forEach((uid, seat) => stmts.push(stmt(db, `INSERT INTO pod_players (pod_id, user_id, seat) VALUES (${podRef}, ?, ?)`, +uid, seat + 1)));
    });
  });
  if (stmts.length) await db.batch(stmts); // one transaction: all pods or none
}

// Who has played whom recently, as pair weights for the optimiser
async function meetingWeights(db, onDate, excludeEventId = 0) {
  const [games, unplayed] = await Promise.all([
    all(db, `SELECT a.user_id AS a, b.user_id AS b, g.played_on AS "on" FROM game_players a
      JOIN game_players b ON b.game_id = a.game_id AND a.user_id < b.user_id JOIN games g ON g.id = a.game_id
      WHERE g.played_on >= date(?, '-120 days') AND g.status != 'disputed'`, onDate),
    // pods that were scheduled but never played still count a little — they were "together" on paper
    all(db, `SELECT a.user_id AS a, b.user_id AS b, substr(r.created_at, 1, 10) AS "on", 0.5 AS weight FROM pod_players a
      JOIN pod_players b ON b.pod_id = a.pod_id AND a.user_id < b.user_id JOIN pods p ON p.id = a.pod_id JOIN rounds r ON r.id = p.round_id
      WHERE p.game_id IS NULL AND r.event_id != ? AND r.created_at >= datetime(?, '-60 days')`, excludeEventId, onDate),
  ]);
  return pairWeights([...games, ...unplayed], onDate);
}

route('GET', '/api/events', async ({ env }) => json(await all(env.DB, `SELECT e.*,
    (SELECT COUNT(*) FROM event_entrants WHERE event_id = e.id AND dropped = 0) AS entrants,
    (SELECT COUNT(*) FROM rounds WHERE event_id = e.id) AS rounds
  FROM events e WHERE e.kind = 'event' ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, COALESCE(starts_at, created_at) DESC`)));

route('GET', '/api/events/:id', async ({ env, params }) => json(await eventDetail(env.DB, params.id)));

route('POST', '/api/events', async ({ env, user, body }) => {
  const name = str(body.name, 80); need(name, 400, 'Name the event');
  need(!body.starts_at || isDate(body.starts_at), 400, 'Date must be YYYY-MM-DD');
  const r = await run(env.DB, 'INSERT INTO events (name, format, starts_at, notes, created_by) VALUES (?,?,?,?,?)',
    name, body.format === 'knockout' ? 'knockout' : 'pods', str(body.starts_at, 10) || null, str(body.notes, 4000), user.id);
  const id = r.meta.last_row_id;
  const uids = Array.isArray(body.user_ids) ? body.user_ids.map(intOrNull).filter(Boolean).slice(0, 200) : [];
  if (uids.length) await env.DB.batch(uids.map(uid => stmt(env.DB,
    'INSERT OR IGNORE INTO event_entrants (event_id, user_id) SELECT ?, id FROM users WHERE id = ? AND active = 1', id, uid)));
  await audit(env.DB, user.id, 'event_create', name);
  return json({ id });
}, { admin: true });

route('PUT', '/api/events/:id', async ({ env, params, body }) => {
  const e = await one(env.DB, 'SELECT * FROM events WHERE id = ?', params.id); need(e, 404, 'Event not found');
  need(body.starts_at === undefined || !body.starts_at || isDate(body.starts_at), 400, 'Date must be YYYY-MM-DD');
  await run(env.DB, 'UPDATE events SET name = ?, status = ?, starts_at = ?, notes = ? WHERE id = ?',
    str(body.name, 80) || e.name, ['open', 'running', 'finished'].includes(body.status) ? body.status : e.status,
    body.starts_at === undefined ? e.starts_at : (str(body.starts_at, 10) || null), str(body.notes ?? e.notes, 4000), e.id);
  return json({ ok: true });
}, { admin: true });

route('DELETE', '/api/events/:id', async ({ env, user, params }) => {
  const e = await one(env.DB, 'SELECT * FROM events WHERE id = ?', params.id); need(e, 404, 'Event not found');
  await env.DB.batch([
    stmt(env.DB, 'UPDATE games SET pod_id = NULL WHERE pod_id IN (SELECT p.id FROM pods p JOIN rounds r ON r.id = p.round_id WHERE r.event_id = ?)', e.id),
    stmt(env.DB, 'DELETE FROM cycles WHERE event_id = ?', e.id),
    stmt(env.DB, 'DELETE FROM events WHERE id = ?', e.id),
  ]);
  await audit(env.DB, user.id, 'event_delete', `${e.name} (#${e.id})`);
  return json({ ok: true });
}, { admin: true });

// Join / leave (self) — or admin adds/removes anyone with user_id
route('POST', '/api/events/:id/entrants', async ({ env, user, params, body }) => {
  const e = await one(env.DB, 'SELECT * FROM events WHERE id = ?', params.id); need(e, 404, 'Event not found');
  need(e.kind === 'event', 400, 'Weekly pods use the "sitting out" switch on the Pods page instead');
  const uid = user.role === 'admin' && body.user_id ? intOrNull(body.user_id) : user.id;
  need(e.status !== 'finished', 400, 'That event has finished');
  let deck = intOrNull(body.deck_id);
  if (deck && !(await one(env.DB, 'SELECT id FROM decks WHERE id = ? AND user_id = ?', deck, uid))) deck = null;
  await run(env.DB, `INSERT INTO event_entrants (event_id, user_id, deck_id, dropped) VALUES (?,?,?,0)
    ON CONFLICT(event_id, user_id) DO UPDATE SET deck_id = excluded.deck_id, dropped = 0`, e.id, uid, deck);
  return json({ ok: true });
});

// Choose which deck you're bringing (works for weekly pods too, where you're entered automatically)
route('PUT', '/api/events/:id/deck', async ({ env, user, params, body }) => {
  const db = env.DB;
  const entry = await one(db, 'SELECT * FROM event_entrants WHERE event_id = ? AND user_id = ?', params.id, user.id);
  need(entry, 403, "You're not in this event");
  const deck = intOrNull(body.deck_id);
  if (deck) need(await one(db, 'SELECT id FROM decks WHERE id = ? AND user_id = ?', deck, user.id), 400, "That's not one of your decks");
  await run(db, 'UPDATE event_entrants SET deck_id = ? WHERE event_id = ? AND user_id = ?', deck, params.id, user.id);
  return json({ ok: true });
});

route('DELETE', '/api/events/:id/entrants/:uid', async ({ env, user, params }) => {
  const uid = intOrNull(params.uid);
  need(user.role === 'admin' || uid === user.id, 403, 'Not allowed');
  const inRound = await one(env.DB, `SELECT 1 FROM pod_players pp JOIN pods p ON p.id = pp.pod_id JOIN rounds r ON r.id = p.round_id WHERE r.event_id = ? AND pp.user_id = ?`, params.id, uid);
  if (inRound) await run(env.DB, 'UPDATE event_entrants SET dropped = 1 WHERE event_id = ? AND user_id = ?', params.id, uid);
  else await run(env.DB, 'DELETE FROM event_entrants WHERE event_id = ? AND user_id = ?', params.id, uid);
  return json({ ok: true });
});

route('POST', '/api/events/:id/rounds', async ({ env, params, body }) => {
  const db = env.DB;
  const detail = await eventDetail(db, params.id);
  need(detail.event.kind === 'event', 400, 'Weekly pods are made from the Pods page');
  const settings = await getSettings(db);
  const seeding = ['random', 'balanced', 'swiss', 'winners'].includes(body.seeding) ? body.seeding : 'random';
  const last = detail.rounds[detail.rounds.length - 1];
  if (last) need(last.pods.every(p => p.game_id), 400, `Round ${last.round_no} still has pods without a result`);
  let players;
  if (seeding === 'winners') {
    need(last, 400, 'There is no previous round to advance winners from');
    players = last.pods.map(p => p.winner_id).filter(Boolean);
    need(players.length >= 2, 400, 'Not enough pod winners to make another round — the last pod winner is your champion');
  } else {
    players = detail.entrants.filter(e => !e.dropped).map(e => e.user_id);
  }
  need(players.length >= 2, 400, 'Need at least 2 entrants');
  let plan;
  if (seeding === 'winners' && players.length < 3) {
    plan = [{ pods: [shuffle(players)], byes: [] }]; // a head-to-head final
  } else if (seeding === 'swiss') {
    const st = new Map(detail.standings.map(s => [s.user_id, s.wins]));
    const sorted = shuffle(players).sort((a, b) => (st.get(b) || 0) - (st.get(a) || 0));
    const { sizes } = podSizes(sorted.length, 'fill');
    const pods = []; let i = 0; for (const n of sizes) { pods.push(shuffle(sorted.slice(i, i + n))); i += n; }
    plan = [{ pods, byes: [] }];
  } else {
    // Event rounds: avoid repeat opponents within this event; 'balanced' also spreads win rates
    const W = new Map();
    for (const r of detail.rounds) for (const p of r.pods) for (const a of p.players) for (const b of p.players)
      if (a.user_id < b.user_id) { const k = pairKey(a.user_id, b.user_id); W.set(k, (W.get(k) || 0) + 1); }
    const winrates = new Map((await playerStats(db)).filter(s => s.games).map(s => [s.id, s.winrate]));
    plan = planCycle({ players, mode: seeding === 'winners' ? 'fill' : settings.pod_mode, pairing: seeding === 'balanced' ? 'balanced' : 'mix', weights: W, winrates });
    need(plan[0].pods.length, 400, 'Need at least 3 players for a pod');
  }
  const roundNo = (last?.round_no || 0) + 1;
  const extra = detail.event.status === 'open' ? [stmt(db, `UPDATE events SET status = 'running' WHERE id = ?`, detail.event.id)] : [];
  await saveRounds(db, detail.event.id, plan, seeding, roundNo, extra);
  return json({ round_no: roundNo, sitting_out: plan[0].byes });
}, { admin: true });

route('DELETE', '/api/rounds/:id', async ({ env, user, params }) => {
  const db = env.DB;
  const r = await one(db, 'SELECT r.*, e.kind FROM rounds r JOIN events e ON e.id = r.event_id WHERE r.id = ?', params.id); need(r, 404, 'Round not found');
  need(r.kind === 'event', 400, 'Remake weekly pods from the Pods page');
  const later = await one(db, 'SELECT 1 FROM rounds WHERE event_id = ? AND round_no > ?', r.event_id, r.round_no);
  need(!later, 400, 'Only the latest round can be removed');
  await db.batch([
    stmt(db, 'UPDATE games SET pod_id = NULL WHERE pod_id IN (SELECT id FROM pods WHERE round_id = ?)', r.id),
    stmt(db, 'DELETE FROM rounds WHERE id = ?', r.id),
  ]);
  await audit(db, user.id, 'round_delete', `event #${r.event_id} round ${r.round_no}`);
  return json({ ok: true });
}, { admin: true });

async function podWithAccess(env, user, podId) {
  const p = await one(env.DB, `SELECT p.*, e.kind, e.status AS event_status, c.status AS cycle_status FROM pods p
    JOIN rounds r ON r.id = p.round_id JOIN events e ON e.id = r.event_id LEFT JOIN cycles c ON c.event_id = e.id WHERE p.id = ?`, podId);
  need(p, 404, 'Pod not found');
  const members = (await all(env.DB, 'SELECT user_id FROM pod_players WHERE pod_id = ?', p.id)).map(r => r.user_id);
  const admin = user.role === 'admin';
  need(admin || members.includes(user.id), 403, "You're not in this pod");
  need(admin || (p.cycle_status !== 'closed' && p.event_status !== 'finished'), 403, 'This has finished — ask an organiser to add the result');
  return { pod: p, members };
}

route('PUT', '/api/pods/:id', async ({ env, user, params, body }) => {
  const { pod } = await podWithAccess(env, user, params.id);
  const link = str(body.table_link, 300);
  need(isUrl(link), 400, 'Paste the full lobby link, starting https://');
  await run(env.DB, 'UPDATE pods SET table_link = ? WHERE id = ?', link, pod.id);
  return json({ ok: true });
});

route('POST', '/api/pods/:id/result', async ({ env, user, params, body }) => {
  const { pod, members } = await podWithAccess(env, user, params.id);
  need(!pod.game_id, 409, 'This pod already has a result — an organiser can change it from the game page');
  const r = await one(env.DB, 'SELECT r.event_id FROM rounds r WHERE r.id = ?', pod.round_id);
  // Same rule as the pod card: the deck registered for this event, else the player's latest current deck
  const entrants = new Map((await all(env.DB, `SELECT pp.user_id, COALESCE(ee.deck_id,
      (SELECT x.id FROM decks x WHERE x.user_id = pp.user_id AND x.status = 'current' ORDER BY x.updated_at DESC LIMIT 1)) AS deck_id
    FROM pod_players pp LEFT JOIN event_entrants ee ON ee.event_id = ? AND ee.user_id = pp.user_id WHERE pp.pod_id = ?`, r.event_id, pod.id)).map(e => [e.user_id, e.deck_id]));
  const decks = body.decks && typeof body.decks === 'object' ? body.decks : {};
  const players = members.map(uid => ({ user_id: uid, deck_id: decks[uid] ?? entrants.get(uid) ?? null }));
  const gameId = await createGame(env, user, { ...body, players, table_link: body.table_link || pod.table_link }, pod.id);
  await refreshGameStatus(env.DB, gameId);
  const linked = await one(env.DB, 'SELECT game_id FROM pods WHERE id = ?', pod.id);
  if (linked.game_id !== gameId) { // someone else reported at the same moment — keep theirs
    await run(env.DB, 'DELETE FROM games WHERE id = ?', gameId);
    throw new HttpError(409, 'Someone in your pod reported the result just now');
  }
  return json({ game_id: gameId });
});

// ---- pod cycles (weekly / fortnightly four-player pods)
const SETTING_RULES = {
  cycle_length_days: (v) => ['7', '14'].includes(String(v)),
  cycle_anchor: (v) => isDate(v),
  rounds_per_cycle: (v) => ['1', '2', '3'].includes(String(v)),
  pod_mode: (v) => ['fill', 'byes'].includes(v),
  pairing: (v) => ['mix', 'balanced'].includes(v),
  auto_generate: (v) => ['0', '1'].includes(String(v)),
};
async function getSettings(db) {
  const rows = await all(db, 'SELECT key, value FROM settings');
  const s = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return { ...s, cycle_length_days: +s.cycle_length_days || 7, rounds_per_cycle: +s.rounds_per_cycle || 1, auto_generate: s.auto_generate === '1' };
}
const fmtDay = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const cycleName = (w) => `Pods ${fmtDay(w.starts_on)} – ${fmtDay(w.ends_on)}`;

async function cyclePlan(db, settings, window) {
  const [players, byeRows, stats, weights] = await Promise.all([
    all(db, `SELECT u.id, u.display_name FROM users u WHERE u.active = 1 AND u.in_rotation = 1
      AND NOT EXISTS (SELECT 1 FROM availability a WHERE a.user_id = u.id AND a.starts_on = ? AND a.available = 0)`, window.starts_on),
    all(db, 'SELECT user_id, COUNT(*) AS n FROM cycle_byes GROUP BY user_id'),
    playerStats(db),
    meetingWeights(db, window.starts_on),
  ]);
  const plan = planCycle({
    players: players.map(p => p.id), rounds: settings.rounds_per_cycle, mode: settings.pod_mode, pairing: settings.pairing,
    weights, byeCounts: new Map(byeRows.map(r => [r.user_id, r.n])),
    winrates: new Map(stats.filter(s => s.games >= 3).map(s => [s.id, s.winrate])),
  });
  return { players, plan };
}

/** Make a cycle's pods. Idempotent: a second call for the same start date returns the existing cycle. */
async function generateCycle(env, { startsOn, byUser = null, replace = false }) {
  const db = env.DB;
  const settings = await getSettings(db);
  const w = cycleWindow(startsOn || today(), settings.cycle_anchor, settings.cycle_length_days);
  let existing = await one(db, 'SELECT * FROM cycles WHERE starts_on = ?', w.starts_on);
  if (existing && !replace) return { cycle: existing, created: false };
  if (existing) {
    const played = await one(db, `SELECT 1 FROM pods p JOIN rounds r ON r.id = p.round_id WHERE r.event_id = ? AND p.game_id IS NOT NULL`, existing.event_id ?? -1);
    need(!played, 409, 'A result has already been reported this cycle, so the pods can\'t be remade');
    await db.batch([stmt(db, 'DELETE FROM events WHERE id = ?', existing.event_id ?? -1), stmt(db, 'DELETE FROM cycles WHERE id = ?', existing.id)]);
  }
  const { players, plan } = await cyclePlan(db, settings, w);
  need(plan[0].pods.length, 400, `Only ${players.length} player${players.length === 1 ? ' is' : 's are'} in for this cycle — pods need at least 3`);
  // Claim the cycle first: UNIQUE(starts_on) means a concurrent run (cron + organiser) can't make a second set
  try {
    await run(db, 'INSERT INTO cycles (starts_on, ends_on, generated_by) VALUES (?,?,?)', w.starts_on, w.ends_on, byUser);
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) return { cycle: await one(db, 'SELECT * FROM cycles WHERE starts_on = ?', w.starts_on), created: false };
    throw e;
  }
  const cycle = await one(db, 'SELECT * FROM cycles WHERE starts_on = ?', w.starts_on);
  try {
    const ev = await run(db, `INSERT INTO events (name, format, status, starts_at, notes, kind, created_by) VALUES (?, 'pods', 'running', ?, ?, 'cycle', ?)`,
      cycleName(w), w.starts_on, '', byUser);
    const eventId = ev.meta.last_row_id;
    const inPods = new Set(plan.flatMap(r => r.pods.flat()));
    const extra = [stmt(db, 'UPDATE cycles SET event_id = ? WHERE id = ?', eventId, cycle.id)];
    for (const uid of inPods) extra.push(stmt(db, 'INSERT INTO event_entrants (event_id, user_id) VALUES (?,?)', eventId, uid));
    plan.forEach((r, i) => r.byes.forEach(uid => extra.push(stmt(db, 'INSERT INTO cycle_byes (cycle_id, round_no, user_id) VALUES (?,?,?)', cycle.id, i + 1, uid))));
    await saveRounds(db, eventId, plan, `cycle-${settings.pairing}`, 1, extra);
  } catch (e) {
    await db.batch([stmt(db, 'DELETE FROM events WHERE id = (SELECT event_id FROM cycles WHERE id = ?)', cycle.id), stmt(db, 'DELETE FROM cycles WHERE id = ?', cycle.id)]);
    throw e;
  }
  await audit(db, byUser, replace ? 'cycle_remake' : 'cycle_generate', `${w.starts_on}: ${plan.map(r => r.pods.length + ' pods').join(', ')}`);
  return { cycle: await one(db, 'SELECT * FROM cycles WHERE id = ?', cycle.id), created: true, plan, players };
}

async function postPodsToDiscord(env, cycleId) {
  if (!env.DISCORD_WEBHOOK_URL) return;
  const db = env.DB;
  const c = await one(db, 'SELECT * FROM cycles WHERE id = ?', cycleId);
  if (!c?.event_id) return;
  const d = await eventDetail(db, c.event_id);
  const lines = [`**${cycleName(c)}** — four-player free-for-all`];
  for (const r of d.rounds) {
    if (d.rounds.length > 1) lines.push(`__Round ${r.round_no}__`);
    for (const p of r.pods) lines.push(`Pod ${p.pod_no}: ${p.players.map(x => x.display_name).join(', ')}`);
  }
  const byes = [...new Set((c && d.cycle?.byes || []).map(b => b.display_name))];
  if (byes.length) lines.push(`Sitting out: ${byes.join(', ')}`);
  if (env.SITE_URL) lines.push(`Set up your table and report results: ${env.SITE_URL.replace(/\/$/, '')}/#/pods`);
  const res = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    // allowed_mentions empty: a display name like "@everyone" can never ping the server
    body: JSON.stringify({ content: lines.join('\n').slice(0, 2000), allowed_mentions: { parse: [] }, username: (env.LEAGUE_NAME || 'Progression League').slice(0, 80) }),
  }).catch((e) => ({ ok: false, status: String(e) }));
  if (!res.ok) console.log(JSON.stringify({ event: 'discord_post_failed', status: res.status }));
}

async function closeEndedCycles(db) {
  const t = today();
  await db.batch([
    stmt(db, `UPDATE events SET status = 'finished' WHERE id IN (SELECT event_id FROM cycles WHERE status = 'active' AND ends_on < ?)`, t),
    stmt(db, `UPDATE cycles SET status = 'closed' WHERE status = 'active' AND ends_on < ?`, t),
  ]);
}

/** The daily job. Safe to run any number of times. */
async function runSchedule(env) {
  const db = env.DB;
  await closeEndedCycles(db);
  const settings = await getSettings(db);
  let made = null;
  if (settings.auto_generate && today() >= settings.cycle_anchor) {
    try {
      const r = await generateCycle(env, { startsOn: today() });
      if (r.created) { made = r.cycle.starts_on; await postPodsToDiscord(env, r.cycle.id); }
    } catch (e) {
      console.log(JSON.stringify({ event: 'cycle_generate_skipped', reason: e.message }));
    }
  }
  await db.batch([
    stmt(db, `DELETE FROM sessions WHERE expires_at < datetime('now')`),
    stmt(db, `DELETE FROM login_attempts WHERE window_start < datetime('now', '-1 day')`),
  ]);
  console.log(JSON.stringify({ event: 'schedule_ran', made }));
  return made;
}

route('GET', '/api/cycles', async ({ env, user }) => {
  const db = env.DB;
  const settings = await getSettings(db);
  const t = today();
  const cur = cycleWindow(t, settings.cycle_anchor, settings.cycle_length_days);
  const upcoming = t < settings.cycle_anchor;
  const next = upcoming ? cur : cycleWindow(addDays(cur.ends_on, 1), settings.cycle_anchor, settings.cycle_length_days);
  const curRow = await one(db, 'SELECT * FROM cycles WHERE starts_on = ?', cur.starts_on);
  const current = curRow?.event_id ? await eventDetail(db, curRow.event_id) : null;
  const [rotation, outNext, outCur, history] = await Promise.all([
    all(db, 'SELECT id, display_name FROM users WHERE active = 1 AND in_rotation = 1 ORDER BY display_name COLLATE NOCASE'),
    all(db, 'SELECT user_id FROM availability WHERE starts_on = ? AND available = 0', next.starts_on),
    all(db, 'SELECT user_id FROM availability WHERE starts_on = ? AND available = 0', cur.starts_on),
    all(db, `SELECT c.*, (SELECT COUNT(*) FROM pods p JOIN rounds r ON r.id = p.round_id WHERE r.event_id = c.event_id) AS pods,
      (SELECT COUNT(*) FROM pods p JOIN rounds r ON r.id = p.round_id WHERE r.event_id = c.event_id AND p.game_id IS NOT NULL) AS played
      FROM cycles c ORDER BY c.starts_on DESC LIMIT 12`),
  ]);
  const outN = new Set(outNext.map(r => r.user_id)), outC = new Set(outCur.map(r => r.user_id));
  let me = null;
  if (user) {
    const u = await one(db, 'SELECT in_rotation FROM users WHERE id = ?', user.id);
    me = { in_rotation: !!u.in_rotation, out_next: outN.has(user.id), out_current: outC.has(user.id) };
  }
  return json({
    settings, today: t, upcoming,
    current: { ...cur, cycle: curRow, detail: current, days_left: Math.max(0, Math.round((Date.parse(cur.ends_on) - Date.parse(t)) / 86400000) + 1),
      in_count: rotation.filter(r => !outC.has(r.id)).length },
    next: { ...next, same_as_current: next.starts_on === cur.starts_on, in_count: rotation.filter(r => !outN.has(r.id)).length,
      out: rotation.filter(r => outN.has(r.id)).map(r => r.display_name) },
    me, history, discord: !!env.DISCORD_WEBHOOK_URL,
  });
});

route('PUT', '/api/cycles/settings', async ({ env, user, body }) => {
  const db = env.DB, changes = [];
  for (const [k, ok] of Object.entries(SETTING_RULES)) {
    if (body[k] === undefined) continue;
    const v = typeof body[k] === 'boolean' ? (body[k] ? '1' : '0') : String(body[k]);
    need(ok(v), 400, `"${k}" has an invalid value`);
    changes.push(stmt(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, v));
  }
  if (changes.length) await db.batch(changes);
  await audit(db, user.id, 'settings_change', JSON.stringify(Object.fromEntries(Object.keys(SETTING_RULES).filter(k => body[k] !== undefined).map(k => [k, body[k]]))));
  return json(await getSettings(db));
}, { admin: true });

route('PUT', '/api/cycles/availability', async ({ env, user, body }) => {
  const db = env.DB;
  const settings = await getSettings(db);
  const uid = user.role === 'admin' && body.user_id ? intOrNull(body.user_id) : user.id;
  need(isDate(body.starts_on), 400, 'Which cycle?');
  const w = cycleWindow(body.starts_on, settings.cycle_anchor, settings.cycle_length_days);
  need(w.starts_on === body.starts_on, 400, "That date isn't the start of a cycle");
  need(w.ends_on >= today(), 400, 'That cycle has already finished');
  await run(db, `INSERT INTO availability (user_id, starts_on, available) VALUES (?,?,?)
    ON CONFLICT(user_id, starts_on) DO UPDATE SET available = excluded.available`, uid, w.starts_on, body.available === false ? 0 : 1);
  if (uid !== user.id) await audit(db, user.id, 'availability_set', `user #${uid} ${w.starts_on} ${body.available === false ? 'out' : 'in'}`);
  return json({ ok: true });
});

route('POST', '/api/cycles/preview', async ({ env, body }) => {
  const db = env.DB;
  const settings = await getSettings(db);
  const w = cycleWindow(isDate(body.starts_on) ? body.starts_on : today(), settings.cycle_anchor, settings.cycle_length_days);
  const { players, plan } = await cyclePlan(db, settings, w);
  const name = new Map(players.map(p => [p.id, p.display_name]));
  return json({
    ...w, players: players.length,
    rounds: plan.map(r => ({ pods: r.pods.map(p => p.map(id => ({ id, display_name: name.get(id) }))), byes: r.byes.map(id => ({ id, display_name: name.get(id) })) })),
  });
}, { admin: true });

route('POST', '/api/cycles/generate', async ({ env, user, body }) => {
  const r = await generateCycle(env, { startsOn: isDate(body.starts_on) ? body.starts_on : today(), byUser: user.id, replace: body.replace === true });
  need(r.created, 409, 'Pods for this cycle already exist — use Remake to replace them');
  if (body.post !== false) await postPodsToDiscord(env, r.cycle.id);
  return json({ cycle_id: r.cycle.id, event_id: r.cycle.event_id });
}, { admin: true });

// ---- bans
route('GET', '/api/bans', async ({ env }) => {
  const history = await all(env.DB, `SELECT b.*, c.display_name AS chosen_by_name, f.display_name AS for_user_name FROM bans b
    LEFT JOIN users c ON c.id = b.chosen_by LEFT JOIN users f ON f.id = b.for_user ORDER BY b.created_at DESC, b.id DESC`);
  const banned = [...(await bannedSet(env.DB)).values()].sort();
  return json({ banned, history });
});

route('POST', '/api/bans', async ({ env, user, body }) => {
  const card = str(body.card_name, 150); need(card, 400, 'Which card?');
  const action = ['ban', 'unban', 'pick'].includes(body.action) ? body.action : 'ban';
  if (action === 'pick') need(intOrNull(body.for_user), 400, 'Pick whose pool gets the card');
  const r = await run(env.DB, 'INSERT INTO bans (card_name, action, category, reason, chosen_by, for_user, month) VALUES (?,?,?,?,?,?,?)',
    card, action, str(body.category, 30) || 'progressive', str(body.reason, 500), intOrNull(body.chosen_by), intOrNull(body.for_user),
    /^\d{4}-\d{2}$/.test(body.month || '') ? body.month : today().slice(0, 7));
  await audit(env.DB, user.id, 'ban_' + action, card);
  return json({ id: r.meta.last_row_id });
}, { admin: true });

route('DELETE', '/api/bans/:id', async ({ env, user, params }) => {
  const b = await one(env.DB, 'SELECT * FROM bans WHERE id = ?', params.id); need(b, 404, 'Not found');
  await run(env.DB, 'DELETE FROM bans WHERE id = ?', b.id);
  await audit(env.DB, user.id, 'ban_history_delete', `${b.action} ${b.card_name}`);
  return json({ ok: true });
}, { admin: true });

// ---- card data proxy (Scryfall), slimmed down and cached at the edge for a week
const slimFace = (f) => f && ({ name: f.name, type_line: f.type_line, image_uris: f.image_uris && { normal: f.image_uris.normal, art_crop: f.image_uris.art_crop } });
route('POST', '/api/cards', async ({ body, ctx }) => {
  const ids = Array.isArray(body.identifiers) ? body.identifiers.slice(0, 75).map((i) => {
    const o = { name: str(i.name, 150) }; if (i.set) o.set = str(i.set, 8).toLowerCase(); return o;
  }).filter((i) => i.name) : [];
  need(ids.length, 400, 'No cards asked for');
  const key = JSON.stringify(ids);
  const digest = b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))).replace(/[+/=]/g, '_');
  const cacheReq = new Request('https://cards-cache.internal/' + digest);
  const cache = caches.default;
  const hit = await cache.match(cacheReq);
  if (hit) return new Response(hit.body, hit);
  const res = await fetch('https://api.scryfall.com/cards/collection', {
    method: 'POST', body: JSON.stringify({ identifiers: ids }),
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'ProgressionLeague/1.0 (Cloudflare Worker)' },
  }).catch(() => null);
  need(res, 502, 'Could not reach Scryfall — try again in a minute');
  need(res.ok, 502, 'Scryfall is not answering right now — try again in a minute');
  const data = await res.json();
  const out = {
    data: (data.data || []).map((c) => ({ name: c.name, set: c.set, type_line: c.type_line, color_identity: c.color_identity, scryfall_uri: c.scryfall_uri,
      image_uris: slimFace(c)?.image_uris, card_faces: c.card_faces?.map(slimFace) })),
    not_found: data.not_found || [],
  };
  const response = json(out, 200, { 'cache-control': 'public, max-age=604800' });
  ctx.waitUntil(cache.put(cacheReq, response.clone()));
  return response;
}, { public: true });

// ---- admin
route('GET', '/api/admin/users', async ({ env }) => json(await all(env.DB,
  'SELECT id, username, display_name, role, active, in_rotation, created_at FROM users ORDER BY display_name COLLATE NOCASE')), { admin: true });

route('GET', '/api/admin/audit', async ({ env }) => json(await all(env.DB,
  `SELECT a.*, u.display_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 100`)), { admin: true });

route('PUT', '/api/admin/users/:id', async ({ env, user, params, body }) => {
  const db = env.DB;
  const u = await one(db, 'SELECT * FROM users WHERE id = ?', params.id); need(u, 404, 'User not found');
  const role = ['player', 'admin'].includes(body.role) ? body.role : u.role;
  const active = body.active === undefined ? u.active : (body.active ? 1 : 0);
  const rotation = body.in_rotation === undefined ? u.in_rotation : (body.in_rotation ? 1 : 0);
  need(!(u.id === user.id && (role !== 'admin' || !active)), 400, "You can't demote or deactivate yourself");
  const stmts = [stmt(db, 'UPDATE users SET role = ?, active = ?, in_rotation = ? WHERE id = ?', role, active, rotation, u.id)];
  const changed = [];
  if (role !== u.role) changed.push(`role ${u.role}→${role}`);
  if (active !== u.active) changed.push(active ? 'reactivated' : 'deactivated');
  if (rotation !== u.in_rotation) changed.push(rotation ? 'added to weekly pods' : 'removed from weekly pods');
  if (body.new_password) {
    need(String(body.new_password).length >= 8 && String(body.new_password).length <= 200, 400, 'Password must be 8–200 characters');
    const n = await makePassword(env, String(body.new_password));
    stmts.push(stmt(db, 'UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', n.hash, n.salt, u.id));
    changed.push('password reset');
  }
  if (body.new_password || !active || role !== u.role) stmts.push(stmt(db, 'DELETE FROM sessions WHERE user_id = ?', u.id)); // force a fresh login
  await db.batch(stmts);
  if (changed.length) await audit(db, user.id, 'user_change', `${u.username}: ${changed.join(', ')}`);
  return json({ ok: true });
}, { admin: true });

route('GET', '/api/admin/export', async ({ env }) => {
  const tables = ['users', 'sets', 'pool_submissions', 'decks', 'deck_versions', 'games', 'game_players', 'events', 'event_entrants', 'rounds', 'pods', 'pod_players', 'bans'];
  const out = { exported_at: new Date().toISOString() };
  for (const t of tables) out[t] = await all(env.DB, `SELECT * FROM ${t}`);
  for (const u of out.users) { delete u.pass_hash; delete u.pass_salt; }
  return json(out, 200, { 'content-disposition': `attachment; filename="league-export-${out.exported_at.slice(0, 10)}.json"` });
}, { admin: true });

// ---------------------------------------------------------------- entry
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runSchedule(env));
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      const match = routes.find(r => r.method === req.method && r.re.test(url.pathname));
      need(match, 404, 'Not found');
      const m = url.pathname.match(match.re);
      const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      const user = await currentUser(env, req);
      const mutating = req.method !== 'GET';
      if (mutating) {
        // CSRF guard: only accept JSON bodies from same-origin fetch
        need((req.headers.get('content-type') || '').includes('application/json'), 415, 'Expected JSON');
        const origin = req.headers.get('origin');
        need(!origin || origin === url.origin, 403, 'Cross-site request blocked');
      }
      if (!match.public && (mutating || env.PRIVATE === 'true')) need(user, 401, 'Please log in');
      if (match.admin) need(user?.role === 'admin', 403, 'Organisers only');
      let body = {};
      if (mutating) { try { body = await req.json(); } catch { body = {}; } }
      return await match.handler({ req, env, ctx, url, params, user, body });
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: 'Something went wrong on the server' }, 500);
    }
  },
};
