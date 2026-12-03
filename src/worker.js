// Progression League — Cloudflare Worker API
// Static frontend is served from /public via the ASSETS binding; everything under /api/* lands here.

import { parseList, deckCards, tally, normName, countCards, BASICS } from '../public/js/cardlist.js';

const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000; // Workers' maximum for PBKDF2

// ---------------------------------------------------------------- helpers
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const bad = (msg) => { throw new HttpError(400, msg); };
const need = (cond, status, msg) => { if (!cond) throw new HttpError(status, msg); };

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const randToken = (bytes = 32) => {
  const a = new Uint8Array(bytes); crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
};
async function hashPassword(password, saltB64) {
  const salt = saltB64 ? Uint8Array.from(atob(saltB64), c => c.charCodeAt(0)) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' }, key, 256);
  return { hash: b64(bits), salt: b64(salt) };
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const r = new Uint32Array(1); crypto.getRandomValues(r);
    const j = r[0] % (i + 1); [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);
const intOrNull = (v) => (v === '' || v == null || isNaN(+v) ? null : Math.trunc(+v));
const isUrl = (v) => !v || /^https?:\/\/[^\s]+$/i.test(v);

// ---------------------------------------------------------------- db helpers
const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...p).all()).results;
const one = (db, sql, ...p) => db.prepare(sql).bind(...p).first();
const run = (db, sql, ...p) => db.prepare(sql).bind(...p).run();

// ---------------------------------------------------------------- auth
function cookie(req, name) {
  const c = req.headers.get('cookie') || '';
  const m = c.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function sessionCookie(token, maxAge) {
  return `pl_session=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
async function currentUser(env, req) {
  const token = cookie(req, 'pl_session');
  if (!token) return null;
  return one(env.DB,
    `SELECT u.id, u.username, u.display_name, u.role, u.avatar_card, u.active FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > datetime('now') AND u.active = 1`, token);
}
async function createSession(env, userId) {
  const token = randToken();
  await run(env.DB, `INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+${SESSION_DAYS} days'))`, token, userId);
  await run(env.DB, `DELETE FROM sessions WHERE expires_at < datetime('now')`);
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

// ---------------------------------------------------------------- pods
function podSizes(n) {
  if (n < 2) bad('Need at least 2 players to make a pod');
  let k = Math.ceil(n / 4);
  while (k > 1 && n / k < 3) k--;
  const base = Math.floor(n / k), extra = n % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}
function chunk(players, sizes) {
  const pods = []; let i = 0;
  for (const s of sizes) { pods.push(players.slice(i, i + s)); i += s; }
  return pods;
}
function snake(players, sizes) {
  // Deal strongest-first across pods, reversing direction each pass (1,2,3,3,2,1…)
  const pods = sizes.map(() => []);
  let i = 0, pass = 0;
  while (i < players.length) {
    const order = [...pods.keys()]; if (pass % 2) order.reverse();
    for (const p of order) if (i < players.length && pods[p].length < sizes[p]) pods[p].push(players[i++]);
    pass++;
  }
  return pods;
}
function repeatScore(pods, met) {
  let s = 0;
  for (const pod of pods) for (let i = 0; i < pod.length; i++) for (let j = i + 1; j < pod.length; j++)
    s += met.get(pod[i] + ':' + pod[j]) || met.get(pod[j] + ':' + pod[i]) || 0;
  return s;
}

// ---------------------------------------------------------------- router
const routes = [];
const route = (method, pattern, handler, opts = {}) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$');
  routes.push({ method, re, keys, handler, ...opts });
};

// ---- auth & me
route('POST', '/api/auth/register', async ({ env, body }) => {
  const username = str(body.username, 32).toLowerCase();
  const display = str(body.display_name, 48) || username;
  need(/^[a-z0-9_.-]{3,32}$/.test(username), 400, 'Username must be 3–32 characters: letters, numbers, _ . -');
  need(String(body.password || '').length >= 8, 400, 'Password must be at least 8 characters');
  const count = (await one(env.DB, 'SELECT COUNT(*) AS n FROM users')).n;
  if (env.LEAGUE_CODE) need(str(body.league_code) === env.LEAGUE_CODE, 403, 'That league code is not right — ask an organiser');
  need(!(await one(env.DB, 'SELECT id FROM users WHERE username = ?', username)), 409, 'That username is taken');
  const { hash, salt } = await hashPassword(String(body.password));
  const role = count === 0 ? 'admin' : 'player'; // first account becomes the organiser
  const r = await run(env.DB, 'INSERT INTO users (username, display_name, pass_hash, pass_salt, role) VALUES (?,?,?,?,?)', username, display, hash, salt, role);
  const token = await createSession(env, r.meta.last_row_id);
  return json({ ok: true, role }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}, { public: true });

route('POST', '/api/auth/login', async ({ env, body }) => {
  const u = await one(env.DB, 'SELECT * FROM users WHERE username = ?', str(body.username, 32).toLowerCase());
  const { hash } = await hashPassword(String(body.password || ''), u?.pass_salt || b64(new Uint8Array(16)));
  need(u && u.active && safeEqual(hash, u.pass_hash), 401, 'Wrong username or password');
  const token = await createSession(env, u.id);
  return json({ ok: true }, 200, { 'set-cookie': sessionCookie(token, SESSION_DAYS * 86400) });
}, { public: true });

route('POST', '/api/auth/logout', async ({ env, req }) => {
  const t = cookie(req, 'pl_session');
  if (t) await run(env.DB, 'DELETE FROM sessions WHERE token = ?', t);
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
  await run(env.DB, `UPDATE users SET display_name = ?, bio = ?, avatar_card = ?, playgroup_name = ?, discord_name = ?, cube_url = ? WHERE id = ?`,
    str(body.display_name, 48) || user.username, str(body.bio, 2000), str(body.avatar_card, 150),
    str(body.playgroup_name, 64), str(body.discord_name, 64), str(body.cube_url, 300), user.id);
  return json({ ok: true });
});

route('PUT', '/api/me/password', async ({ env, user, body }) => {
  const u = await one(env.DB, 'SELECT * FROM users WHERE id = ?', user.id);
  const { hash } = await hashPassword(String(body.current || ''), u.pass_salt);
  need(safeEqual(hash, u.pass_hash), 403, 'Current password is wrong');
  need(String(body.password || '').length >= 8, 400, 'New password must be at least 8 characters');
  const n = await hashPassword(String(body.password));
  await run(env.DB, 'UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', n.hash, n.salt, user.id);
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
                                FROM events e WHERE status != 'finished' ORDER BY COALESCE(starts_at, created_at) LIMIT 6`);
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
  const u = await one(db, `SELECT id, username, display_name, role, bio, avatar_card, playgroup_name, discord_name, cube_url, created_at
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
route('PUT', '/api/sets/:code', async ({ env, params, body }) => {
  await run(env.DB, `UPDATE sets SET released = ?, league_block = ?, league_release = ?, boosters = ? WHERE code = ?`,
    body.released ? 1 : 0, str(body.league_block, 40) || null, str(body.league_release, 20) || null, intOrNull(body.boosters), params.code);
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
  const ids = games.map(g => g.id);
  const players = await all(db, `SELECT gp.*, u.display_name, d.name AS deck_name, v.commander, v.version_no
    FROM game_players gp JOIN users u ON u.id = gp.user_id LEFT JOIN decks d ON d.id = gp.deck_id LEFT JOIN deck_versions v ON v.id = gp.deck_version_id
    WHERE gp.game_id IN (${ids.map(() => '?').join(',')})`, ...ids);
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
  const players = Array.isArray(body.players) ? body.players : [];
  need(players.length >= 2 && players.length <= 6, 400, 'A game needs 2–6 players');
  const ids = players.map(p => intOrNull(p.user_id));
  need(new Set(ids).size === ids.length && ids.every(Boolean), 400, 'Each player can only be in the game once');
  const winner = intOrNull(body.winner_id);
  need(winner === null || ids.includes(winner), 400, 'The winner has to be one of the players');
  need(isUrl(str(body.table_link, 300)), 400, 'Table link must be a web address');
  const isAdmin = user.role === 'admin';
  need(isAdmin || ids.includes(user.id), 403, "You can only log games you played in");
  const played = /^\d{4}-\d{2}-\d{2}$/.test(body.played_on) ? body.played_on : new Date().toISOString().slice(0, 10);
  const r = await run(db, `INSERT INTO games (played_on, duration_min, winner_id, notes, table_link, platform, pod_id, status, created_by) VALUES (?,?,?,?,?,?,?,?,?)`,
    played, intOrNull(body.duration_min), winner, str(body.notes, 4000), str(body.table_link, 300), str(body.platform, 40) || 'Playgroup Live',
    podId, isAdmin ? 'confirmed' : 'pending', user.id);
  const gameId = r.meta.last_row_id;
  for (const p of players) {
    const uid = intOrNull(p.user_id);
    let deckId = intOrNull(p.deck_id), versionId = null;
    if (deckId) {
      const v = await one(db, `SELECT v.id FROM deck_versions v JOIN decks d ON d.id = v.deck_id WHERE d.id = ? AND d.user_id = ? ORDER BY v.version_no DESC LIMIT 1`, deckId, uid);
      if (v) versionId = v.id; else deckId = null;
    }
    await run(db, 'INSERT INTO game_players (game_id, user_id, deck_id, deck_version_id, confirmed) VALUES (?,?,?,?,?)',
      gameId, uid, deckId, versionId, (uid === user.id || isAdmin) ? 1 : 0);
  }
  return gameId;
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

route('PUT', '/api/games/:id', async ({ env, params, body }) => {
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
  return json({ ok: true });
}, { admin: true });

route('DELETE', '/api/games/:id', async ({ env, params }) => {
  await run(env.DB, 'UPDATE pods SET game_id = NULL WHERE game_id = ?', params.id);
  await run(env.DB, 'DELETE FROM games WHERE id = ?', params.id);
  return json({ ok: true });
}, { admin: true });

// ---- events / brackets
async function eventDetail(db, id) {
  const e = await one(db, 'SELECT * FROM events WHERE id = ?', id);
  need(e, 404, 'Event not found');
  const entrants = await all(db, `SELECT ee.*, u.display_name, u.avatar_card, d.name AS deck_name FROM event_entrants ee
    JOIN users u ON u.id = ee.user_id LEFT JOIN decks d ON d.id = ee.deck_id WHERE ee.event_id = ? ORDER BY u.display_name COLLATE NOCASE`, id);
  const rounds = await all(db, 'SELECT * FROM rounds WHERE event_id = ? ORDER BY round_no', id);
  const pods = rounds.length ? await all(db, `SELECT p.*, g.winner_id, g.status AS game_status, w.display_name AS winner_name FROM pods p
    LEFT JOIN games g ON g.id = p.game_id LEFT JOIN users w ON w.id = g.winner_id
    WHERE p.round_id IN (${rounds.map(() => '?').join(',')}) ORDER BY p.pod_no`, ...rounds.map(r => r.id)) : [];
  const pp = pods.length ? await all(db, `SELECT pp.*, u.display_name, u.avatar_card FROM pod_players pp JOIN users u ON u.id = pp.user_id
    WHERE pp.pod_id IN (${pods.map(() => '?').join(',')}) ORDER BY pp.seat`, ...pods.map(p => p.id)) : [];
  for (const p of pods) p.players = pp.filter(x => x.pod_id === p.id);
  for (const r of rounds) r.pods = pods.filter(p => p.round_id === r.id);
  // standings: wins within the event
  const standing = new Map(entrants.map(en => [en.user_id, { user_id: en.user_id, display_name: en.display_name, played: 0, wins: 0 }]));
  for (const p of pods) {
    if (!p.game_id) continue;
    for (const pl of p.players) {
      const s = standing.get(pl.user_id) || { user_id: pl.user_id, display_name: pl.display_name, played: 0, wins: 0 };
      s.played++; if (p.winner_id === pl.user_id) s.wins++;
      standing.set(pl.user_id, s);
    }
  }
  const standings = [...standing.values()].sort((a, b) => b.wins - a.wins || a.played - b.played || a.display_name.localeCompare(b.display_name));
  return { event: e, entrants, rounds, standings };
}

route('GET', '/api/events', async ({ env }) => json(await all(env.DB, `SELECT e.*,
    (SELECT COUNT(*) FROM event_entrants WHERE event_id = e.id AND dropped = 0) AS entrants,
    (SELECT COUNT(*) FROM rounds WHERE event_id = e.id) AS rounds
  FROM events e ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, COALESCE(starts_at, created_at) DESC`)));

route('GET', '/api/events/:id', async ({ env, params }) => json(await eventDetail(env.DB, params.id)));

route('POST', '/api/events', async ({ env, user, body }) => {
  const name = str(body.name, 80); need(name, 400, 'Name the event');
  const r = await run(env.DB, 'INSERT INTO events (name, format, starts_at, notes, created_by) VALUES (?,?,?,?,?)',
    name, body.format === 'knockout' ? 'knockout' : 'pods', str(body.starts_at, 30) || null, str(body.notes, 4000), user.id);
  const id = r.meta.last_row_id;
  if (Array.isArray(body.user_ids)) for (const uid of body.user_ids)
    await run(env.DB, 'INSERT OR IGNORE INTO event_entrants (event_id, user_id) VALUES (?,?)', id, intOrNull(uid));
  return json({ id });
}, { admin: true });

route('PUT', '/api/events/:id', async ({ env, params, body }) => {
  const e = await one(env.DB, 'SELECT * FROM events WHERE id = ?', params.id); need(e, 404, 'Event not found');
  await run(env.DB, 'UPDATE events SET name = ?, status = ?, starts_at = ?, notes = ? WHERE id = ?',
    str(body.name, 80) || e.name, ['open', 'running', 'finished'].includes(body.status) ? body.status : e.status,
    body.starts_at === undefined ? e.starts_at : (str(body.starts_at, 30) || null), str(body.notes ?? e.notes, 4000), e.id);
  return json({ ok: true });
}, { admin: true });

route('DELETE', '/api/events/:id', async ({ env, params }) => {
  await run(env.DB, 'UPDATE games SET pod_id = NULL WHERE pod_id IN (SELECT p.id FROM pods p JOIN rounds r ON r.id = p.round_id WHERE r.event_id = ?)', params.id);
  await run(env.DB, 'DELETE FROM events WHERE id = ?', params.id);
  return json({ ok: true });
}, { admin: true });

// Join / leave (self) — or admin adds/removes anyone with user_id
route('POST', '/api/events/:id/entrants', async ({ env, user, params, body }) => {
  const e = await one(env.DB, 'SELECT * FROM events WHERE id = ?', params.id); need(e, 404, 'Event not found');
  const uid = user.role === 'admin' && body.user_id ? intOrNull(body.user_id) : user.id;
  need(e.status !== 'finished', 400, 'That event has finished');
  let deck = intOrNull(body.deck_id);
  if (deck && !(await one(env.DB, 'SELECT id FROM decks WHERE id = ? AND user_id = ?', deck, uid))) deck = null;
  await run(env.DB, `INSERT INTO event_entrants (event_id, user_id, deck_id, dropped) VALUES (?,?,?,0)
    ON CONFLICT(event_id, user_id) DO UPDATE SET deck_id = excluded.deck_id, dropped = 0`, e.id, uid, deck);
  return json({ ok: true });
});

route('DELETE', '/api/events/:id/entrants/:uid', async ({ env, user, params }) => {
  const uid = +params.uid;
  need(user.role === 'admin' || uid === user.id, 403, 'Not allowed');
  const inRound = await one(env.DB, `SELECT 1 FROM pod_players pp JOIN pods p ON p.id = pp.pod_id JOIN rounds r ON r.id = p.round_id WHERE r.event_id = ? AND pp.user_id = ?`, params.id, uid);
  if (inRound) await run(env.DB, 'UPDATE event_entrants SET dropped = 1 WHERE event_id = ? AND user_id = ?', params.id, uid);
  else await run(env.DB, 'DELETE FROM event_entrants WHERE event_id = ? AND user_id = ?', params.id, uid);
  return json({ ok: true });
});

route('POST', '/api/events/:id/rounds', async ({ env, params, body }) => {
  const db = env.DB;
  const detail = await eventDetail(db, params.id);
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
  const sizes = podSizes(players.length);
  let pods;
  if (seeding === 'balanced') {
    const stats = new Map((await playerStats(db)).map(s => [s.id, s]));
    const sorted = [...players].sort((a, b) => ((stats.get(b)?.winrate ?? 0.25) - (stats.get(a)?.winrate ?? 0.25)) || ((stats.get(b)?.wins || 0) - (stats.get(a)?.wins || 0)));
    pods = snake(sorted, sizes);
  } else if (seeding === 'swiss') {
    const st = new Map(detail.standings.map(s => [s.user_id, s.wins]));
    const sorted = shuffle(players).sort((a, b) => (st.get(b) || 0) - (st.get(a) || 0));
    pods = chunk(sorted, sizes);
  } else {
    // random, but avoid repeat opponents from earlier rounds of this event where possible
    const met = new Map();
    for (const r of detail.rounds) for (const p of r.pods) {
      const ids = p.players.map(x => x.user_id);
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) met.set(ids[i] + ':' + ids[j], (met.get(ids[i] + ':' + ids[j]) || 0) + 1);
    }
    let best = null, bestScore = Infinity;
    for (let t = 0; t < 200 && bestScore > 0; t++) {
      const cand = chunk(shuffle(players), sizes);
      const s = repeatScore(cand, met);
      if (s < bestScore) { best = cand; bestScore = s; }
    }
    pods = best;
  }
  const roundNo = (last?.round_no || 0) + 1;
  const r = await run(db, 'INSERT INTO rounds (event_id, round_no, seeding) VALUES (?,?,?)', detail.event.id, roundNo, seeding);
  for (let i = 0; i < pods.length; i++) {
    const p = await run(db, 'INSERT INTO pods (round_id, pod_no) VALUES (?,?)', r.meta.last_row_id, i + 1);
    const seats = shuffle(pods[i]);
    for (let s = 0; s < seats.length; s++) await run(db, 'INSERT INTO pod_players (pod_id, user_id, seat) VALUES (?,?,?)', p.meta.last_row_id, seats[s], s + 1);
  }
  if (detail.event.status === 'open') await run(db, `UPDATE events SET status = 'running' WHERE id = ?`, detail.event.id);
  return json({ round_no: roundNo });
}, { admin: true });

route('DELETE', '/api/rounds/:id', async ({ env, params }) => {
  const db = env.DB;
  const r = await one(db, 'SELECT * FROM rounds WHERE id = ?', params.id); need(r, 404, 'Round not found');
  const later = await one(db, 'SELECT 1 FROM rounds WHERE event_id = ? AND round_no > ?', r.event_id, r.round_no);
  need(!later, 400, 'Only the latest round can be removed');
  await run(db, 'UPDATE games SET pod_id = NULL WHERE pod_id IN (SELECT id FROM pods WHERE round_id = ?)', r.id);
  await run(db, 'DELETE FROM rounds WHERE id = ?', r.id);
  return json({ ok: true });
}, { admin: true });

async function podWithAccess(env, user, podId) {
  const p = await one(env.DB, 'SELECT * FROM pods WHERE id = ?', podId); need(p, 404, 'Pod not found');
  const members = (await all(env.DB, 'SELECT user_id FROM pod_players WHERE pod_id = ?', p.id)).map(r => r.user_id);
  need(user.role === 'admin' || members.includes(user.id), 403, "You're not in this pod");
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
  need(!pod.game_id, 400, 'This pod already has a result — an organiser can change it from the game page');
  const r = await one(env.DB, 'SELECT r.event_id FROM rounds r WHERE r.id = ?', pod.round_id);
  const entrants = new Map((await all(env.DB, 'SELECT user_id, deck_id FROM event_entrants WHERE event_id = ?', r.event_id)).map(e => [e.user_id, e.deck_id]));
  const decks = body.decks || {};
  const players = members.map(uid => ({ user_id: uid, deck_id: decks[uid] ?? entrants.get(uid) ?? null }));
  const gameId = await createGame(env, user, { ...body, players, table_link: body.table_link || pod.table_link }, pod.id);
  await refreshGameStatus(env.DB, gameId);
  await run(env.DB, 'UPDATE pods SET game_id = ? WHERE id = ?', gameId, pod.id);
  return json({ game_id: gameId });
});

// ---- bans
route('GET', '/api/bans', async ({ env }) => {
  const history = await all(env.DB, `SELECT b.*, c.display_name AS chosen_by_name, f.display_name AS for_user_name FROM bans b
    LEFT JOIN users c ON c.id = b.chosen_by LEFT JOIN users f ON f.id = b.for_user ORDER BY b.created_at DESC, b.id DESC`);
  const banned = [...(await bannedSet(env.DB)).values()].sort();
  return json({ banned, history });
});

route('POST', '/api/bans', async ({ env, body }) => {
  const card = str(body.card_name, 150); need(card, 400, 'Which card?');
  const action = ['ban', 'unban', 'pick'].includes(body.action) ? body.action : 'ban';
  if (action === 'pick') need(intOrNull(body.for_user), 400, 'Pick whose pool gets the card');
  const r = await run(env.DB, 'INSERT INTO bans (card_name, action, category, reason, chosen_by, for_user, month) VALUES (?,?,?,?,?,?,?)',
    card, action, str(body.category, 30) || 'progressive', str(body.reason, 500), intOrNull(body.chosen_by), intOrNull(body.for_user),
    str(body.month, 10) || new Date().toISOString().slice(0, 7));
  return json({ id: r.meta.last_row_id });
}, { admin: true });

route('DELETE', '/api/bans/:id', async ({ env, params }) => {
  await run(env.DB, 'DELETE FROM bans WHERE id = ?', params.id);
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
  'SELECT id, username, display_name, role, active, created_at FROM users ORDER BY display_name COLLATE NOCASE')), { admin: true });

route('PUT', '/api/admin/users/:id', async ({ env, user, params, body }) => {
  const u = await one(env.DB, 'SELECT * FROM users WHERE id = ?', params.id); need(u, 404, 'User not found');
  const role = ['player', 'admin'].includes(body.role) ? body.role : u.role;
  const active = body.active === undefined ? u.active : (body.active ? 1 : 0);
  need(!(u.id === user.id && (role !== 'admin' || !active)), 400, "You can't demote or deactivate yourself");
  await run(env.DB, 'UPDATE users SET role = ?, active = ? WHERE id = ?', role, active, u.id);
  if (body.new_password) {
    need(String(body.new_password).length >= 8, 400, 'Password must be at least 8 characters');
    const n = await hashPassword(String(body.new_password));
    await run(env.DB, 'UPDATE users SET pass_hash = ?, pass_salt = ? WHERE id = ?', n.hash, n.salt, u.id);
    await run(env.DB, 'DELETE FROM sessions WHERE user_id = ?', u.id);
  }
  if (!active) await run(env.DB, 'DELETE FROM sessions WHERE user_id = ?', u.id);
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
