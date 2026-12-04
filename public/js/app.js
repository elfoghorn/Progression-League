// Progression League — browser app (no build step)
import { parseList, deckCards, normName, countCards, BASICS, suggestNames } from './cardlist.js';

// ================================================================ utilities
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (v) => v instanceof Raw ? v.s : Array.isArray(v) ? v.map(fmt).join('') : (v === null || v === undefined || v === false) ? '' : esc(v);
const html = (strings, ...vals) => raw(strings.reduce((a, s, i) => a + s + (i < vals.length ? fmt(vals[i]) : ''), ''));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const main = $('#main');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const pct = (x) => x == null ? '–' : Math.round(x * 100) + '%';
const plural = (n, w, p = w + 's') => `${n} ${n === 1 ? w : p}`;
const dateFmt = (d) => d ? new Date(d.length <= 10 ? d + 'T12:00:00' : d.replace(' ', 'T') + 'Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
const monthFmt = (m) => m ? new Date(m + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : '';
const PLAYGROUP_NEW = 'https://playgroup.gg/live_sessions/new';

async function api(method, path, body) {
  const res = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    headers: body !== undefined || method !== 'GET' ? { 'content-type': 'application/json' } : {},
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}

let toastTimer;
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.className = ''), 3200);
}
function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') { if (el.dataset.multi) { (o[el.name] ||= []); if (el.checked) o[el.name].push(el.value); } else o[el.name] = el.checked; }
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else o[el.name] = el.value;
  }
  return o;
}
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]'); const err = form.querySelector('.form-error');
    if (err) err.textContent = '';
    if (btn) btn.disabled = true;
    try { await fn(formData(form), form); }
    catch (x) { if (err) err.textContent = x.message; else toast(x.message, true); }
    finally { if (btn) btn.disabled = false; }
  });
}
function readFileInto(input, textarea, after) {
  input.addEventListener('change', async () => {
    const f = input.files[0]; if (!f) return;
    textarea.value = await f.text();
    textarea.dispatchEvent(new Event('input'));
    after?.(f);
  });
}
async function copyText(text, msg = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { toast('Copy failed — select the text and copy it yourself', true); }
}
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ================================================================ Scryfall
const cardCache = new Map();
let queue = [], flushing = null;
function getCard(name, set) {
  const key = normName(name) + (set ? '|' + set.toUpperCase() : '');
  if (cardCache.has(key)) return cardCache.get(key);
  let resolve; const p = new Promise((r) => (resolve = r));
  cardCache.set(key, p);
  queue.push({ name, set: set?.toUpperCase(), key, resolve });
  if (!flushing) flushing = sleep(40).then(flushQueue);
  return p;
}
async function scryfallCollection(identifiers) {
  return api('POST', '/cards', { identifiers }); // proxied + cached by the Worker
}
async function flushQueue() {
  while (queue.length) {
    const batch = queue.splice(0, 75);
    const retry = [];
    try {
      const data = await scryfallCollection(batch.map((q) => q.set ? { name: q.name.split(' // ')[0], set: q.set } : { name: q.name.split(' // ')[0] }));
      const found = data.data || [];
      for (const q of batch) {
        const n = normName(q.name);
        const c = found.find((c) => normName(c.name) === n && (!q.set || c.set.toUpperCase() === q.set))
          || found.find((c) => (c.card_faces || []).some((f) => normName(f.name) === n));
        if (c) q.resolve(c);
        else if (q.set) retry.push(q); // not in that set — fall back to any printing
        else q.resolve(null);
      }
    } catch { batch.forEach((q) => q.resolve(null)); }
    for (const q of retry) getCard(q.name).then(q.resolve);
    if (queue.length) await sleep(110); // stay within Scryfall's rate limit
  }
  flushing = null;
}
// Card-frame colour from a commander's colour identity (mono colour, gold for multicolour, grey for colourless)
const FRAME = { W: '#efe3b4', U: '#a9c4ec', B: '#b8b3bc', R: '#e3a77e', G: '#a7d1b8' };
const frameOf = (c) => { const ci = c?.color_identity || []; return !c ? '#cfd3da' : ci.length === 0 ? '#cfd3da' : ci.length === 1 ? FRAME[ci[0]] : '#e4c46a'; };
const imgOf = (c, size = 'normal') => c ? (c.image_uris?.[size] || c.card_faces?.[0]?.image_uris?.[size] || '') : '';
const typeOf = (c) => (c?.type_line || c?.card_faces?.[0]?.type_line || '').split(' // ')[0];
function initialAvatar(name) {
  const ch = esc((name || '?').trim()[0]?.toUpperCase() || '?');
  return 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#15171c"/><text x="20" y="27" font-family="Archivo, Arial, sans-serif" font-weight="800" font-size="18" fill="#ffffff" text-anchor="middle">${ch}</text></svg>`);
}
const avatar = (u, cls = '') => html`<img class="avatar ${cls}" alt="" src="${initialAvatar(u.display_name)}" ${u.avatar_card ? raw(`data-art="${esc(u.avatar_card)}"`) : ''}>`;
const who = (u, cls = 'sm') => html`<a class="who" href="#/player/${u.user_id ?? u.id}">${avatar(u, cls)}<span>${u.display_name}</span></a>`;
const cardLink = (name, cls = '') => html`<span class="cardname ${cls}" data-card="${name}" tabindex="0">${name}</span>`;

function hydrate(root = main) {
  for (const el of $$('[data-art]', root)) {
    const name = el.dataset.art; el.removeAttribute('data-art');
    getCard(name).then((c) => {
      const src = imgOf(c, 'art_crop'); if (!src) return;
      if (el.tagName === 'IMG') el.src = src; else el.style.backgroundImage = `url("${src}")`;
    });
  }
  for (const el of $$('[data-frame]', root)) {
    const name = el.dataset.frame; el.removeAttribute('data-frame');
    if (name) getCard(name).then((c) => { el.style.background = frameOf(c); });
  }
  for (const el of $$('.cardimg[data-name]', root)) {
    const { name, set } = el.dataset; el.removeAttribute('data-name');
    getCard(name, set).then((c) => {
      const src = imgOf(c); if (!src) return;
      const img = new Image(); img.loading = 'lazy'; img.alt = name; img.src = src;
      img.onload = () => el.querySelector('.fallback')?.remove();
      el.prepend(img);
      if (c?.scryfall_uri) { el.title = name; }
    });
  }
}
// Hover preview for card names
const peek = $('#card-peek');
document.addEventListener('mouseover', async (e) => {
  const t = e.target.closest?.('[data-card]'); if (!t) return;
  const c = await getCard(t.dataset.card, t.dataset.set);
  if (!t.matches(':hover')) return;
  const src = imgOf(c); if (!src) return;
  peek.src = src; peek.style.display = 'block';
});
document.addEventListener('mousemove', (e) => {
  if (peek.style.display !== 'block') return;
  const x = e.clientX + 20 + 250 > innerWidth ? e.clientX - 270 : e.clientX + 20;
  const y = Math.min(e.clientY - 40, innerHeight - 360);
  peek.style.left = x + 'px'; peek.style.top = Math.max(8, y) + 'px';
});
document.addEventListener('mouseout', (e) => { if (e.target.closest?.('[data-card]')) peek.style.display = 'none'; });

// ================================================================ shared bits
const statusPill = (s, label) => html`<span class="pill ${s}">${label || s[0].toUpperCase() + s.slice(1)}</span>`;
const wl = (s) => html`<span class="wl"><span class="w">${s.wins}</span>–<span class="l">${s.losses ?? (s.games - s.wins)}</span></span>`;
const bar = (x) => html`<div class="bar" title="${pct(x)}"><span style="width:${Math.round((x || 0) * 100)}%"></span></div>`;
const empty = (msg, action = '') => html`<div class="empty"><p>${msg}</p>${action}</div>`;
const loading = () => { main.innerHTML = '<p class="loading">Loading…</p>'; };
const isMe = (id) => state.user && state.user.id === +id;
const isAdmin = () => state.user?.role === 'admin';
const needLogin = () => { location.hash = '#/login?next=' + encodeURIComponent(location.hash.slice(1)); };

function gameRow(g) {
  return html`<div class="game">
    <div class="date">${dateFmt(g.played_on)}${g.duration_min ? html`<br>${g.duration_min} min` : ''}</div>
    <div>
      <div class="players">${g.players.map((p) => html`<span class="${p.user_id === g.winner_id ? 'won' : ''}">
        <a href="#/player/${p.user_id}" style="color:inherit;text-decoration:none">${p.display_name}</a>${p.user_id === g.winner_id ? ' (won)' : ''}
        ${p.deck_id ? html` <a class="deckname" href="#/deck/${p.deck_id}">${p.deck_name}</a>` : ''}</span>`)}</div>
      ${g.event_name ? html`<small><a href="#/event/${g.event_id}">${g.event_name}</a>, round ${g.round_no}</small>` : ''}
      ${g.winner_id ? '' : html`<small>Draw / no winner</small>`}
    </div>
    <div class="row"><a href="#/game/${g.id}" class="btn small">Details</a>${g.status !== 'confirmed' ? statusPill(g.status) : ''}</div>
  </div>`;
}

// Deck legality flag: cards outside the owner's verified pool, banned cards, wrong size, duplicates
function flagText(f) {
  if (!f || f.legal) return '';
  return [f.missing && `${f.missing} not in pool`, f.banned && `${f.banned} banned`, !f.size_ok && `${f.total} cards`, f.singleton && `${f.singleton} duplicated`].filter(Boolean).join(', ');
}
const flagTitle = (f) => f ? [...(f.banned_names || []).map((n) => 'Banned: ' + n), ...(f.missing_names || []).map((n) => 'Not in pool: ' + n)].join('\n') : '';
const flagChip = (f, small = false) => flagText(f) ? html`<span class="flag-chip ${small ? 'small' : ''}" title="${flagTitle(f)}">${flagText(f)}</span>` : '';

// A sleeved card: the Binder's building block. x = { display_name, commander, partner, deck_id, deck_name, games, wins }
function sleeve(x, { seat = null, me = false, title = null, href = null, text = null, cls = '' } = {}) {
  const cmd = x.commander || '';
  const fr = cmd ? raw(`data-frame="${esc(cmd)}"`) : '';
  const inner = html`<div class="mtg-bar" ${fr}><span>${title ?? x.display_name}</span>${seat ? html`<span>${seat}</span>` : ''}</div>
    <div class="mtg-art" ${cmd ? raw(`data-art="${esc(cmd)}"`) : ''}>${cmd ? '' : 'No deck chosen'}</div>
    <div class="mtg-bar type" ${fr}><span>${cmd || 'No commander yet'}${x.partner ? ' + ' + x.partner : ''}</span></div>
    <div class="mtg-text">${text ?? html`${x.deck_id ? html`<a href="#/deck/${x.deck_id}">${x.deck_name}</a>` : 'No deck yet'}<br><b>${x.games ? `${x.wins}–${x.games - x.wins}` : 'No games yet'}</b>`}</div>
    ${flagText(x.flags) ? html`<div class="mtg-flag" title="${flagTitle(x.flags)}">Not legal: ${flagText(x.flags)}</div>` : ''}`;
  return href
    ? html`<div class="sleeve ${me ? 'me' : ''} ${flagText(x.flags) ? 'flagged' : ''} ${cls}"><a class="mtg-card" href="${href}">${inner}</a></div>`
    : html`<div class="sleeve ${me ? 'me' : ''} ${flagText(x.flags) ? 'flagged' : ''} ${cls}"><div class="mtg-card">${inner}</div></div>`;
}

function deckTile(d) {
  return sleeve(d, {
    title: d.name, href: `#/deck/${d.id}`, cls: d.status,
    text: html`${d.display_name}${d.version_no > 1 ? `, v${d.version_no}` : ''}<br><b>${d.games ? `${d.wins}–${d.games - d.wins}` : 'No games yet'}</b>${d.status === 'retired' ? ' · retired' : ''}`,
  });
}

// ================================================================ state & nav
const state = { user: null, league: { name: 'Progression League' }, dash: null };
async function loadMe() {
  const r = await api('GET', '/me');
  state.user = r.user; state.league = r.league; state.playgroup = r.playgroup;
  $('#league-name').textContent = r.league.name; document.title = r.league.name;
}
function renderNav(path) {
  const links = [['/', 'Overview'], ['/pods', 'Pods'], ['/players', 'Players'], ['/decks', 'Decks'], ['/games', 'Games'], ['/events', 'Events'], ['/bans', 'Bans'], ['/sets', 'Sets']];
  if (state.user) links.splice(4, 0, ['/pool', 'My pool']);
  if (isAdmin()) links.push(['/admin', 'Console']);
  const active = (p) => (p === '/' ? path === '/' : path.startsWith(p)) ? 'active' : '';
  const tab = { '/': '#d3d8e0', '/pods': '#8fc6a5', '/players': '#c7b5e8', '/decks': '#f2c94c', '/pool': '#9fd3dd', '/games': '#f5b97a', '/events': '#a9b8f0', '/bans': '#f08f7a', '/sets': '#d6c7a1', '/admin': '#b8bec9' };
  $('#nav').innerHTML = String(html`${links.map(([p, l]) => html`<a href="#${p}" class="tab ${active(p)}" style="background:${tab[p]}" ${active(p) ? raw('aria-current="page"') : ''}>${l}</a>`)}
    <span class="spacer"></span>
    ${state.user ? html`<span class="me"><a href="#/player/${state.user.id}" class="${active('/player/' + state.user.id)}">${state.user.display_name}</a><a href="#/logout">Log out</a></span>`
      : html`<a href="#/login" class="${active('/login')}">Log in</a>`}`);
  hydrate($('#nav'));
}
$('.nav-toggle').addEventListener('click', (e) => {
  const open = $('#nav').classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', open);
});

// ================================================================ pages
const pages = {};

// ---------- overview
pages.dashboard = async () => {
  const [d, cyc, se] = await Promise.all([api('GET', '/dashboard'), api('GET', '/cycles').catch(() => null), api('GET', '/seasons').catch(() => null)]); state.dash = d;
  const open = d.sets.filter((s) => s.released);
  const year = open.length ? Math.max(...open.map((s) => +s.release_date.slice(0, 4))) : 1993;
  const blocks = [...new Set(d.sets.map((s) => s.league_block))];
  const next = d.sets.find((s) => !s.released);
  const nextBlock = next ? d.sets.filter((s) => s.league_block === next.league_block) : [];
  const m = d.mine;
  const cur = cyc?.current, detail = cur?.detail;
  const myPod = detail?.rounds.flatMap((r) => r.pods).find((p) => p.players.some((x) => isMe(x.user_id)));
  const myDecks = state.user ? await api('GET', `/decks?user_id=${state.user.id}&status=current`).catch(() => []) : [];
  if (m && myPod) m.pods = m.pods.filter((p) => p.pod_id !== myPod.id);
  const timeline = html`<div class="timeline" aria-label="Set release timeline">
        ${blocks.map((b) => { const ss = d.sets.filter((s) => s.league_block === b); return html`<div class="tl-block">
          <div class="tl-label"><b>${b}</b> ${monthFmt(ss[0].league_release)}</div>
          <div class="tl-sets">${ss.map((s) => html`<a href="#/sets" class="tl-set ${s.released ? 'open' : 'future'}" title="${s.name} — ${s.boosters} boosters">
            <span class="code">${s.code}</span><span>${s.name.replace(/\s*\(.*\)/, '')}</span></a>`)}</div></div>`; })}
      </div>`;
  const nextLine = next ? html`${next.league_block} ${next.league_release ? `arrives ${monthFmt(next.league_release)}` : 'is next'} with ${nextBlock.map((s) => s.name).join(', ')}.` : '';
  const pgAsk = state.playgroup?.enabled && !state.playgroup.linked ? html`<section class="panel alert section">
      <h2 style="margin-top:0">Link your Playgroup account</h2>
      <p>League games are played on Playgroup.gg, and results log themselves once your account is linked.</p>
      <ol style="margin:0 0 .8rem 1.2rem;padding:0">
        ${state.playgroup.invite_url ? html`<li><a href="${state.playgroup.invite_url}" target="_blank" rel="noopener">Join the league's playgroup</a>.</li>` : html`<li>Ask an organiser for the league playgroup's join link.</li>`}
        <li>Put your Playgroup username on <a href="#/me">your profile</a>.</li></ol>
      ${state.playgroup.taken ? html`<p class="muted"><small>Your profile says <b>${state.playgroup.name}</b>, but another player has already linked that Playgroup account. Check it's yours, or ask an organiser.</small></p>`
        : state.playgroup.name ? html`<p class="muted"><small>Your profile says <b>${state.playgroup.name}</b>, but that isn't in the playgroup yet. Check the spelling, or join first.</small></p>` : ''}
    </section>` : '';
  main.innerHTML = String(html`
    ${pgAsk}
    ${myPod ? html`<section class="section">
      <div class="head-row"><h1>Pod ${myPod.pod_no} · your table</h1>
        <span class="muted">${rangeFmt(cur.starts_on, cur.ends_on)} · ${plural(cur.days_left, 'day')} to play</span></div>
      <p class="muted">Seat number is turn order. Each sleeve shows the deck that player is bringing.</p>
      ${myPodBlock(myPod, detail.event.id, myDecks, cur.cycle?.status === 'closed')}
    </section>` : html`<section class="hero">
      <h1>The league is in <span class="year">${year}</span></h1>
      <p>${plural(open.length, 'set')} open so far. ${nextLine}</p>
      ${timeline}
    </section>`}

    ${m && (m.pods.length || m.to_confirm.length) ? html`<section class="panel alert section">
      <h2>Waiting on you</h2>
      ${m.pods.map((p) => html`<p>You're in pod ${p.pod_no} of <a href="#/event/${p.event_id}">${p.event_name}</a>, round ${p.round_no}.
        ${p.table_link ? html`<a class="btn small primary" href="${p.table_link}" target="_blank" rel="noopener">Join table</a>` : html`<a class="btn small" href="#/event/${p.event_id}">Set up the table</a>`}</p>`)}
      ${m.to_confirm.length ? html`<p>${plural(m.to_confirm.length, 'game result')} need${m.to_confirm.length === 1 ? 's' : ''} your confirmation:
        ${m.to_confirm.map((id) => html`<a class="btn small" href="#/game/${id}">Game ${id}</a> `)}</p>` : ''}
    </section>` : ''}

    ${se ? seasonBoard(se, d) : leaderboard(d)}

    <div class="grid two">
      <div>
        <section class="section">
          <div class="head-row"><h2>Recent games</h2><a href="#/games/new" class="btn small">Log a game</a></div>
          ${d.recent.length ? html`<div class="panel">${d.recent.map(gameRow)}</div>` : empty('No games logged yet.')}
        </section>
      </div>
      <div>
        ${myPod ? html`<section class="collection section"><b>Collection so far: 1993–${year}</b><p>${plural(open.length, 'set')} open. ${nextLine}</p></section>` : ''}
        ${cyc && !myPod ? html`<section class="panel section">
          <h2>${cyc.upcoming ? 'First pods' : `This ${cycleWord(cyc.settings)}'s pods`}</h2>
          <p>${rangeFmt(cyc.current.starts_on, cyc.current.ends_on)}. ${cyc.current.detail
            ? `${cyc.current.detail.rounds.flatMap((r) => r.pods).filter((p) => p.game_id).length} of ${cyc.current.detail.rounds.flatMap((r) => r.pods).length} pods played.`
            : `${plural(cyc.current.in_count, 'player')} in, pods not made yet.`}</p>
          <a class="btn small" href="#/pods">See the pods</a>
        </section>` : ''}
        <section class="panel section">
          <h2>Ban duty</h2>
          ${d.lowest ? html`<p>${who(d.lowest)} has the lowest win rate (${pct(d.lowest.winrate)}) and picks this month's two bans.</p>` : html`<p class="muted">The lowest-win-rate player picks two bans each month. Not enough games yet to say who.</p>`}
          ${d.highest ? html`<p>${who(d.highest)} leads on ${pct(d.highest.winrate)} and chooses the next quarterly unban.</p>` : ''}
          <a href="#/bans">${d.banned_count} cards banned</a>
        </section>
        <section class="section">
          <div class="head-row"><h2>Events</h2><a href="#/events">All</a></div>
          ${d.events.length ? html`<div class="panel">${d.events.map((e) => html`<p><a href="#/event/${e.id}"><b>${e.name}</b></a> ${statusPill(e.status)}<br><small>${plural(e.entrants, 'player')}${e.starts_at ? ', ' + dateFmt(e.starts_at) : ''}</small></p>`)}</div>`
            : empty('No events running.', isAdmin() ? html`<a class="btn small" href="#/events">Create one</a>` : '')}
        </section>
        ${d.recent_bans.length ? html`<section class="section"><h2>Latest ban changes</h2><div class="panel">
          ${d.recent_bans.map((b) => html`<p>${b.action === 'ban' ? 'Banned' : b.action === 'unban' ? 'Unbanned' : 'Picked'} ${cardLink(b.card_name)}<br><small>${monthFmt(b.month)}${b.chosen_by_name ? ', chosen by ' + b.chosen_by_name : ''}</small></p>`)}
        </div></section>` : ''}
      </div>
    </div>`);
  hydrate(); wirePods(main);
  for (const b of $$('[data-board]')) b.onclick = () => {
    for (const x of $$('[data-board]')) x.setAttribute('aria-selected', x === b);
    for (const p of $$('[data-boardpanel]')) p.hidden = p.dataset.boardpanel !== b.dataset.board;
  };
};

// The front-page season standings: points reset each season; ELO carries over and is shown alongside
function seasonBoard(se, d) {
  const rows = se.standings.filter((r) => r.games + r.byes > 0), low = d.lowest?.id, high = d.highest?.id;
  const cur = se.current, last = se.seasons.find((x) => x.ends_on && x.champion_name);
  const tag = (s) => s.id === high ? html`<span class="pill current">Picks the unban</span>` : s.id === low ? html`<span class="pill rejected">Ban duty</span>` : '';
  const P = se.points;
  return html`<section class="section" id="standings">
    <div class="head-row"><div><h2 style="margin:0">${cur ? cur.name : 'Leaderboard'}</h2>
      <small class="muted">${cur ? `Since ${dateFmt(cur.starts_on)}. ` : ''}Win ${P.win} pts, draw ${P.draw}, bye ${P.bye}. Ties go to opponents' win rate.</small></div>
      <div class="tabs" role="tablist" style="margin:0;border:none"><button role="tab" aria-selected="true" data-board="season">This season</button><button role="tab" aria-selected="false" data-board="elo">All-time rating</button></div></div>
    ${last ? html`<p class="muted" style="margin-top:-.4rem"><small>${last.name} champion: <b>${last.champion_name}</b></small></p>` : ''}
    <div data-boardpanel="season">
    ${!cur ? empty(isAdmin() ? html`Season 1 hasn't started. Start it from the <a href="#/admin?tab=seasons">console</a> when you're ready.` : 'Season 1 hasn\'t started yet. Points count from the first day of the season.')
    : rows.length ? html`
      <div class="podium">${rows.slice(0, 3).map((s, i) => sleeve(s, {
        seat: ['1st', '2nd', '3rd'][i], href: `#/player/${s.id}`, me: isMe(s.id),
        text: html`<b>${s.points} pts</b> · ${s.wins}–${s.losses}${s.draws ? '–' + s.draws : ''}<br>Rating ${s.elo}`,
      }))}</div>
      <div class="panel table-wrap" style="margin-top:1rem"><table>
        <thead><tr><th>#</th><th>Player</th><th>Commander</th><th class="num">Pts</th><th class="num">W–L–D</th><th class="num">Byes</th><th class="num" title="Opponents' win rate">Opp.</th><th class="num" title="ELO rating, carries across seasons">Rating</th><th></th></tr></thead>
        <tbody>${rows.map((s) => html`<tr ${isMe(s.id) ? raw('style="background:#e9eefb"') : ''}>
          <td><b>${s.rank}</b></td><td>${who(s)}</td><td><small>${s.commander || '—'}</small></td><td class="num"><b>${s.points}</b></td>
          <td class="num">${s.wins}–${s.losses}–${s.draws}</td><td class="num">${s.byes}</td><td class="num">${pct(s.omw)}</td><td class="num">${s.elo}</td><td>${tag(s)}</td></tr>`)}</tbody>
      </table></div>` : empty('No confirmed results this season yet. The table fills in as games are confirmed.')}
    </div>
    <div data-boardpanel="elo" hidden>
      <p class="muted"><small>Everyone starts at 1500. Beating stronger players moves you further. It carries across seasons and is used to level up pods.</small></p>
      <div class="panel table-wrap"><table><thead><tr><th>#</th><th>Player</th><th class="num">Rating</th></tr></thead>
        <tbody>${se.ratings.map((r, i) => html`<tr><td>${i + 1}</td><td>${who(r)}</td><td class="num"><b>${r.elo}</b>${r.rated ? '' : html` <small class="muted">no games yet</small>`}</td></tr>`)}</tbody></table></div>
    </div>
  </section>`;
}

// The front-page leaderboard: top three as sleeved cards (their current commander), then the full table
function leaderboard(d) {
  const rows = d.leaderboard, low = d.lowest?.id, high = d.highest?.id;
  const tag = (s) => s.id === high ? html`<span class="pill current">Picks the unban</span>` : s.id === low ? html`<span class="pill rejected">Ban duty</span>` : '';
  return html`<section class="section">
    <div class="head-row"><h2>Leaderboard</h2><span class="muted">Win rate from confirmed games. ${d.min_games}+ games to be ranked.</span></div>
    ${rows.length ? html`
      <div class="podium">${rows.slice(0, 3).map((s, i) => sleeve(s, {
        seat: ['1st', '2nd', '3rd'][i], href: `#/player/${s.id}`, me: isMe(s.id),
        text: html`<b>${pct(s.winrate)}</b> win rate<br>${s.wins}–${s.losses} from ${plural(s.games, 'game')}`,
      }))}</div>
      <div class="panel table-wrap" style="margin-top:1rem"><table>
        <thead><tr><th>#</th><th>Player</th><th>Commander</th><th class="num">Games</th><th class="num">W–L</th><th class="num">Win rate</th><th style="width:18%"></th><th></th></tr></thead>
        <tbody>${rows.map((s, i) => html`<tr ${isMe(s.id) ? raw('style="background:#e9eefb"') : ''}>
          <td><b>${i + 1}</b></td><td>${who(s)}</td><td><small>${s.commander || '—'}</small></td><td class="num">${s.games}</td>
          <td class="num">${wl(s)}</td><td class="num"><b>${pct(s.winrate)}</b></td><td>${bar(s.winrate)}</td><td>${tag(s)}</td></tr>`)}</tbody>
      </table></div>`
      : empty(`Nobody has ${d.min_games} confirmed games yet. The leaderboard fills in as results are confirmed.`)}
    ${d.unranked_players.length ? html`<p class="muted" style="margin-top:.6rem"><small>Not ranked yet: ${d.unranked_players.map((p) => `${p.display_name} (${plural(p.games, 'game')})`).join(', ')}</small></p>` : ''}
  </section>`;
}

// ---------- players
pages.players = async () => {
  const users = await api('GET', '/users');
  const sorted = [...users].sort((a, b) => (b.winrate ?? -1) - (a.winrate ?? -1) || b.games - a.games);
  main.innerHTML = String(html`<div class="head-row"><h1>Players</h1></div>
    <div class="panel table-wrap"><table><thead><tr><th>Player</th><th class="num">Games</th><th class="num">W–L</th><th class="num">Win rate</th><th></th></tr></thead>
    <tbody>${sorted.map((u) => html`<tr><td>${who(u, '')} ${u.role === 'admin' ? statusPill('admin', 'Organiser') : ''}</td><td class="num">${u.games}</td><td class="num">${wl(u)}</td><td class="num">${pct(u.winrate)}</td><td style="width:20%">${bar(u.winrate)}</td></tr>`)}</tbody></table></div>`);
  hydrate();
};

pages.player = async ({ id }) => {
  const d = await api('GET', '/users/' + id);
  const u = d.user, mine = isMe(u.id);
  const current = d.decks.filter((x) => x.status === 'current'), retired = d.decks.filter((x) => x.status === 'retired');
  const bySet = new Map(); for (const p of d.pool) { if (!bySet.has(p.set_code)) bySet.set(p.set_code, []); bySet.get(p.set_code).push(p); }
  main.innerHTML = String(html`
    <div class="row" style="gap:1.4rem;margin-bottom:1.5rem;align-items:flex-start">
      ${avatar(u, 'lg')}
      <div style="flex:1;min-width:240px">
        <h1 style="margin:0">${u.display_name} ${u.role === 'admin' ? statusPill('admin', 'Organiser') : ''}</h1>
        <small>@${u.username}${u.playgroup_name ? html`, Playgroup: <b>${u.playgroup_name}</b>` : ''}${u.discord_name ? html`, Discord: <b>${u.discord_name}</b>` : ''}</small>
        ${u.bio ? html`<p style="margin-top:.6rem">${u.bio}</p>` : ''}
        <div class="stats-line">
          <div><b>${d.stats.games}</b><span>games</span></div>
          <div><b>${wl(d.stats)}</b><span>wins–losses</span></div>
          <div><b>${pct(d.stats.winrate)}</b><span>win rate</span></div>
          <div><b>${current.length}</b><span>current decks</span></div>
        </div>
        <div class="row" style="margin-top:1rem">
          ${u.cube_url ? html`<a class="btn small" href="${u.cube_url}" target="_blank" rel="noopener">Cube Cobra pool</a>` : ''}
          ${mine ? html`<a class="btn small" href="#/me">Edit profile</a><a class="btn small primary" href="#/decks/new">Add a deck</a>` : ''}
        </div>
      </div>
    </div>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="decks">Decks (${d.decks.length})</button>
      <button role="tab" aria-selected="false" data-tab="pool">Card pool (${plural(d.pool.length, 'set')})</button>
      <button role="tab" aria-selected="false" data-tab="games">Games (${d.games.length})</button>
    </div>
    <section data-panel="decks">
      ${current.length ? html`<div class="deck-grid">${current.map(deckTile)}</div>` : empty(mine ? "You haven't uploaded a deck yet." : 'No current decks.', mine ? html`<a class="btn primary" href="#/decks/new">Add a deck</a>` : '')}
      ${retired.length ? html`<h2 style="margin-top:2rem">Previous decks</h2><div class="deck-grid">${retired.map(deckTile)}</div>` : ''}
    </section>
    <section data-panel="pool" hidden>
      ${d.pool.length ? html`<div class="panel table-wrap"><table><thead><tr><th>Set</th><th class="num">Cards</th><th>Status</th><th>Submitted</th><th></th></tr></thead><tbody>
        ${[...bySet].map(([code, subs]) => subs.map((p) => html`<tr><td><b>${p.set_name}</b> <small>${code}</small></td><td class="num">${p.card_count}</td>
          <td>${statusPill(p.status)}${p.admin_note ? html`<br><small>${p.admin_note}</small>` : ''}</td><td>${dateFmt(p.created_at)}</td><td><a class="btn small" href="#/pool/${p.id}">Open</a></td></tr>`))}
      </tbody></table></div>
      <div class="row" style="margin-top:1rem"><button id="show-pool">Show every card in the pool</button></div>
      <div id="whole-pool"></div>` : empty('No card pool submitted yet.', mine ? html`<a class="btn primary" href="#/pool">Submit a set</a>` : '')}
      ${d.picks.length ? html`<h3 style="margin-top:1.5rem">Lowest-win-rate picks</h3><ul>${d.picks.map((p) => html`<li>${cardLink(p.card_name)} <small>${monthFmt(p.month)}</small></li>`)}</ul>` : ''}
    </section>
    <section data-panel="games" hidden>${d.games.length ? html`<div class="panel">${d.games.map(gameRow)}</div>` : empty('No games yet.')}</section>`);
  for (const b of $$('[data-tab]')) b.onclick = () => {
    for (const x of $$('[data-tab]')) x.setAttribute('aria-selected', x === b);
    for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== b.dataset.tab;
  };
  $('#show-pool')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const p = await api('GET', `/users/${u.id}/pool`);
    $('#whole-pool').innerHTML = String(html`<div class="panel" style="margin-top:1rem"><h3>${plural(p.verified.reduce((n, c) => n + c.qty, 0), 'verified card')}</h3>
      <ul class="card-list">${p.verified.map((c) => html`<li>${c.qty > 1 ? c.qty + ' ' : ''}${cardLink(c.name)}</li>`)}</ul>
      ${p.pending.length ? html`<h3 style="margin-top:1rem">Waiting for verification</h3><ul class="card-list">${p.pending.map((c) => html`<li>${c.qty > 1 ? c.qty + ' ' : ''}${cardLink(c.name)}</li>`)}</ul>` : ''}</div>`);
  });
  hydrate();
};

// ---------- profile edit
pages.me = async () => {
  if (!state.user) return needLogin();
  const { user: u } = await api('GET', '/users/' + state.user.id);
  main.innerHTML = String(html`<h1>Your profile</h1><div class="grid two">
    <form class="panel" id="profile">
      <div class="fields">
        <div class="field"><label>Display name</label><input name="display_name" value="${u.display_name}" maxlength="48" required></div>
        <div class="field"><label>Profile picture card <span class="hint">— any card name, we use its art</span></label><input name="avatar_card" value="${u.avatar_card}" placeholder="e.g. Lord of the Pit"></div>
        <div class="field"><label for="pf-pg">Playgroup.gg username</label><input id="pf-pg" name="playgroup_name" value="${u.playgroup_name}" autocomplete="off">
          ${state.playgroup?.enabled ? html`<small class="muted">${state.playgroup.linked ? html`<span class="diff-add"><b>Linked.</b></span> Your Playgroup games are logged automatically.`
            : html`Links your account so your games log themselves.${state.playgroup.invite_url ? html` <a href="${state.playgroup.invite_url}" target="_blank" rel="noopener">Join the league's playgroup</a> first.` : ''}`}</small>` : ''}</div>
        <div class="field"><label>Discord name</label><input name="discord_name" value="${u.discord_name}"></div>
      </div>
      <div class="field"><label>Cube Cobra link <span class="hint">— your league card pool</span></label><input name="cube_url" type="url" value="${u.cube_url}" placeholder="https://cubecobra.com/cube/list/…"></div>
      <div class="field"><label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" name="in_rotation" ${u.in_rotation !== 0 ? 'checked' : ''}> Put me in the weekly pods</label></div>
      <div class="field"><label>About you</label><textarea name="bio" style="min-height:100px;font-family:var(--sans);font-size:1rem">${u.bio}</textarea></div>
      <p class="form-error"></p><button class="primary" type="submit">Save profile</button>
    </form>
    <div class="stack">
      <div class="panel"><h3>Preview</h3><img class="avatar lg" id="av-prev" alt="" src="${initialAvatar(u.display_name)}"></div>
      <form class="panel" id="pw"><h3>Change password</h3>
        <div class="field"><label>Current password</label><input type="password" name="current" autocomplete="current-password" required></div>
        <div class="field"><label>New password</label><input type="password" name="password" minlength="8" autocomplete="new-password" required></div>
        <p class="form-error"></p><button type="submit">Change password</button></form>
    </div></div>`);
  const prev = () => { const n = $('[name=avatar_card]').value.trim(); if (n) getCard(n).then((c) => { if (imgOf(c, 'art_crop')) $('#av-prev').src = imgOf(c, 'art_crop'); }); };
  $('[name=avatar_card]').addEventListener('change', prev); prev();
  onSubmit($('#profile'), async (f) => {
    const r = await api('PUT', '/me', f); await loadMe();
    if (r.playgroup_linked === false && f.playgroup_name) { toast(`Saved, but ${f.playgroup_name} isn't in the league's playgroup yet. Join it, then save again.`, true); return; }
    toast(r.playgroup_linked ? 'Profile saved and Playgroup account linked' : 'Profile saved'); location.hash = '#/player/' + state.user.id;
  });
  onSubmit($('#pw'), async (f, form) => { await api('PUT', '/me/password', f); form.reset(); toast('Password changed'); });
};

// ---------- decks
pages.decks = async () => {
  const decks = await api('GET', '/decks?status=current');
  main.innerHTML = String(html`<div class="head-row"><h1>Current decks</h1>${state.user ? html`<a class="btn primary" href="#/decks/new">Add a deck</a>` : ''}</div>
    ${decks.length ? html`<div class="deck-grid">${decks.map(deckTile)}</div>` : empty('No decks uploaded yet.')}
    <p style="margin-top:2rem"><small>Previous decks are on each player's page.</small></p>`);
  hydrate();
};

const GROUP_LABEL = { Commander: 'Commander', Creature: 'Creatures', Planeswalker: 'Planeswalkers', Instant: 'Instants', Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other' };
const TYPE_ORDER = ['Creature', 'Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'];
function typeGroup(c) {
  const t = typeOf(c);
  if (/Creature/.test(t)) return 'Creature';
  if (/Land/.test(t)) return 'Land';
  for (const k of ['Planeswalker', 'Instant', 'Sorcery', 'Artifact', 'Enchantment']) if (t.includes(k)) return k;
  return 'Other';
}

pages.deck = async ({ id }, q) => {
  const d = await api('GET', `/decks/${id}${q.get('v') ? '?v=' + q.get('v') : ''}`);
  const deck = d.deck, v = d.version, chk = d.check, mine = isMe(deck.user_id) || isAdmin();
  const commanders = [v.commander, v.partner].filter(Boolean);
  const merged = new Map();
  for (const c of v.cards) { const k = normName(c.name); const m = merged.get(k); if (m) m.qty += c.qty; else merged.set(k, { ...c }); }
  const cards = [...merged.values()].filter((c) => !commanders.some((n) => normName(n) === normName(c.name)));
  const missing = new Map(chk.missing.map((m) => [normName(m.name), m]));
  const banned = new Set(chk.banned.map(normName));
  const flag = (n) => banned.has(normName(n)) ? 'Banned' : missing.has(normName(n)) ? (missing.get(normName(n)).pending ? 'Pool pending' : 'Not in pool') : '';
  const plainList = () => [...commanders.map((c) => `1 ${c}`), ...cards.map((c) => `${c.qty} ${c.name}`)].join('\n');
  main.innerHTML = String(html`
    <div class="art-banner" data-art="${v.commander}"><div>
      <h1>${deck.name}</h1>
      <div class="row">${who({ user_id: deck.user_id, display_name: deck.display_name, avatar_card: '' })}
        <span class="muted">${commanders.join(' + ')}</span>${statusPill(deck.status)}
        ${chk.legal ? statusPill('legal', 'Legal') : statusPill('illegal', 'Has problems')}</div>
    </div></div>
    <div class="grid two">
      <div>
        <div class="head-row">
          <div class="row">
            <label for="ver" style="margin:0">Version</label>
            <select id="ver" style="width:auto">${d.versions.map((x) => html`<option value="${x.version_no}" ${x.version_no === v.version_no ? 'selected' : ''}>v${x.version_no} — ${dateFmt(x.created_at)}${x.version_no === d.versions[0].version_no ? ' (current)' : ''}</option>`)}</select>
          </div>
          <div class="tabs" role="tablist" style="margin:0;border:none">
            <button role="tab" aria-selected="true" data-view="img">Images</button><button role="tab" aria-selected="false" data-view="list">List</button>
          </div>
        </div>
        ${v.notes ? html`<p class="muted">${v.notes}</p>` : ''}
        <div id="deck-cards"><p class="loading">Fetching card images…</p></div>
      </div>
      <aside class="stack">
        <div class="panel">
          <div class="stats-line" style="margin:0 0 1rem">
            <div><b>${deck.games ? html`${deck.wins}–${deck.games - deck.wins}` : '–'}</b><span>record</span></div>
            <div><b>${chk.total}</b><span>cards</span></div>
            <div><b>v${v.version_no}</b><span>of ${d.versions.length}</span></div>
          </div>
          <div class="row">
            <button id="copy-pg" class="primary">Copy for Playgroup</button>
            <button id="dl">Download .txt</button>
          </div>
          <p style="margin:.6rem 0 0"><small>Paste the copied list into Playgroup Live's deck import.</small></p>
        </div>
        <div class="panel ${chk.legal ? '' : 'alert'}">
          <h3>${chk.legal ? 'Legal' : 'Deck check'}</h3>
          ${chk.legal ? html`<p>Every card is in ${deck.display_name}'s verified pool and nothing is banned.</p>` : html`
            ${!chk.size_ok ? html`<p>${chk.total} cards — Commander decks need exactly 100 including the commander.</p>` : ''}
            ${chk.banned.length ? html`<p><b>Banned:</b> ${chk.banned.map((n, i) => html`${i ? ', ' : ''}${cardLink(n, 'bad')}`)}</p>` : ''}
            ${chk.singleton_breaks.length ? html`<p><b>More than one copy:</b> ${chk.singleton_breaks.join(', ')}</p>` : ''}
            ${chk.missing.length ? html`<p><b>Not in the verified pool (${chk.missing.length}):</b></p><ul>${chk.missing.map((m) => html`<li>${cardLink(m.name, 'bad')}${m.need > 1 ? ` (needs ${m.need}, has ${m.have})` : ''}${m.pending ? html` <small>— in a pool submission waiting for verification</small>` : ''}</li>`)}</ul>` : ''}`}
        </div>
        ${d.diff ? html`<div class="panel"><h3>Changes since v${d.diff.from}</h3>
          ${d.diff.added.length || d.diff.removed.length ? html`<ul style="padding-left:1rem;margin:0">${d.diff.added.map((c) => html`<li class="diff-add">+${c.qty} ${cardLink(c.name)}</li>`)}${d.diff.removed.map((c) => html`<li class="diff-rem">−${c.qty} ${cardLink(c.name)}</li>`)}</ul>` : html`<p class="muted">No card changes.</p>`}</div>` : ''}
        ${deck.description ? html`<div class="panel"><h3>About this deck</h3><p style="white-space:pre-wrap">${deck.description}</p></div>` : ''}
        ${mine ? html`<div class="panel"><h3>Manage</h3><div class="row">
          <a class="btn" href="#/deck/${deck.id}/update">Upload new version</a>
          <button id="retire">${deck.status === 'current' ? 'Retire deck' : 'Make current again'}</button>
          <button id="del" class="danger">Delete</button></div></div>` : ''}
        <div class="panel"><h3>Games with this deck</h3>${d.games.length ? d.games.map(gameRow) : html`<p class="muted">None yet.</p>`}</div>
      </aside>
    </div>`);
  hydrate();
  $('#ver').onchange = (e) => { location.hash = `#/deck/${deck.id}?v=${e.target.value}`; };
  $('#copy-pg').onclick = () => copyText(plainList(), 'Decklist copied — paste it into Playgroup');
  $('#dl').onclick = () => download(`${deck.name.replace(/[^\w\- ]+/g, '')} v${v.version_no}.txt`, plainList());
  $('#retire')?.addEventListener('click', async () => { await api('PUT', '/decks/' + deck.id, { status: deck.status === 'current' ? 'retired' : 'current' }); route(); });
  $('#del')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${deck.name}" and all its versions? Games stay logged but lose the deck link. Retiring keeps it as a previous deck instead.`)) return;
    await api('DELETE', '/decks/' + deck.id); toast('Deck deleted'); location.hash = '#/player/' + deck.user_id;
  });

  // Card display
  const all = [...commanders.map((n) => ({ name: n, qty: 1 })), ...cards];
  const data = await Promise.all(all.map((c) => getCard(c.name)));
  const byName = new Map(all.map((c, i) => [c.name, data[i]]));
  const groups = new Map([['Commander', commanders.map((n) => ({ name: n, qty: 1 }))]]);
  for (const t of TYPE_ORDER) groups.set(t, []);
  for (const c of cards) groups.get(typeGroup(byName.get(c.name))).push(c);
  const tile = (c) => { const f = flag(c.name); return html`<div class="cardimg ${f ? 'flag' : ''}" ${f ? raw(`data-flag="${f}"`) : ''} data-name="${c.name}"><div class="fallback">${c.name}</div>${c.qty > 1 ? html`<span class="qty">×${c.qty}</span>` : ''}</div>`; };
  const renderCards = (mode) => {
    $('#deck-cards').innerHTML = String(html`${[...groups].filter(([, cs]) => cs.length).map(([g, cs]) => html`<div class="card-group">
      <h3><b>${GROUP_LABEL[g]}</b> ${countCards(cs)}</h3>
      ${mode === 'img' ? html`<div class="cards">${cs.map(tile)}</div>`
        : html`<ul class="card-list">${cs.map((c) => html`<li>${c.qty} ${cardLink(c.name, flag(c.name) ? 'bad' : '')}</li>`)}</ul>`}</div>`)}`);
    hydrate($('#deck-cards'));
  };
  renderCards('img');
  for (const b of $$('[data-view]')) b.onclick = () => { for (const x of $$('[data-view]')) x.setAttribute('aria-selected', x === b); renderCards(b.dataset.view); };
};

pages.deckForm = async ({ id }) => {
  if (!state.user) return needLogin();
  let existing = null;
  if (id) existing = await api('GET', '/decks/' + id);
  const ex = existing?.deck, ev = existing?.version;
  main.innerHTML = String(html`<h1>${ex ? `New version of ${ex.name}` : 'Add a deck'}</h1>
    <form id="deck-form" class="grid two">
      <div class="panel">
        ${ex ? '' : html`<div class="field"><label>Deck name</label><input name="name" required maxlength="80" placeholder="e.g. Rakdos Artifact Control"></div>`}
        <div class="field"><label>Decklist <span class="hint">— upload the .txt from Moxfield, Archidekt or Draftmancer, or paste it</span></label>
          <input type="file" accept=".txt,.dec,.dek,text/plain" id="file" style="margin-bottom:.5rem">
          <textarea name="raw_text" required placeholder="1 Nicol Bolas&#10;1 Sol Ring&#10;1 Dark Ritual&#10;…">${ev?.raw_text || ''}</textarea></div>
        <div class="fields">
          <div class="field"><label>Commander</label><select name="commander" required></select></div>
          <div class="field"><label>Partner <span class="hint">— if any</span></label><select name="partner"><option value="">None</option></select></div>
        </div>
        ${ex ? '' : html`<div class="field"><label>About the deck <span class="hint">— optional, tell us about your Rube Goldberg machine</span></label><textarea name="description" style="min-height:90px;font-family:var(--sans);font-size:1rem"></textarea></div>`}
        <div class="field"><label>${ex ? 'What changed?' : 'Version note'} <span class="hint">— optional</span></label><input name="notes" maxlength="1000"></div>
        <p class="form-error"></p>
        <button class="primary" type="submit">${ex ? 'Save new version' : 'Add deck'}</button>
      </div>
      <aside class="panel" id="live-check"><h3>Deck check</h3><p class="muted">Add a list and we'll check it against your verified pool and the ban list.</p></aside>
    </form>`);
  const ta = $('[name=raw_text]'), cmd = $('[name=commander]'), partner = $('[name=partner]');
  readFileInto($('#file'), ta, (f) => { const n = $('[name=name]'); if (n && !n.value) n.value = f.name.replace(/\.\w+$/, ''); });
  let timer;
  const refresh = () => {
    const cards = deckCards(ta.value);
    const names = [...new Set(cards.map((c) => c.name))].sort();
    const fromSection = cards.filter((c) => c.section === 'commander').map((c) => c.name);
    const keepC = cmd.value || fromSection[0] || ev?.commander || '', keepP = partner.value || fromSection[1] || ev?.partner || '';
    cmd.innerHTML = String(html`<option value="">Choose…</option>${names.map((n) => html`<option ${n === keepC ? 'selected' : ''}>${n}</option>`)}`);
    partner.innerHTML = String(html`<option value="">None</option>${names.map((n) => html`<option ${n === keepP ? 'selected' : ''}>${n}</option>`)}`);
    clearTimeout(timer); timer = setTimeout(check, 600);
  };
  const check = async () => {
    const box = $('#live-check');
    if (!ta.value.trim()) return;
    try {
      const c = await api('POST', '/decks/check', { raw_text: ta.value, commander: cmd.value, partner: partner.value });
      box.innerHTML = String(html`<h3>Deck check</h3>
        <p>${c.total} cards ${c.size_ok ? statusPill('legal', '100') : statusPill('illegal', 'needs 100')}</p>
        ${c.banned.length ? html`<p><b>Banned:</b> ${c.banned.join(', ')}</p>` : ''}
        ${c.singleton_breaks.length ? html`<p><b>More than one copy:</b> ${c.singleton_breaks.join(', ')}</p>` : ''}
        ${c.missing.length ? html`<p><b>${plural(c.missing.length, 'card')} not in your verified pool:</b></p><ul>${c.missing.slice(0, 40).map((m) => html`<li>${cardLink(m.name, 'bad')}${m.pending ? html` <small>pending</small>` : ''}</li>`)}</ul>${c.missing.length > 40 ? html`<small>…and ${c.missing.length - 40} more</small>` : ''}`
          : html`<p>Every card is in your verified pool.</p>`}
        <p><small>You can still save a deck with problems — it'll be marked so organisers can see.</small></p>`);
    } catch (e) { box.innerHTML = `<h3>Deck check</h3><p class="form-error">${esc(e.message)}</p>`; }
  };
  ta.addEventListener('input', refresh); cmd.addEventListener('change', () => { clearTimeout(timer); timer = setTimeout(check, 300); });
  refresh();
  onSubmit($('#deck-form'), async (f) => {
    if (ex) { await api('POST', `/decks/${ex.id}/versions`, f); toast('New version saved'); location.hash = '#/deck/' + ex.id; }
    else { const r = await api('POST', '/decks', f); toast('Deck added'); location.hash = '#/deck/' + r.id; }
  });
};

// ---------- card pool
// Whole-pool upload. Each card's set comes from (in order): its own set code, like "(LEA)" or "[LEA]";
// a set named on a line of its own above it ("Alpha", "## Arabian Nights", "LEA:"); the file name;
// or, failing those, whichever open set printed it (from Scryfall's card lists).
const squash = (x) => String(x || '').toLowerCase().replace(/\s*\(.*\)/, '').replace(/[^a-z0-9]/g, '');
const POOL_SECTION = /^(?:\/\/\s*)?(commanders?|companions?|deck|main(?:board)?|side(?:board)?|maybe(?:board)?|considering|tokens?)\s*:?\s*(?:\(\d+\))?\s*$/i;
function setFromFilename(fname, sets) {
  const base = fname.replace(/\.[^.]+$/, '');
  const tokens = base.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return sets.find((s) => tokens.includes(s.code.toLowerCase()))
    || sets.find((s) => squash(s.name) === squash(base))
    || [...sets].sort((x, y) => squash(y.name).length - squash(x.name).length).find((s) => squash(s.name).length > 3 && squash(base).includes(squash(s.name)))
    || null;
}
function headingSet(line, sets) {
  if (/^\d/.test(line) || POOL_SECTION.test(line)) return null;
  const t = line.replace(/^[#/=*\-\s]+|[:=*\-\s]+$/g, '').replace(/\s*\(\d+(?:\s*cards?)?\)$/i, '').replace(/^set\s*:?\s*/i, '').trim();
  if (!t || t.length > 60) return null;
  const byCode = sets.find((s) => s.code.toLowerCase() === t.toLowerCase());
  if (byCode) return byCode;
  const q = squash(t);
  if (q.length < 4) return null;
  const exact = sets.find((s) => squash(s.name) === q);
  if (exact) return exact;
  const part = sets.filter((s) => squash(s.name).includes(q));
  return part.length === 1 ? part[0] : null;
}
// Only sets open in the league count. A set code for any other set (exports often tag the printing,
// like "(M11)") is ignored, and the card is matched to the open sets that printed it instead.
// -> { items: [{ id, key, name, qty, stated (open set code or null), how }], ignored: { code: count } }
function parsePool(sources, sets, renames = new Map()) {
  const known = new Set(sets.map((s) => s.code)), isOpen = new Set(sets.filter((s) => s.released).map((s) => s.code));
  const items = new Map(), ignored = {};
  for (const src of sources) {
    const f = src.file ? setFromFilename(src.name, sets) : null;
    let current = f && isOpen.has(f.code) ? f : null, how = current ? 'file' : null;
    for (const raw of src.text.replace(/\r/g, '').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const h = headingSet(line, sets);
      if (h) { current = isOpen.has(h.code) ? h : null; how = current ? 'heading' : null; continue; }
      const fixed = line.replace(/\s*\[([A-Za-z0-9]{2,6})\]\s*$/, (m, c) => known.has(c.toUpperCase()) ? ` (${c})` : m);
      const c = parseList(fixed).cards[0];
      if (!c) continue;
      const fix = renames.get(normName(c.name));
      if (fix) { c.typed = c.name; c.name = fix; }
      if (c.set && !isOpen.has(c.set)) ignored[c.set] = (ignored[c.set] || 0) + c.qty;
      const own = c.set && isOpen.has(c.set) ? c.set : null;
      const stated = own || current?.code || null;
      const key = normName(c.name), id = key + '|' + (stated || '');
      const it = items.get(id) || { id, key, name: c.name, typed: c.typed, qty: 0, stated, how: own ? 'code' : stated ? how : null,
        print: c.set && c.number ? { set: c.set, number: c.number } : null };   // the exact printing, for looking it up if the name is wrong
      it.qty += c.qty; items.set(id, it);
    }
  }
  return { items: [...items.values()], ignored };
}
// Fetch any missing set card lists from Scryfall, a page per call (only ever needed once per set)
async function ensureSetCards(sets, codes, progress, stale = () => false) {
  const todo = sets.filter((s) => codes.includes(s.code) && (s.released || isAdmin()) && s.cards_loaded == null);
  for (let i = 0; i < todo.length; i++) {
    progress?.(i, todo.length, todo[i]);
    for (let n = 0, fails = 0; n < 30; n++) {
      if (stale()) return;
      let r;
      try { r = await api('POST', `/sets/${todo[i].code}/cards`); }
      catch (e) { if (++fails > 3) throw e; await sleep(1500 * fails); continue; }   // Scryfall busy: wait and retry
      if (r.done) { todo[i].cards_loaded = r.cards ?? 0; break; }
      await sleep(150);
    }
  }
}
// Works out every card's set. choices: id -> set code, or 'skip' to leave it out.
function resolvePool(items, match, sets, choices) {
  const byCode = new Map(sets.map((s) => [s.code, s]));
  const can = (code) => { const s = byCode.get(code); return s && (s.released || isAdmin()); };
  const candidates = sets.filter((s) => s.released);
  const order = (codes) => [...codes].sort((a, b) => byCode.get(a).sort_order - byCode.get(b).sort_order);
  const rows = items.map((it) => {
    const printed = (match.sets_for[it.key] || []).filter((c) => byCode.has(c));
    const basic = BASICS.has(it.key), name = match.names[it.key] || it.name;
    const r = { ...it, name, printed: order(printed), basic };
    if (it.stated) {
      const st = byCode.get(it.stated);
      if (!can(it.stated)) return { ...r, status: 'closed', options: order(printed.filter(can)) };
      if (basic || printed.includes(it.stated) || st.cards_loaded === 0) return { ...r, status: 'ok', assigned: it.stated };
      return { ...r, status: 'wrong', options: order(printed.filter(can)) };
    }
    const opts = basic ? candidates.map((s) => s.code) : order(printed.filter((c) => candidates.some((s) => s.code === c)));
    if (!opts.length) return { ...r, status: 'missing', options: [] };
    if (opts.length === 1) return { ...r, status: 'auto', assigned: opts[0] };
    return { ...r, status: 'multi', options: opts };
  });
  // Cards printed in several open sets go where most of the upload already is, else the earliest set
  const weight = new Map();
  for (const r of rows) if (r.assigned) weight.set(r.assigned, (weight.get(r.assigned) || 0) + r.qty);
  for (const r of rows) if (r.status === 'multi') {
    const used = r.options.filter((c) => weight.has(c));
    r.assigned = used.length ? used.sort((a, b) => weight.get(b) - weight.get(a))[0] : r.options[0];
  }
  for (const r of rows) {
    const ch = choices.get(r.id);
    if (ch === 'skip') { r.assigned = null; r.skipped = true; }
    else if (ch) { r.assigned = ch; r.chosen = true; }
  }
  return rows;
}

pages.pool = async (_, q) => {
  if (!state.user) return needLogin();
  const [me, sets, users] = await Promise.all([api('GET', '/users/' + state.user.id), api('GET', '/sets'), isAdmin() ? api('GET', '/users') : []]);
  const open = sets.filter((s) => s.released || isAdmin());
  const byCode = new Map(sets.map((s) => [s.code, s]));
  const done = new Set(me.pool.filter((p) => p.status !== 'rejected').map((p) => p.set_code));
  const mode = q.get('mode') === 'one' ? 'one' : 'all';
  const forWho = isAdmin() ? html`<div class="field"><label for="for-who">Submitting for</label><select id="for-who" name="user_id"><option value="">Me</option>${users.map((u) => html`<option value="${u.id}">${u.display_name}</option>`)}</select></div>` : '';
  main.innerHTML = String(html`<h1>My card pool</h1>
    <div class="grid two">
      <div>
        <div class="tabs" role="tablist">
          <button role="tab" aria-selected="${mode === 'all'}" data-mode="all">Whole pool</button>
          <button role="tab" aria-selected="${mode === 'one'}" data-mode="one">One set</button>
        </div>
        ${mode === 'all' ? html`<form class="panel" id="bulk-form">
          <p style="margin-top:0">Paste your whole pool in one go, or pick several files. Each card is matched to its set and checked against Scryfall's list for that set before anything is sent to the organisers.</p>
          <details style="margin-bottom:1rem"><summary>How cards are matched to sets</summary>
            <ul style="margin:.5rem 0 0">
              <li>A set code after the card: <code>1 Juzám Djinn (ARN)</code> or <code>[ARN]</code>.</li>
              <li>A set named on its own line, with the cards under it: <code>Alpha</code>, <code># Arabian Nights</code> or <code>ATQ:</code>.</li>
              <li>The file name, like <code>Antiquities.txt</code>.</li>
              <li>Otherwise, the open set that printed it. Cards printed in more than one open set (Alpha, Beta and Unlimited share most cards) are put with the rest of your list, and you can change them before submitting.</li>
            </ul></details>
          ${forWho}
          <div class="field"><label for="bulk-paste">Card list</label>
            <textarea id="bulk-paste" style="min-height:200px" placeholder="Alpha&#10;1 Lord of the Pit&#10;2 Dark Ritual&#10;&#10;Arabian Nights&#10;1 Juzám Djinn&#10;&#10;1 Mishra's Factory (ATQ)"></textarea></div>
          <div class="field"><label for="bulk-files">Or files <span class="hint">— one or more .txt exports</span></label><input id="bulk-files" type="file" accept=".txt,text/plain" multiple></div>
          <div id="bulk-preview" aria-live="polite"></div>
          <p class="form-error"></p>
          <button class="primary" type="submit" id="bulk-submit" disabled>Submit</button>
        </form>` : html`<form class="panel" id="pool-form">
          <p style="margin-top:0" class="muted">Open one set in Draftmancer's Sealed mode with the number of boosters shown, export the .txt and upload it here. Every card is checked against Scryfall's list for the set, then an organiser verifies it.</p>
          ${forWho}
          <div class="field"><label for="one-set">Set</label><select id="one-set" name="set_code" required><option value="">Choose a set…</option>
            ${[...new Set(open.map((s) => s.league_block || 'Not scheduled'))].map((b) => html`<optgroup label="${b}">${open.filter((s) => (s.league_block || 'Not scheduled') === b).map((s) => html`<option value="${s.code}">${s.name} (${s.code}) — ${s.boosters ?? '?'} boosters${done.has(s.code) ? ' — already submitted' : ''}</option>`)}</optgroup>`)}
          </select></div>
          <div class="field"><label for="file">Card list</label><input type="file" accept=".txt,text/plain" id="file" style="margin-bottom:.5rem"><textarea name="raw_text" required placeholder="Paste the Draftmancer export here" aria-label="Card list"></textarea></div>
          <p id="count" class="muted"></p>
          <p class="form-error"></p><button class="primary" type="submit">Submit for verification</button>
        </form>`}
      </div>
      <div>
        <h2>Submitted</h2>
        ${me.pool.length ? html`<div class="panel">${me.pool.map((p) => html`<p class="row" style="justify-content:space-between"><span><a href="#/pool/${p.id}"><b>${p.set_name}</b></a> <small>${plural(p.card_count, 'card')}, ${dateFmt(p.created_at)}</small></span>${statusPill(p.status)}</p>`)}</div>`
          : empty('Nothing yet. Start with the first sets on the list.')}
        <p style="margin-top:1rem"><small>Sets still to submit: ${sets.filter((s) => s.released && !done.has(s.code)).map((s) => s.code).join(', ') || 'none — you are up to date'}</small></p>
      </div>
    </div>`);
  for (const b of $$('[data-mode]')) b.onclick = () => (location.hash = '#/pool' + (b.dataset.mode === 'one' ? '?mode=one' : ''));

  if (mode === 'one') {
    const ta = $('[name=raw_text]');
    readFileInto($('#file'), ta);
    ta.addEventListener('input', () => { const n = countCards(parseList(ta.value).cards); $('#count').textContent = n ? `${n} cards found` : ''; });
    onSubmit($('#pool-form'), async (f) => {
      $('#count').textContent = 'Checking the cards against Scryfall…';
      await ensureSetCards(sets, [f.set_code]);
      const r = await api('POST', '/pool', f); toast('Submitted for verification'); location.hash = '#/pool/' + r.id;
    });
    return;
  }

  // ---- whole pool
  let files = [], rows = [], groups = [], run = 0;
  const choices = new Map(), skipSet = new Set();
  const out = $('#bulk-preview'), btn = $('#bulk-submit');
  const sources = () => [...files, ...($('#bulk-paste').value.trim() ? [{ name: 'Pasted list', text: $('#bulk-paste').value }] : [])];
  const setName = (c) => byCode.get(c)?.name.replace(/\s*\(.*\)/, '') || c;
  const fullName = (c) => byCode.get(c)?.name || c;
  const blocking = (r) => !r.skipped && !r.chosen && ['wrong', 'missing', 'closed'].includes(r.status);
  const pick = (r, label) => html`<select data-choose="${r.id}" aria-label="${label}" style="width:auto;padding:.2rem .4rem">
      ${r.chosen || r.status === 'multi' || r.status === 'auto' ? '' : html`<option value="">Choose…</option>`}
      ${r.options.map((c) => html`<option value="${c}" ${r.assigned === c ? 'selected' : ''}>${fullName(c)}</option>`)}
      <option value="skip" ${r.skipped ? 'selected' : ''}>Leave it out</option></select>`;
  const cardRow = (r, note) => html`<li style="margin:.25rem 0">${r.qty} <span class="cardname" data-card="${r.name}">${r.name}</span> ${note}
    ${r.suggest?.length ? html`<br><small class="muted">Did you mean</small> ${r.suggest.map((n, i) => html`<button type="button" class="small" data-rename="${r.key}" data-to="${n}">${n}</button>${i === 0 && r.print && byPrint.get(`${r.print.set}|${r.print.number}`) === n ? html` <small class="muted">(${r.print.set} #${r.print.number} on Scryfall)</small>` : ''} `)}` : ''}</li>`;
  const list = (title, open, items, hint, extra = '') => items.length ? html`<details class="panel" style="margin-bottom:.8rem" ${open ? 'open' : ''}>
      <summary><b>${title}</b></summary>${hint ? html`<p class="muted" style="margin:.5rem 0"><small>${hint}</small></p>` : ''}${extra}
      <ul style="list-style:none;padding:0;margin:.5rem 0 0">${items}</ul></details>` : '';

  const draw = () => {
    const live = rows.filter((r) => r.assigned && !r.skipped);
    const by = new Map();
    for (const r of live) { if (!by.has(r.assigned)) by.set(r.assigned, []); by.get(r.assigned).push(r); }
    groups = [...by].map(([code, rs]) => ({ code, rows: rs, count: rs.reduce((n, r) => n + r.qty, 0) }))
      .sort((a, b) => byCode.get(a.code).sort_order - byCode.get(b.code).sort_order);
    // A card no open set printed is "not found" (usually a spelling problem), even if it sat under a set heading
    const nowhere = (r) => r.status === 'missing' || (['wrong', 'closed'].includes(r.status) && !r.printed.length);
    const wrong = rows.filter((r) => ['wrong', 'closed'].includes(r.status) && !nowhere(r)), missing = rows.filter(nowhere);
    const multi = rows.filter((r) => r.status === 'multi'), auto = rows.filter((r) => r.status === 'auto');
    const blockers = rows.filter(blocking).length;
    const ready = groups.filter((g) => !skipSet.has(g.code));
    const multiSets = [...new Set(multi.flatMap((r) => r.options))].sort((a, b) => byCode.get(a).sort_order - byCode.get(b).sort_order);
    out.innerHTML = String(html`
      ${groups.length ? html`<div class="table-wrap" style="margin-bottom:1rem"><table>
        <thead><tr><th>Submit</th><th>Set</th><th class="num">Cards</th><th>Notes</th></tr></thead>
        <tbody>${groups.map((g) => { const s = byCode.get(g.code); return html`<tr>
          <td><input type="checkbox" data-set="${g.code}" ${skipSet.has(g.code) ? '' : 'checked'} aria-label="Submit ${s.name}"></td>
          <td><b>${s.name}</b> <small class="muted">${g.code}</small>${s.boosters ? html`<br><small class="muted">${s.boosters} boosters</small>` : ''}</td>
          <td class="num">${g.count}</td>
          <td>${s.cards_loaded === 0 ? html`<span class="pill pending">Scryfall has no list for this set, so the organisers will check it</span>` : html`<span class="pill verified">Every card printed in ${g.code}</span>`}
            ${done.has(g.code) ? html` <span class="pill pending">Already submitted, this adds another</span>` : ''}</td></tr>`; })}</tbody></table></div>` : ''}
      ${list(`${plural(wrong.length, 'card')} not printed in the set given`, true,
        wrong.map((r) => cardRow(r, html`<small class="muted">— ${r.status === 'closed' ? `${setName(r.stated)} isn't open yet` : `listed under ${setName(r.stated)}`}${r.options.length ? '. Move to' : ', and no open set printed it'}</small> ${pick(r, 'Set for ' + r.name)}`)),
        'Pick the set it came from, or leave it out.')}
      ${renames.size ? html`<div class="panel" style="margin-bottom:.8rem"><b>Spelling fixed</b><ul style="list-style:none;padding:0;margin:.4rem 0 0">
        ${[...renames].map(([k, to]) => html`<li style="margin:.2rem 0">${items.find((i) => normName(i.name) === normName(to) && i.typed)?.typed || k} → <b>${to}</b> <button type="button" class="small" data-unrename="${k}">Undo</button></li>`)}</ul></div>` : ''}
      ${rows.filter((r) => r.suggest?.length).length > 1 ? html`<p><button type="button" id="fix-all">Use the first suggestion for all ${rows.filter((r) => r.suggest?.length).length} misspelt cards</button></p>` : ''}
      ${list(`${plural(missing.length, 'card')} not found in any open set`, true,
        missing.map((r) => cardRow(r, html`<label style="display:inline;font-weight:400;margin-left:.4rem"><input type="checkbox" data-skip="${r.id}" ${r.skipped ? 'checked' : ''}> Leave it out</label>`)),
        'Pick a suggested spelling, or check it on Scryfall. Cards from sets that aren’t open yet can’t be submitted.')}
      ${list(`${plural(multi.length, 'card')} printed in more than one open set`, multi.length <= 25,
        multi.map((r) => cardRow(r, pick(r, 'Set for ' + r.name))),
        'These have no set code or heading, and more than one open set printed them. They’ve been put with the rest of your list. Change any that came from another set.',
        multiSets.length ? html`<div class="row" style="margin-top:.4rem"><label for="multi-all" style="margin:0">Put all of these in</label>
          <select id="multi-all" style="width:auto"><option value="">Choose…</option>${multiSets.map((c) => html`<option value="${c}">${fullName(c)}</option>`)}</select></div>` : '')}
      ${Object.keys(ignored).length ? html`<p class="muted"><small>${plural(Object.values(ignored).reduce((a, b) => a + b, 0), 'card')} had set codes for sets that aren't open in the league (${Object.keys(ignored).join(', ')}), probably the printing they were exported from. They've been matched to the open sets that printed them instead.</small></p>` : ''}
      ${auto.length ? html`<p class="muted"><small>${plural(auto.reduce((n, r) => n + r.qty, 0), 'card')} had no set given and only one open set printed them, so they've gone to that set.</small></p>` : ''}
      ${groups.length || rows.length ? html`<p class="muted"><b>${plural(ready.length, 'set')}</b>, ${plural(ready.reduce((n, g) => n + g.count, 0), 'card')} ready.${blockers ? html` <span class="form-error" style="display:inline">${plural(blockers, 'card')} still need${blockers === 1 ? 's' : ''} sorting out.</span>` : ''}</p>` : ''}`);
    hydrate(out);
    btn.disabled = !ready.length || blockers > 0;
    btn.textContent = ready.length ? `Submit ${plural(ready.length, 'set')}` : 'Submit';
    for (const c of $$('[data-set]', out)) c.onchange = () => { c.checked ? skipSet.delete(c.dataset.set) : skipSet.add(c.dataset.set); draw(); };
    for (const sel of $$('[data-choose]', out)) sel.onchange = () => { if (sel.value) choices.set(sel.dataset.choose, sel.value); else choices.delete(sel.dataset.choose); recompute(); };
    for (const c of $$('[data-skip]', out)) c.onchange = () => { c.checked ? choices.set(c.dataset.skip, 'skip') : choices.delete(c.dataset.skip); recompute(); };
    for (const b of $$('[data-rename]', out)) b.onclick = () => { renames.set(b.dataset.rename, b.dataset.to); check(); };
    for (const b of $$('[data-unrename]', out)) b.onclick = () => { renames.delete(b.dataset.unrename); check(); };
    const fixAll = $('#fix-all');
    if (fixAll) fixAll.onclick = () => { for (const r of rows) if (r.suggest?.length) renames.set(r.key, r.suggest[0]); check(); };
    const all = $('#multi-all');
    if (all) all.onchange = () => { if (!all.value) return; for (const r of multi) if (r.options.includes(all.value)) choices.set(r.id, all.value); recompute(); };
  };
  let items = [], ignored = {}, match = { sets_for: {}, names: {} }, allNames = null;
  const byPrint = new Map();   // "SET|number" -> the card's real name, from Scryfall
  const renames = new Map();   // misspelt name key -> the real name the player picked
  const recompute = () => {
    rows = resolvePool(items, match, sets, choices);
    for (const r of rows) if (!r.basic && !r.printed.length) {
      // The card at that set and collector number comes first, then the closest names in the open sets
      const exact = r.print && byPrint.get(`${r.print.set}|${r.print.number}`);
      const near = allNames ? suggestNames(r.name, allNames, 3) : [];
      r.suggest = [...new Set([exact, ...near].filter((n) => n && normName(n) !== r.key))].slice(0, 3);
    }
    draw();
  };
  const check = async () => {
    const mine = ++run;
    ({ items, ignored } = parsePool(sources(), sets, renames));
    if (!items.length) { rows = []; out.innerHTML = ''; btn.disabled = true; return; }
    btn.disabled = true;
    const say = (t) => { if (mine === run) out.innerHTML = `<p class="muted">${esc(t)}</p>`; };
    try {
      const need = new Set(items.map((i) => i.stated).filter(Boolean));
      if (items.some((i) => !i.stated)) for (const s of sets) if (s.released) need.add(s.code);
      await ensureSetCards(sets, [...need], (i, n, s) => say(`Getting card lists from Scryfall, set ${i + 1} of ${n}: ${s.name}. This only happens the first time a set is used.`), () => mine !== run);
      if (mine !== run) return;
      say('Matching cards to sets…');
      match = await api('POST', '/pool/match', { names: [...new Set(items.map((i) => i.name))] });
      if (mine !== run) return;
      // Card names from the open sets, for spelling suggestions (only needed when something wasn't found)
      const lost = items.filter((i) => !BASICS.has(i.key) && !match.sets_for[i.key]);
      if (!allNames && lost.length) allNames = (await api('GET', '/sets/names')).map(([n]) => n);
      const ask = [...new Map(lost.filter((i) => i.print && !byPrint.has(`${i.print.set}|${i.print.number}`)).map((i) => [`${i.print.set}|${i.print.number}`, i.print])).values()];
      for (let k = 0; k < ask.length; k += 75) {
        const res = await scryfallCollection(ask.slice(k, k + 75).map((x) => ({ set: x.set, collector_number: x.number }))).catch(() => null);
        for (const c of res?.data || []) byPrint.set(`${c.set.toUpperCase()}|${c.collector_number}`, c.name);
        for (const x of ask.slice(k, k + 75)) if (!byPrint.has(`${x.set}|${x.number}`)) byPrint.set(`${x.set}|${x.number}`, null);
      }
      if (mine !== run) return;
      recompute();
    } catch (e) { if (mine === run) out.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  };
  $('#bulk-files').addEventListener('change', async (e) => {
    files = await Promise.all([...e.target.files].map(async (f) => ({ name: f.name, text: await f.text(), file: true })));
    check();
  });
  let t; $('#bulk-paste').addEventListener('input', () => { clearTimeout(t); t = setTimeout(check, 600); });
  onSubmit($('#bulk-form'), async (f) => {
    const ready = groups.filter((g) => !skipSet.has(g.code));
    if (!ready.length) throw new Error('Nothing ready to submit');
    const r = await api('POST', '/pool/bulk', { user_id: f.user_id || undefined,
      submissions: ready.map((g) => ({ set_code: g.code, raw_text: g.rows.map((x) => `${x.qty} ${x.name}`).join('\n') })) });
    toast(`${plural(r.created.length, 'set')} submitted for verification`); route();
  });
};

pages.poolView = async ({ id }) => {
  const p = await api('GET', '/pool/' + id);
  const mine = isMe(p.user_id);
  const total = p.cards.reduce((n, c) => n + c.qty, 0);
  const notFound = new Set((p.check?.not_found || []).map(normName));
  main.innerHTML = String(html`
    <div class="head-row"><div><h1>${p.set_name}</h1><div class="row">${who({ user_id: p.user_id, display_name: p.display_name })} ${statusPill(p.status)}</div></div>
      <div class="row">${mine && p.status === 'pending' ? html`<button id="withdraw" class="danger">Withdraw</button>` : ''}<button id="dl">Download .txt</button></div></div>
    <div class="grid two">
      <div><div class="tabs"><button aria-selected="true" data-view="img">Images</button><button aria-selected="false" data-view="list">List</button></div><div id="pool-cards"></div></div>
      <aside class="stack">
        <div class="panel"><dl class="kv">
          <dt>Cards</dt><dd>${total} (${p.cards.length} different)</dd>
          <dt>Boosters</dt><dd>${p.boosters ?? '?'} to open</dd>
          <dt>Submitted</dt><dd>${dateFmt(p.created_at)}</dd>
          ${p.reviewed_at ? html`<dt>Reviewed</dt><dd>${dateFmt(p.reviewed_at)}</dd>` : ''}
        </dl>${p.admin_note ? html`<p style="margin-top:.8rem"><b>Organiser note:</b> ${p.admin_note}</p>` : ''}
        ${p.others_for_set ? html`<p class="form-error">${p.display_name} has ${plural(p.others_for_set, 'other submission')} for this set.</p>` : ''}</div>
        ${isAdmin() ? html`<form class="panel" id="review"><h3>Verify</h3>
          <p class="muted">Run the set check to confirm every card was printed in ${p.set_code}.</p>
          <button type="button" id="run-check">Check against Scryfall</button>
          <div id="check-out">${p.check ? checkSummary(p.check) : ''}</div>
          <div class="field" style="margin-top:1rem"><label>Note to player <span class="hint">— optional</span></label><input name="admin_note" value="${p.admin_note}"></div>
          <div class="row"><button class="primary" type="submit" data-status="verified">Verify</button><button type="submit" data-status="rejected" class="danger">Reject</button>${p.status !== 'pending' ? html`<button type="submit" data-status="pending">Back to pending</button>` : ''}</div>
          <p class="form-error"></p></form>` : ''}
      </aside>
    </div>`);
  const render = (mode) => {
    $('#pool-cards').innerHTML = String(mode === 'img'
      ? html`<div class="cards">${p.cards.map((c) => html`<div class="cardimg ${notFound.has(normName(c.name)) ? 'flag' : ''}" ${notFound.has(normName(c.name)) ? raw(`data-flag="Not in ${esc(p.set_code)}"`) : ''} data-name="${c.name}" data-set="${p.set_code}"><div class="fallback">${c.name}</div>${c.qty > 1 ? html`<span class="qty">×${c.qty}</span>` : ''}</div>`)}</div>`
      : html`<ul class="card-list">${p.cards.map((c) => html`<li>${c.qty} <span class="cardname ${notFound.has(normName(c.name)) ? 'bad' : ''}" data-card="${c.name}" data-set="${p.set_code}">${c.name}</span></li>`)}</ul>`);
    hydrate($('#pool-cards'));
  };
  render('img');
  for (const b of $$('[data-view]')) b.onclick = () => { for (const x of $$('[data-view]')) x.setAttribute('aria-selected', x === b); render(b.dataset.view); };
  $('#dl').onclick = () => download(`${p.display_name} ${p.set_code}.txt`, p.raw_text);
  $('#withdraw')?.addEventListener('click', async () => { if (!confirm('Withdraw this submission?')) return; await api('DELETE', '/pool/' + p.id); toast('Withdrawn'); location.hash = '#/pool'; });
  let checkResult = p.check;
  $('#run-check')?.addEventListener('click', async (e) => {
    e.target.disabled = true; $('#check-out').innerHTML = '<p class="muted">Checking…</p>';
    try {
      const nf = [];
      for (let i = 0; i < p.cards.length; i += 75) {
        const chunk = p.cards.slice(i, i + 75);
        const r = await scryfallCollection(chunk.map((c) => ({ name: c.name.split(' // ')[0], set: p.set_code })));
        for (const x of r.not_found || []) nf.push(x.name);
        await sleep(110);
      }
      checkResult = { checked_at: new Date().toISOString(), set: p.set_code, total, unique: p.cards.length, not_found: nf };
      notFound.clear(); nf.forEach((n) => notFound.add(normName(n)));
      $('#check-out').innerHTML = String(checkSummary(checkResult)); render('img');
    } catch (x) { $('#check-out').innerHTML = `<p class="form-error">Scryfall check failed: ${esc(x.message)}</p>`; }
    e.target.disabled = false;
  });
  const form = $('#review');
  if (form) {
    let status = 'verified';
    for (const b of $$('[data-status]', form)) b.onclick = () => (status = b.dataset.status);
    onSubmit(form, async (f) => { await api('POST', `/pool/${p.id}/review`, { status, admin_note: f.admin_note, check: checkResult }); toast(`Marked ${status}`); route(); });
  }
};
function checkSummary(c) {
  if (c.unchecked) return html`<p style="margin-top:.8rem"><b>Not checked automatically:</b> Scryfall has no card list for ${c.set}. Run the check or compare by eye.</p>`;
  return html`<p style="margin-top:.8rem">${c.not_found.length ? html`<b class="diff-rem">${plural(c.not_found.length, 'card')} not printed in ${c.set}:</b> ${c.not_found.join(', ')}` : html`<b class="diff-add">All ${c.unique} cards were printed in ${c.set}.</b>`}<br><small>${c.source === 'submission' ? 'Checked automatically when submitted' : 'Checked'}, ${dateFmt(c.checked_at)}</small></p>`;
}

// ---------- games
pages.games = async (_, q) => {
  const status = q.get('status') || '';
  const games = await api('GET', '/games' + (status ? '?status=' + status : ''));
  main.innerHTML = String(html`<div class="head-row"><h1>Games</h1><a class="btn primary" href="#/games/new">Log a game</a></div>
    <div class="tabs">${[['', 'All'], ['pending', 'Waiting for confirmation'], ['disputed', 'Disputed']].map(([s, l]) => html`<button aria-selected="${s === status}" data-s="${s}">${l}</button>`)}</div>
    ${games.length ? html`<div class="panel">${games.map(gameRow)}</div>` : empty('No games here.')}`);
  for (const b of $$('[data-s]')) b.onclick = () => (location.hash = '#/games' + (b.dataset.s ? '?status=' + b.dataset.s : ''));
};

pages.gameForm = async () => {
  if (!state.user) return needLogin();
  const [users, decks] = await Promise.all([api('GET', '/users'), api('GET', '/decks?status=current')]);
  main.innerHTML = String(html`<h1>Log a game</h1>
    <p class="muted">Log games where everyone in the pod played a league deck. The other players confirm the result before it counts.</p>
    <form id="game-form" class="panel">
      <div class="fields">
        <div class="field"><label>Date played</label><input type="date" name="played_on" value="${today()}" max="${today()}" required></div>
        <div class="field"><label>Roughly how long? <span class="hint">— minutes</span></label><input type="number" name="duration_min" min="1" max="600"></div>
        <div class="field"><label>Played on</label><select name="platform">${['Playgroup Live', 'Untap', 'Cockatrice', 'Webcam', 'In person'].map((p) => html`<option>${p}</option>`)}</select></div>
        <div class="field"><label>Table link <span class="hint">— optional</span></label><input type="url" name="table_link" placeholder="https://playgroup.gg/live_sessions/…"></div>
      </div>
      <h3>Who played? <span class="hint muted" style="font-weight:400;font-size:.95rem">— tick 3 or 4 players, choose their deck and the winner</span></h3>
      <div class="table-wrap"><table><thead><tr><th>Played</th><th>Player</th><th>Deck</th><th>Won</th></tr></thead><tbody>
        ${users.map((u) => { const ds = decks.filter((d) => d.user_id === u.id); return html`<tr data-uid="${u.id}">
          <td><input type="checkbox" class="pl" value="${u.id}" ${u.id === state.user.id ? 'checked' : ''} aria-label="${u.display_name} played"></td>
          <td>${u.display_name}</td>
          <td><select class="dk" aria-label="${u.display_name}'s deck"><option value="">No deck recorded</option>${ds.map((d) => html`<option value="${d.id}">${d.name} (${d.commander})</option>`)}</select></td>
          <td><input type="radio" name="winner_id" value="${u.id}" aria-label="${u.display_name} won"></td></tr>`; })}
        <tr><td></td><td colspan="2" class="muted">Nobody won (draw)</td><td><input type="radio" name="winner_id" value=""></td></tr>
      </tbody></table></div>
      <div class="field" style="margin-top:1rem"><label>Tell us a bit about the game <span class="hint">— optional</span></label><textarea name="notes" style="min-height:90px;font-family:var(--sans);font-size:1rem"></textarea></div>
      <p class="form-error"></p><button class="primary" type="submit">Log game</button>
    </form>`);
  const sync = () => { for (const tr of $$('tr[data-uid]')) { const on = $('.pl', tr).checked; $('.dk', tr).disabled = !on; $('[type=radio]', tr).disabled = !on; tr.style.opacity = on ? 1 : .55; } };
  for (const c of $$('.pl')) c.onchange = sync; sync();
  onSubmit($('#game-form'), async (f) => {
    const players = $$('tr[data-uid]').filter((tr) => $('.pl', tr).checked).map((tr) => ({ user_id: +tr.dataset.uid, deck_id: $('.dk', tr).value || null }));
    if (players.length < 2) throw new Error('Tick at least two players');
    if (f.winner_id === undefined) throw new Error('Choose the winner, or "Nobody won"');
    const r = await api('POST', '/games', { ...f, winner_id: f.winner_id || null, players });
    toast('Game logged'); location.hash = '#/game/' + r.id;
  });
};

pages.game = async ({ id }) => {
  const g = await api('GET', '/games/' + id);
  const me = g.players.find((p) => isMe(p.user_id));
  main.innerHTML = String(html`<div class="head-row"><h1>Game on ${dateFmt(g.played_on)}</h1>${statusPill(g.status)}</div>
    <div class="grid two">
      <div class="panel">
        <table><thead><tr><th>Player</th><th>Deck</th><th>Result</th><th>Agrees</th></tr></thead><tbody>
          ${g.players.map((p) => html`<tr><td>${who(p)}</td><td>${p.deck_id ? html`<a href="#/deck/${p.deck_id}">${p.deck_name}</a> <small>v${p.version_no}</small>` : html`<span class="muted">—</span>`}</td>
            <td>${p.user_id === g.winner_id ? html`<b style="color:var(--brass-soft)">Won</b>` : 'Lost'}</td>
            <td>${p.confirmed === 1 ? 'Yes' : p.confirmed === -1 ? html`<span style="color:var(--loss)">Disputes</span>` : html`<span class="muted">Not yet</span>`}</td></tr>`)}
        </tbody></table>
        ${g.notes ? html`<p style="margin-top:1rem;white-space:pre-wrap">${g.notes}</p>` : ''}
        ${me && me.confirmed === 0 && g.status !== 'confirmed' ? html`<div class="row" style="margin-top:1rem"><button class="primary" id="agree">Confirm this result</button><button id="disagree" class="danger">That's not right</button></div>` : ''}
      </div>
      <aside class="stack">
        <div class="panel"><dl class="kv">
          <dt>Played on</dt><dd>${g.platform || '—'}</dd>
          ${g.duration_min ? html`<dt>Length</dt><dd>${g.duration_min} minutes</dd>` : ''}
          ${g.event_name ? html`<dt>Event</dt><dd><a href="#/event/${g.event_id}">${g.event_name}</a>, round ${g.round_no}</dd>` : ''}
          <dt>Logged by</dt><dd>${g.created_by_name}</dd>
          ${g.table_link ? html`<dt>Table</dt><dd><a href="${g.table_link}" target="_blank" rel="noopener">Open link</a></dd>` : ''}
        </dl><p style="margin:.8rem 0 0"><small>A result counts once two players in the game agree, or an organiser confirms it.</small></p></div>
        ${isAdmin() ? html`<form class="panel" id="admin-game"><h3>Organiser</h3>
          <div class="field"><label>Winner</label><select name="winner_id"><option value="">Nobody (draw)</option>${g.players.map((p) => html`<option value="${p.user_id}" ${p.user_id === g.winner_id ? 'selected' : ''}>${p.display_name}</option>`)}</select></div>
          <div class="field"><label>Status</label><select name="status">${['confirmed', 'pending', 'disputed'].map((s) => html`<option ${s === g.status ? 'selected' : ''}>${s}</option>`)}</select></div>
          <div class="row"><button class="primary" type="submit">Save</button><button type="button" class="danger" id="del-game">Delete game</button></div><p class="form-error"></p></form>` : ''}
      </aside>
    </div>`);
  hydrate();
  $('#agree')?.addEventListener('click', async () => { await api('POST', `/games/${g.id}/confirm`, { agree: true }); toast('Thanks — result confirmed'); route(); });
  $('#disagree')?.addEventListener('click', async () => { if (!confirm('Flag this result as wrong? An organiser will sort it out.')) return; await api('POST', `/games/${g.id}/confirm`, { agree: false }); toast('Flagged for an organiser'); route(); });
  if ($('#admin-game')) onSubmit($('#admin-game'), async (f) => { await api('PUT', '/games/' + g.id, { ...f, winner_id: f.winner_id || null }); toast('Game updated'); route(); });
  $('#del-game')?.addEventListener('click', async () => { if (!confirm('Delete this game? It will drop out of everyone\'s stats.')) return; await api('DELETE', '/games/' + g.id); toast('Game deleted'); location.hash = '#/games'; });
};

// ---------- events / pods
pages.events = async () => {
  const [events, users] = await Promise.all([api('GET', '/events'), isAdmin() ? api('GET', '/users') : []]);
  main.innerHTML = String(html`<div class="head-row"><h1>Pods & events</h1></div>
    <div class="grid two"><div>
      ${events.length ? html`<div class="panel">${events.map((e) => html`<div class="game" style="grid-template-columns:1fr auto">
        <div><a href="#/event/${e.id}"><b>${e.name}</b></a> ${statusPill(e.status)}<br><small>${e.format === 'knockout' ? 'Knockout — pod winners go through' : 'Pod rounds'}, ${plural(e.entrants, 'player')}, ${plural(e.rounds, 'round')}${e.starts_at ? ', ' + dateFmt(e.starts_at) : ''}</small></div>
        <a class="btn small" href="#/event/${e.id}">Open</a></div>`)}</div>`
        : empty('No events yet.' + (isAdmin() ? ' Create one and the app will split players into pods of 3–4.' : ' An organiser will set one up.'))}
    </div>
    ${isAdmin() ? html`<form class="panel" id="ev-form"><h2>New event</h2>
      <div class="field"><label>Name</label><input name="name" required placeholder="e.g. December pod night"></div>
      <div class="fields">
        <div class="field"><label>Format</label><select name="format"><option value="pods">Pod rounds</option><option value="knockout">Knockout</option></select></div>
        <div class="field"><label>Date</label><input type="date" name="starts_at"></div>
      </div>
      <div class="field"><label>Players</label><div class="check-list">${users.map((u) => html`<label><input type="checkbox" name="user_ids" data-multi="1" value="${u.id}" checked> ${u.display_name}</label>`)}</div></div>
      <div class="field"><label>Notes <span class="hint">— optional</span></label><input name="notes"></div>
      <p class="form-error"></p><button class="primary" type="submit">Create event</button></form>` : ''}
    </div>`);
  if ($('#ev-form')) onSubmit($('#ev-form'), async (f) => { const r = await api('POST', '/events', f); toast('Event created'); location.hash = '#/event/' + r.id; });
};

const SEEDING = {
  random: 'Random, avoiding repeat opponents where possible',
  level: 'Levelled — players of similar rating together',
  balanced: 'Balanced — spread the strongest players across pods',
  swiss: 'Swiss — group players on the same points in this event',
  winners: 'Knockout — only the last round\'s pod winners play',
};

pages.event = async ({ id }) => {
  const [d, myDecks] = await Promise.all([api('GET', '/events/' + id), state.user ? api('GET', `/decks?user_id=${state.user.id}&status=current`) : []]);
  const e = d.event;
  if (e.kind === 'cycle') return pages.cycleEvent(d);
  const entered = d.entrants.find((x) => isMe(x.user_id) && !x.dropped);
  const lastRound = d.rounds[d.rounds.length - 1];
  const canNext = !lastRound || lastRound.pods.every((p) => p.game_id);
  const swissDone = d.rounds.filter((r) => r.seeding === 'swiss').length;
  const hasFinal = d.rounds.some((r) => r.seeding === 'final');
  const swissNext = !e.swiss ? '' : hasFinal ? '' : swissDone < e.rounds_planned ? `Make Swiss round ${swissDone + 1} of ${e.rounds_planned}` : e.top_cut ? 'Make the final (top 4)' : '';
  main.innerHTML = String(html`
    <div class="head-row"><div><h1>${e.name}</h1><div class="row">${statusPill(e.status)}<span class="muted">${e.swiss ? `Swiss tournament, ${swissDone} of ${e.rounds_planned} rounds${e.top_cut ? ' then a top-4 final' : ''}` : e.format === 'knockout' ? 'Knockout' : 'Pod rounds'}${e.starts_at ? ', ' + dateFmt(e.starts_at) : ''}</span></div></div></div>
    ${e.notes ? html`<p>${e.notes}</p>` : ''}
    ${e.winner_name ? html`<div class="collection section"><b>Champion: ${e.winner_name}</b>${e.winner_note ? html`<p>${e.winner_note}</p>` : ''}</div>` : ''}
    ${isAdmin() ? html`<form class="row section" id="champion-form"><label for="champ" style="margin:0">Champion</label>
      <select id="champ" name="winner_id" style="width:auto"><option value="">No champion yet</option>${d.entrants.map((x) => html`<option value="${x.user_id}" ${e.winner_id === x.user_id ? 'selected' : ''}>${x.display_name}</option>`)}</select>
      <input name="winner_note" placeholder="A line about the win (optional)" value="${e.winner_note || ''}" style="flex:1;min-width:200px">
      <button class="small primary" type="submit">Declare champion</button><p class="form-error"></p></form>` : ''}
    ${isAdmin() ? html`<div class="panel section"><form id="round-form" class="row" style="align-items:flex-end">
        ${e.swiss ? html`<div style="flex:1;min-width:260px"><b>${swissNext || (hasFinal ? 'The final is set' : 'All Swiss rounds played')}</b><br>
          <small class="muted">${hasFinal ? 'Its winner becomes champion when the result is confirmed.' : swissNext.startsWith('Make Swiss') ? 'Pods of four on matching points (ratings seed round 1). The lowest-ranked player without a bye sits out.' : 'Declare the leader on points as champion above.'}</small></div>
          <button class="primary" type="submit" ${canNext && swissNext ? '' : 'disabled'}>${swissNext.startsWith('Make the final') ? 'Make the final' : 'Make pods'}</button>`
        : html`<div style="flex:1;min-width:260px"><label>Make round ${(lastRound?.round_no || 0) + 1} pods</label><select name="seeding">
          ${Object.entries(SEEDING).filter(([k]) => k !== 'winners' || lastRound).map(([k, l]) => html`<option value="${k}" ${(e.format === 'knockout' && lastRound ? k === 'winners' : k === 'random') ? 'selected' : ''}>${l}</option>`)}</select></div>
        <button class="primary" type="submit" ${canNext ? '' : 'disabled'}>Make pods</button>`}
        ${lastRound ? html`<button type="button" id="undo-round" class="danger">Remove round ${lastRound.round_no}</button>` : ''}
        <select id="ev-status" style="width:auto" aria-label="Event status">${['open', 'running', 'finished'].map((s) => html`<option ${s === e.status ? 'selected' : ''}>${s}</option>`)}</select>
        <button type="button" id="del-ev" class="danger">Delete event</button>
      </form>${canNext ? '' : html`<p class="muted" style="margin:.6rem 0 0">Every pod in round ${lastRound.round_no} needs a result before the next round.</p>`}<p class="form-error"></p></div>` : ''}

    <section class="section"><h2>Rounds</h2>
      ${d.rounds.length ? html`<div class="bracket">${d.rounds.map((r) => html`<div class="round"><h3>${r.seeding === 'final' ? 'Final' : `Round ${r.round_no}`} <small>${r.seeding === 'final' ? 'top 4' : r.seeding}</small></h3>${r.pods.map((p) => podCard(p, e.status === 'finished'))}
        ${r.byes?.length ? html`<p class="muted"><small>Bye: ${r.byes.map((b) => b.display_name).join(', ')}</small></p>` : ''}</div>`)}</div>`
        : empty(isAdmin() ? 'No rounds yet. Choose how to seed round 1 above and make the pods.' : 'Pods will appear here once an organiser makes them.')}
    </section>

    <div class="grid halves">
      <section class="panel"><h2>Standings</h2>${d.standings.some((s) => s.played || s.byes) ? html`<div class="table-wrap"><table><thead><tr><th>#</th><th>Player</th><th class="num">Pts</th><th class="num">W–L–D</th><th class="num">Byes</th><th class="num" title="Opponents' win rate">Opp.</th><th class="num">Rating</th></tr></thead><tbody>
        ${d.standings.map((s, i) => html`<tr><td>${i + 1}</td><td>${s.display_name}</td><td class="num"><b>${s.points}</b></td><td class="num">${s.wins}–${s.losses}–${s.draws}</td><td class="num">${s.byes}</td><td class="num">${pct(s.omw)}</td><td class="num">${s.elo}</td></tr>`)}</tbody></table></div>` : html`<p class="muted">No results yet.</p>`}</section>
      <section class="panel"><h2>Players (${d.entrants.filter((x) => !x.dropped).length})</h2>
        <ul style="padding:0;list-style:none;margin:0 0 1rem">${d.entrants.map((x) => html`<li class="row" style="justify-content:space-between;padding:.25rem 0">
          <span>${who(x)} ${x.deck_name ? html`<small class="muted">${x.deck_name}</small>` : ''} ${x.dropped ? statusPill('retired', 'Dropped') : ''}</span>
          ${isAdmin() && !x.dropped ? html`<button class="small" data-drop="${x.user_id}">Remove</button>` : ''}</li>`)}</ul>
        ${state.user && e.status !== 'finished' ? html`<form id="join" class="row">
          <select name="deck_id" style="flex:1;min-width:180px"><option value="">Deck — decide later</option>${myDecks.map((dk) => html`<option value="${dk.id}" ${entered?.deck_id === dk.id ? 'selected' : ''}>${dk.name}</option>`)}</select>
          <button class="${entered ? '' : 'primary'}" type="submit">${entered ? 'Update deck' : 'Join event'}</button>
          ${entered ? html`<button type="button" id="leave" class="danger">Leave</button>` : ''}</form>` : ''}
      </section>
    </div>`);
  hydrate();

  wirePods(main);
  if ($('#champion-form')) onSubmit($('#champion-form'), async (x) => { await api('PUT', '/events/' + e.id, { winner_id: x.winner_id || null, winner_note: x.winner_note }); toast(x.winner_id ? 'Champion declared' : 'Champion cleared'); route(); });
  if ($('#join')) onSubmit($('#join'), async (x) => { await api('POST', `/events/${e.id}/entrants`, x); toast(entered ? 'Deck updated' : "You're in"); route(); });
  $('#leave')?.addEventListener('click', async () => { await api('DELETE', `/events/${e.id}/entrants/${state.user.id}`); toast('You left the event'); route(); });
  for (const b of $$('[data-drop]')) b.onclick = async () => { await api('DELETE', `/events/${e.id}/entrants/${b.dataset.drop}`); route(); };
  if ($('#round-form')) onSubmit($('#round-form'), async (x) => { const r = await api('POST', `/events/${e.id}/rounds`, x); toast(`Round ${r.round_no} pods made`); route(); });
  $('#undo-round')?.addEventListener('click', async () => { if (!confirm(`Remove round ${lastRound.round_no}? Reported games stay logged.`)) return; await api('DELETE', '/rounds/' + lastRound.id); route(); });
  $('#ev-status')?.addEventListener('change', async (ev) => { await api('PUT', '/events/' + e.id, { status: ev.target.value }); toast('Status updated'); route(); });
  $('#del-ev')?.addEventListener('click', async () => { if (!confirm('Delete this event and its pods? Games stay logged.')) return; await api('DELETE', '/events/' + e.id); location.hash = '#/events'; });
};

function podForms(p, { asPanels = false } = {}) {
  const wrap = asPanels ? 'panel' : '';
  return html`<details class="${wrap}" style="margin-top:.5rem"><summary>${p.table_link ? 'Change table link' : state.playgroup?.enabled ? 'Use a different table' : 'Set up the table'}</summary>
      <p style="margin:.6rem 0"><a class="btn small" href="${PLAYGROUP_NEW}" target="_blank" rel="noopener">Create a game on Playgroup</a></p>
      <form data-link="${p.id}" class="row"><label class="sr" for="tl-${p.id}" style="position:absolute;left:-999px">Lobby link</label>
        <input id="tl-${p.id}" name="table_link" type="url" required placeholder="Paste the lobby link" value="${p.table_link}" style="flex:1;min-width:180px"><button class="small" type="submit">Save</button><p class="form-error"></p></form>
    </details>
    <details class="${wrap}" style="margin-top:.5rem"><summary>Report result</summary>
      <form data-result="${p.id}" style="margin-top:.6rem">
        ${p.players.map((x) => html`<label style="font-weight:400;display:flex;gap:.5rem;align-items:center"><input type="radio" name="winner_id" value="${x.user_id}"> ${x.display_name} won</label>`)}
        <label style="font-weight:400;display:flex;gap:.5rem;align-items:center"><input type="radio" name="winner_id" value=""> Nobody won</label>
        <div class="fields" style="margin-top:.5rem"><div class="field"><input type="number" name="duration_min" placeholder="Minutes played" min="1" aria-label="Minutes played"></div>
        <div class="field"><input name="notes" placeholder="Anything worth remembering?" aria-label="Notes"></div></div>
        <button class="small primary" type="submit">Report result</button><p class="form-error"></p>
      </form></details>`;
}

const podStatus = (p, closed) => p.game_id
  ? html`<a href="#/game/${p.game_id}" class="pill ${p.game_status}">${p.game_status === 'confirmed' ? (p.winner_name ? p.winner_name + ' won' : 'Played') : p.game_status === 'pending' ? 'Awaiting confirmation' : 'Disputed'}</a>`
  : closed ? html`<span class="pill finished">Not played</span>` : p.table_link ? html`<span class="pill running">Table open</span>` : html`<span class="pill pending">No table yet</span>`;

// A pod as a binder pocket: seats in turn order with each commander's art
function podCard(p, closed = false) {
  const member = p.players.some((x) => isMe(x.user_id));
  const can = (member && !closed) || isAdmin();
  return html`<div class="pod ${member ? 'mine' : ''}">
    <div class="pod-head"><b>Pod ${p.pod_no}${member ? ' · you' : ''}</b>${podStatus(p, closed)}</div>
    <ul class="pod-players">${p.players.map((x) => html`<li class="${p.winner_id === x.user_id ? 'winner' : ''}">
      <span class="seat" title="Turn order">${x.seat}</span><span class="thumb" ${x.commander ? raw(`data-art="${esc(x.commander)}"`) : ''}></span>
      <span><b><a href="#/player/${x.user_id}" style="color:inherit;text-decoration:none">${x.display_name}</a></b><br><small>${x.commander || 'No deck chosen'}</small> ${flagChip(x.flags, true)}</span></li>`)}</ul>
    ${!p.game_id && p.table_link ? html`<a class="btn small primary" href="${p.table_link}" target="_blank" rel="noopener">Join table</a>` : ''}
    ${!p.game_id && !p.table_link && can && state.playgroup?.enabled ? html`<button type="button" class="small primary" data-pg-lobby="${p.id}">Start game on Playgroup</button>` : ''}
    ${!p.game_id && can ? podForms(p) : ''}
  </div>`;
}

// Your pod, big: four sleeved cards in turn order plus everything you need to play it
function myPodBlock(pod, eventId, myDecks, closed = false) {
  const me = pod.players.find((x) => isMe(x.user_id));
  return html`<div class="sleeves">${pod.players.map((x) => sleeve(x, { seat: x.seat, me: isMe(x.user_id) }))}</div>
    <div class="row" style="margin-top:1.2rem">
      ${pod.game_id ? html`<a class="btn" href="#/game/${pod.game_id}">See the result</a>`
        : pod.table_link ? html`<a class="btn primary" href="${pod.table_link}" target="_blank" rel="noopener">Join table on Playgroup</a>`
        : state.playgroup?.enabled && !closed ? html`<button type="button" class="primary" data-pg-lobby="${pod.id}">Start game on Playgroup</button>`
        : html`<a class="btn primary" href="${PLAYGROUP_NEW}" target="_blank" rel="noopener">Create a table on Playgroup</a>`}
      ${me?.deck_id ? html`<button type="button" data-copy-deck="${me.deck_id}">Copy my deck for Playgroup</button>` : ''}
      ${podStatus(pod, closed)}
    </div>
    ${!pod.game_id && !closed ? html`<div class="grid halves" style="margin-top:1rem;gap:1rem;align-items:start">${podForms(pod, { asPanels: true })}</div>` : ''}
    ${eventId && myDecks.length && !pod.game_id && !closed ? html`<form class="row" data-deck-event="${eventId}" style="margin-top:1rem">
      <label for="bring-${eventId}" style="margin:0">Deck you're bringing</label>
      <select id="bring-${eventId}" name="deck_id" style="width:auto;min-width:220px">${myDecks.map((d) => html`<option value="${d.id}" ${me?.deck_id === d.id ? 'selected' : ''}>${d.name} (${d.commander})</option>`)}</select>
      <button class="small" type="submit">Save</button><p class="form-error"></p></form>` : ''}
    ${!myDecks.length && state.user && !pod.game_id ? html`<p style="margin-top:1rem"><a href="#/decks/new">Add a deck</a> so your sleeve shows what you're bringing.</p>` : ''}`;
}

async function deckAsText(id) {
  const d = await api('GET', '/decks/' + id);
  const v = d.version, cmds = [v.commander, v.partner].filter(Boolean);
  const merged = new Map();
  for (const c of v.cards) { const k = normName(c.name); if (cmds.some((n) => normName(n) === k)) continue; const m = merged.get(k); if (m) m.qty += c.qty; else merged.set(k, { ...c }); }
  return [...cmds.map((c) => `1 ${c}`), ...[...merged.values()].map((c) => `${c.qty} ${c.name}`)].join('\n');
}

// ---------- weekly / fortnightly pods
const rangeFmt = (a, b) => {
  const A = new Date(a + 'T12:00:00Z'), B = new Date(b + 'T12:00:00Z');
  const d = (x, o) => x.toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
  return A.getUTCMonth() === B.getUTCMonth() ? `${d(A, { day: 'numeric' })}–${d(B, { day: 'numeric', month: 'short' })}` : `${d(A, { day: 'numeric', month: 'short' })} – ${d(B, { day: 'numeric', month: 'short' })}`;
};
const cycleWord = (s) => (+s.cycle_length_days === 14 ? 'fortnight' : 'week');

function podsGrid(detail, closed) {
  const mineFirst = (pods) => [...pods].sort((a, b) => (b.players.some((x) => isMe(x.user_id)) ? 1 : 0) - (a.players.some((x) => isMe(x.user_id)) ? 1 : 0) || a.pod_no - b.pod_no);
  const byes = detail.cycle?.byes || [];
  return html`${detail.rounds.map((r) => html`
    ${detail.rounds.length > 1 ? html`<h2>Round ${r.round_no}</h2>` : ''}
    <div class="pod-grid">${mineFirst(r.pods).map((p) => podCard(p, closed))}</div>
    ${byes.filter((b) => b.round_no === r.round_no).length ? html`<p class="muted">Sitting out${detail.rounds.length > 1 ? ' this round' : ''}: ${byes.filter((b) => b.round_no === r.round_no).map((b) => b.display_name).join(', ')}</p>` : ''}`)}`;
}

pages.pods = async () => {
  const [c, myDecks] = await Promise.all([api('GET', '/cycles'), state.user ? api('GET', `/decks?user_id=${state.user.id}&status=current`) : []]);
  const s = c.settings, word = cycleWord(s), cur = c.current, next = c.next;
  const detail = cur.detail;
  const myPod = detail?.rounds.flatMap((r) => r.pods).find((p) => p.players.some((x) => isMe(x.user_id)));
  const played = detail ? detail.rounds.flatMap((r) => r.pods).filter((p) => p.game_id).length : 0;
  const total = detail ? detail.rounds.flatMap((r) => r.pods).length : 0;
  const me = c.me;
  const availability = (w, out, label) => html`<div class="row" style="justify-content:space-between">
      <span><b>${label}</b> ${rangeFmt(w.starts_on, w.ends_on)}<br><small class="muted">${plural(w.in_count, 'player')} in${w.out?.length ? `, ${w.out.length} sitting out` : ''}</small></span>
      ${me?.in_rotation ? html`<button class="${out ? 'primary' : ''}" data-avail="${w.starts_on}" data-to="${out ? '1' : '0'}">${out ? "I'm in after all" : 'Sit this one out'}</button>` : ''}
    </div>${me?.in_rotation ? html`<p style="margin:.4rem 0 0"><small>${out ? "You're sitting this one out." : "You're in."}</small></p>` : ''}`;
  main.innerHTML = String(html`
    <div class="head-row"><div>
      <h1>${c.upcoming ? 'First pods' : `This ${word}'s pods`}</h1>
      <p class="muted" style="margin:0">${rangeFmt(cur.starts_on, cur.ends_on)}, ${c.upcoming ? `starts ${dateFmt(cur.starts_on)}` : `${plural(cur.days_left, 'day')} left`}. Four-player free-for-all${s.rounds_per_cycle > 1 ? `, ${s.rounds_per_cycle} pods each` : ''}.</p>
    </div>${detail ? html`<span class="muted">${played} of ${total} pods played</span>` : ''}</div>

    ${me && !me.in_rotation ? html`<div class="panel alert section"><p style="margin:0">You're not in the weekly pods. <a href="#/me">Turn it on in your profile</a> to be included.</p></div>` : ''}

    <div class="grid two">
      <section>
        ${detail ? html`
          ${myPod ? html`<h2>Your table · pod ${myPod.pod_no}</h2>
            <p class="muted">Seat number is turn order. ${myPod.table_link || myPod.game_id ? '' : state.playgroup?.enabled ? 'Whoever is free first: start the game on Playgroup and everyone in the pod gets the link.' : 'Whoever is free first: create a Playgroup table and paste the link in.'}</p>
            ${myPodBlock(myPod, detail.event.id, myDecks, cur.cycle?.status === 'closed')}
            <h2 style="margin-top:2.2rem">All pods</h2>` : ''}
          ${podsGrid(detail, cur.cycle?.status === 'closed')}`
        : html`<div class="panel"><p>${c.upcoming ? `Pods for the first ${word} haven't been made yet.` : `Pods for this ${word} haven't been made yet.`}
            ${s.auto_generate ? html`They're made automatically on the morning of ${dateFmt(cur.starts_on)}${c.upcoming ? '' : ' — or an organiser can make them now'}.` : 'An organiser will make them.'}</p>
            <p class="muted" style="margin:0">${plural(cur.in_count, 'player')} ${cur.in_count === 1 ? 'is' : 'are'} in so far.</p></div>`}
      </section>
      <aside class="stack">
        <div class="panel"><h3>Who's playing</h3>
          ${!detail && !next.same_as_current ? html`${availability(cur, me?.out_current, 'This ' + word)}<hr style="border:0;border-top:1px solid var(--line);margin:1rem 0">` : ''}
          ${availability(next, me?.out_next, next.same_as_current ? 'First ' + word : 'Next ' + word)}
          ${!state.user ? html`<p><a href="#/login">Log in</a> to say whether you're playing.</p>` : ''}
        </div>
        ${isAdmin() ? organiserPodsPanel(c) : ''}
      </aside>
    </div>

    ${c.history.length ? html`<section class="section" style="margin-top:2rem"><h2>Recent ${word}s</h2><div class="panel table-wrap"><table>
      <thead><tr><th>Dates</th><th class="num">Pods played</th><th>Status</th><th></th></tr></thead><tbody>
      ${c.history.map((h) => html`<tr><td>${rangeFmt(h.starts_on, h.ends_on)}</td><td class="num">${h.played} of ${h.pods}</td>
        <td>${h.status === 'closed' ? statusPill('finished', 'Finished') : h.starts_on > c.today ? statusPill('open', 'Coming up') : statusPill('running', 'On now')}</td>
        <td>${h.event_id ? html`<a class="btn small" href="#/event/${h.event_id}">Open</a>` : ''}</td></tr>`)}
      </tbody></table></div></section>` : ''}`);
  hydrate();
  wirePods(main);
  for (const b of $$('[data-avail]')) b.onclick = async () => {
    await api('PUT', '/cycles/availability', { starts_on: b.dataset.avail, available: b.dataset.to === '1' });
    toast(b.dataset.to === '1' ? "You're in" : "You're sitting this one out"); route();
  };
  if (isAdmin()) wireOrganiserPods(c);
};

function organiserPodsPanel(c) {
  const s = c.settings, cur = c.current, next = c.next;
  const anyPlayed = cur.detail?.rounds.some((r) => r.pods.some((p) => p.game_id));
  return html`<form class="panel" id="cycle-settings"><h3>Organiser</h3>
    <div class="field"><label>Cycle length</label><select name="cycle_length_days"><option value="7" ${s.cycle_length_days === 7 ? 'selected' : ''}>Weekly</option><option value="14" ${s.cycle_length_days === 14 ? 'selected' : ''}>Fortnightly</option></select></div>
    <div class="field"><label>First cycle starts</label><input type="date" name="cycle_anchor" value="${s.cycle_anchor}" required>
      <small class="muted">Set the length and start date once. Changing them mid-season can make a new cycle overlap the current one.</small></div>
    <div class="field"><label>Pods per player each cycle</label><select name="rounds_per_cycle">${[1, 2, 3].map((n) => html`<option ${s.rounds_per_cycle === n ? 'selected' : ''}>${n}</option>`)}</select></div>
    <div class="field"><label>When numbers don't divide by four</label><select name="pod_mode">
      <option value="fill" ${s.pod_mode === 'fill' ? 'selected' : ''}>Everyone plays — use pods of 3</option>
      <option value="byes" ${s.pod_mode === 'byes' ? 'selected' : ''}>Only 4-player pods — extras sit out in turn</option></select></div>
    <div class="field"><label>Pairing</label><select name="pairing">
      <option value="mix" ${s.pairing === 'mix' ? 'selected' : ''}>Mix up opponents</option>
      <option value="level" ${s.pairing === 'level' ? 'selected' : ''}>Levelled — similar ratings together</option>
      <option value="swiss" ${s.pairing === 'swiss' ? 'selected' : ''}>Swiss — similar season points together</option>
      <option value="balanced" ${s.pairing === 'balanced' ? 'selected' : ''}>Balanced — spread strong players out</option></select>
      <small class="muted">All of these also avoid recent repeat opponents. Ratings are ELO and carry across seasons.</small></div>
    <div class="field"><label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" name="auto_generate" ${s.auto_generate ? 'checked' : ''}> Make pods automatically on the first day</label></div>
    <p class="form-error"></p>
    <button type="submit">Save settings</button>
    <hr style="border:0;border-top:1px solid var(--line);margin:1.2rem 0">
    <div class="stack">
      <button type="button" id="preview" data-start="${cur.detail ? next.starts_on : cur.starts_on}">Preview ${cur.detail ? 'next' : 'this'} cycle's pods</button>
      ${cur.detail ? (next.same_as_current ? '' : html`<button type="button" id="gen-next" data-start="${next.starts_on}">Make next cycle's pods early</button>`)
        : html`<button type="button" class="primary" id="gen-now" data-start="${cur.starts_on}">Make pods now</button>`}
      ${cur.detail ? html`<button type="button" id="remake" class="danger" data-start="${cur.starts_on}" ${anyPlayed ? 'disabled' : ''}>Remake this cycle's pods</button>
        ${anyPlayed ? html`<small class="muted">Can't remake: a result is already in.</small>` : html`<small class="muted">Use this if someone dropped out. Table links are lost.</small>`}` : ''}
      ${c.discord ? html`<small class="muted">New pods are posted to Discord.</small>` : html`<small class="muted">Add a DISCORD_WEBHOOK_URL secret to post pods to Discord.</small>`}
    </div>
    <div id="preview-out"></div>
  </form>`;
}

function wireOrganiserPods(c) {
  onSubmit($('#cycle-settings'), async (f) => {
    await api('PUT', '/cycles/settings', { ...f, auto_generate: !!f.auto_generate });
    toast('Settings saved'); route();
  });
  $('#preview').onclick = async (e) => {
    const out = $('#preview-out'); out.innerHTML = '<p class="muted">Working it out…</p>';
    try {
      const p = await api('POST', '/cycles/preview', { starts_on: e.target.dataset.start });
      out.innerHTML = String(html`<h3 style="margin-top:1rem">Preview: ${rangeFmt(p.starts_on, p.ends_on)}</h3>
        ${p.rounds[0].pods.length ? p.rounds.map((r, i) => html`${p.rounds.length > 1 ? html`<p><b>Round ${i + 1}</b></p>` : ''}
          <ol style="padding-left:1.2rem">${r.pods.map((pod) => html`<li>${pod.map((x) => x.display_name).join(', ')}</li>`)}</ol>
          ${r.byes.length ? html`<p class="muted">Sitting out: ${r.byes.map((x) => x.display_name).join(', ')}</p>` : ''}`)
          : html`<p class="form-error">Only ${p.players} in — need at least 3.</p>`}
        <small class="muted">This is one possible draw — making the pods draws again.</small>`);
    } catch (x) { out.innerHTML = `<p class="form-error">${esc(x.message)}</p>`; }
  };
  const gen = async (btn, replace) => {
    btn.disabled = true;
    try { await api('POST', '/cycles/generate', { starts_on: btn.dataset.start, replace }); toast('Pods made'); route(); }
    catch (x) { toast(x.message, true); btn.disabled = false; }
  };
  $('#gen-now')?.addEventListener('click', (e) => gen(e.target, false));
  $('#gen-next')?.addEventListener('click', (e) => { if (confirm('Make next cycle\'s pods now? Anyone who marks themselves out after this won\'t be removed automatically.')) gen(e.target, false); });
  $('#remake')?.addEventListener('click', (e) => { if (confirm('Throw away these pods and draw new ones? Table links already pasted will be lost.')) gen(e.target, true); });
}

// Table-link and result forms on pod cards (used by the Pods page and cycle event pages)
function wirePods(root) {
  for (const b of $$('[data-pg-lobby]', root)) b.onclick = async () => {
    const tab = window.open('', '_blank');   // open now, so pop-up blockers allow it
    b.disabled = true; b.textContent = 'Starting the table…';
    try {
      const r = await api('POST', `/pods/${b.dataset.pgLobby}/playgroup`, {});
      if (tab) tab.location = r.url; else location.href = r.url;
      toast(r.existing ? 'Someone already started this table, opening it' : 'Table started. Everyone in the pod can join from here'); route();
    } catch (e) { tab?.close(); toast(e.message, true); b.disabled = false; b.textContent = 'Start game on Playgroup'; }
  };
  for (const f of $$('form[data-deck-event]', root)) onSubmit(f, async (x) => { await api('PUT', `/events/${f.dataset.deckEvent}/deck`, { deck_id: x.deck_id || null }); toast('Deck saved'); route(); });
  for (const b of $$('[data-copy-deck]', root)) b.onclick = async () => copyText(await deckAsText(b.dataset.copyDeck), 'Decklist copied — paste it into Playgroup');
  for (const f of $$('form[data-link]', root)) onSubmit(f, async (x) => { await api('PUT', '/pods/' + f.dataset.link, x); toast('Table link saved'); route(); });
  for (const f of $$('form[data-result]', root)) onSubmit(f, async (x) => {
    if (x.winner_id === undefined) throw new Error('Choose who won');
    await api('POST', `/pods/${f.dataset.result}/result`, { ...x, winner_id: x.winner_id || null });
    toast('Result reported — another player in the pod needs to confirm it'); route();
  });
}

pages.cycleEvent = async (d) => {
  const c = d.cycle, closed = c?.status === 'closed';
  main.innerHTML = String(html`<div class="head-row"><div><h1>${d.event.name}</h1>
      <div class="row">${statusPill(closed ? 'finished' : 'running', closed ? 'Finished' : 'On now')}<a href="#/pods">All pods</a></div></div></div>
    <div class="grid two"><section>${podsGrid(d, closed)}</section>
    <section class="panel" style="align-self:start"><h2>Results</h2>${d.standings.some((s) => s.played) ? html`<table><thead><tr><th>Player</th><th class="num">Played</th><th class="num">Wins</th></tr></thead><tbody>
      ${d.standings.filter((s) => s.played).map((s) => html`<tr><td>${s.display_name}</td><td class="num">${s.played}</td><td class="num">${s.wins}</td></tr>`)}</tbody></table>` : html`<p class="muted">No confirmed results yet.</p>`}</section></div>`);
  hydrate(); wirePods(main);
};

// ---------- bans
pages.bans = async () => {
  const [b, users] = await Promise.all([api('GET', '/bans'), api('GET', '/users')]);
  const label = { ban: 'Banned', unban: 'Unbanned', pick: 'Picked' };
  const catLabel = { starting: 'Starting list', progressive: 'Monthly ban', 'winrate-unban': 'Win-rate unban', 'lowest-pick': 'Lowest win-rate pick' };
  main.innerHTML = String(html`<div class="head-row"><h1>Ban list</h1></div>
    <p class="muted">Normal Commander rules apply, but the official ban list doesn't. Ante, Conspiracy and culturally offensive cards start banned. Each month the lowest-win-rate player bans two cards (not basics). Every three months the top player unbans one and the bottom player adds one card from an opened set to their pool.</p>
    <div class="grid two">
      <section><h2>Banned now (${b.banned.length})</h2>
        <div class="tabs"><button aria-selected="true" data-view="list">List</button><button aria-selected="false" data-view="img">Images</button></div>
        <div id="ban-cards"></div>
        <h2 style="margin-top:2rem">History</h2>
        <div class="panel table-wrap"><table><thead><tr><th>Month</th><th>Card</th><th>Change</th><th>Chosen by</th>${isAdmin() ? html`<th></th>` : ''}</tr></thead><tbody>
          ${b.history.map((h) => html`<tr><td>${monthFmt(h.month)}</td><td>${cardLink(h.card_name)}${h.reason ? html`<br><small>${h.reason}</small>` : ''}</td>
            <td>${label[h.action]}${h.action === 'pick' && h.for_user_name ? ' for ' + h.for_user_name : ''}<br><small>${catLabel[h.category] || h.category}</small></td>
            <td>${h.chosen_by_name || html`<span class="muted">—</span>`}</td>${isAdmin() ? html`<td><button class="small danger" data-del="${h.id}">Remove</button></td>` : ''}</tr>`)}
        </tbody></table></div>
      </section>
      ${isAdmin() ? html`<form class="panel" id="ban-form" style="align-self:start"><h2>Record a change</h2>
        <div class="field"><label>Card name</label><input name="card_name" required list="banned-names"><datalist id="banned-names">${b.banned.map((n) => html`<option value="${n}">`)}</datalist></div>
        <div class="field"><label>Change</label><select name="action"><option value="ban">Ban</option><option value="unban">Unban</option><option value="pick">Add to a player's pool</option></select></div>
        <div class="field"><label>Type</label><select name="category">${Object.entries(catLabel).filter(([k]) => k !== 'starting').map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>
        <div class="field"><label>Chosen by</label><select name="chosen_by"><option value="">—</option>${users.map((u) => html`<option value="${u.id}" ${state.dash?.lowest?.id === u.id ? 'selected' : ''}>${u.display_name} (${pct(u.winrate)})</option>`)}</select></div>
        <div class="field" id="for-user" hidden><label>Whose pool?</label><select name="for_user"><option value="">—</option>${users.map((u) => html`<option value="${u.id}">${u.display_name}</option>`)}</select></div>
        <div class="field"><label>Month</label><input type="month" name="month" value="${today().slice(0, 7)}"></div>
        <div class="field"><label>Reason <span class="hint">— optional</span></label><input name="reason"></div>
        <p class="form-error"></p><button class="primary" type="submit">Record</button></form>` : ''}
    </div>`);
  const render = (mode) => {
    $('#ban-cards').innerHTML = String(mode === 'img' ? html`<div class="cards">${b.banned.map((n) => html`<div class="cardimg" data-name="${n}"><div class="fallback">${n}</div></div>`)}</div>`
      : html`<ul class="card-list">${b.banned.map((n) => html`<li>${cardLink(n)}</li>`)}</ul>`);
    hydrate($('#ban-cards'));
  };
  render('list');
  for (const x of $$('[data-view]')) x.onclick = () => { for (const y of $$('[data-view]')) y.setAttribute('aria-selected', y === x); render(x.dataset.view); };
  for (const x of $$('[data-del]')) x.onclick = async () => { if (!confirm('Remove this entry from the history?')) return; await api('DELETE', '/bans/' + x.dataset.del); route(); };
  const f = $('#ban-form');
  if (f) {
    const act = $('[name=action]', f), cat = $('[name=category]', f);
    act.onchange = () => { $('#for-user').hidden = act.value !== 'pick'; cat.value = act.value === 'pick' ? 'lowest-pick' : act.value === 'unban' ? 'winrate-unban' : 'progressive'; };
    onSubmit(f, async (x) => { await api('POST', '/bans', x); toast('Recorded'); route(); });
  }
};

// ---------- sets
pages.sets = async (_, q) => {
  const sets = await api('GET', '/sets');
  const showAll = q.get('all') === '1';
  const shown = showAll ? sets : sets.filter((s) => s.league_block);
  const edit = isAdmin();
  main.innerHTML = String(html`<div class="head-row"><h1>Sets</h1><a href="#/sets${showAll ? '' : '?all=1'}">${showAll ? 'Only scheduled sets' : `Show all ${sets.length} sets`}</a></div>
    <p class="muted">Each player opens half a box of every set as it's released into the league. Booster counts come from the progression spreadsheet.</p>
    <div class="panel table-wrap"><table><thead><tr><th>Set</th><th>Code</th><th>Originally released</th><th class="num">Boosters</th><th>League block</th><th>Opens</th><th>Open now</th>${edit ? html`<th></th>` : ''}</tr></thead><tbody>
      ${shown.map((s) => edit ? html`<tr data-code="${s.code}"><td><b>${s.name}</b><br><small>${s.notes || ''}</small></td><td>${s.code}</td><td>${dateFmt(s.release_date)}</td>
          <td><input name="boosters" type="number" value="${s.boosters ?? ''}" style="width:5rem"></td>
          <td><input name="league_block" value="${s.league_block || ''}" style="width:8rem"></td>
          <td><input name="league_release" type="month" value="${s.league_release || ''}" style="width:10rem"></td>
          <td><input type="checkbox" name="released" ${s.released ? 'checked' : ''} aria-label="Open ${s.name}"></td><td><button class="small" data-save="${s.code}">Save</button></td></tr>`
        : html`<tr><td><b>${s.name}</b><br><small>${s.notes || ''}</small></td><td>${s.code}</td><td>${dateFmt(s.release_date)}</td><td class="num">${s.boosters ?? '–'}</td>
          <td>${s.league_block || html`<span class="muted">—</span>`}</td><td>${monthFmt(s.league_release)}</td><td>${s.released ? statusPill('verified', 'Open') : ''}</td></tr>`)}
    </tbody></table></div>`);
  for (const b of $$('[data-save]')) b.onclick = async () => {
    const tr = b.closest('tr'); const v = (n) => $(`[name=${n}]`, tr);
    await api('PUT', '/sets/' + b.dataset.save, { boosters: v('boosters').value, league_block: v('league_block').value, league_release: v('league_release').value, released: v('released').checked });
    toast(`${b.dataset.save} saved`);
  };
};

// ---------- organiser
// ---------- organiser console
const CONSOLE_TABS = [['todo', 'To do'], ['pods', 'Pods & games'], ['events', 'Events'], ['seasons', 'Seasons'], ['releases', 'Releases'], ['bans', 'Bans'], ['players', 'Players'], ['playgroup', 'Playgroup'], ['activity', 'Activity']];

pages.admin = async (_, q) => {
  if (!isAdmin()) { main.innerHTML = String(empty('Organisers only.')); return; }
  const tab = CONSOLE_TABS.some(([k]) => k === q.get('tab')) ? q.get('tab') : 'todo';
  const con = await api('GET', '/admin/console');
  const todo = con.pools.length + con.games.length + con.pods.length + con.flagged.length;
  const body = await consoleTab[tab](con);
  main.innerHTML = String(html`
    <div class="head-row"><h1>Organiser console</h1>
      <span class="muted">${plural(con.counts.players, 'player')}, ${plural(con.counts.sets_open, 'set')} open, ${plural(con.counts.events, 'event')} running</span></div>
    <div class="tabs" role="tablist">${CONSOLE_TABS.map(([k, l]) => html`<button role="tab" aria-selected="${k === tab}" data-ctab="${k}">${l}${k === 'todo' && todo ? html`<span class="badge-count">${todo}</span>` : ''}</button>`)}</div>
    <div id="console-body">${body.markup}</div>`);
  for (const b of $$('[data-ctab]')) b.onclick = () => (location.hash = '#/admin?tab=' + b.dataset.ctab);
  hydrate();
  await body.wire?.();
};

const consoleTab = {
  // Everything waiting on an organiser
  async todo(con) {
    const winnerSelect = (players, selected = null) => html`<select name="winner_id" style="width:auto;min-width:160px" aria-label="Winner">
      <option value="" ${selected === null ? '' : ''}>Choose the winner…</option>
      ${players.map((x) => html`<option value="${x.user_id}" ${selected === x.user_id ? 'selected' : ''}>${x.display_name}</option>`)}
      <option value="none">Nobody won (draw)</option></select>`;
    return {
      markup: html`
        <section class="section"><h2>Pods waiting for a result (${con.pods.length})</h2>
          ${con.pods.length ? html`<div class="panel table-wrap"><table><tbody>${con.pods.map((p) => html`<tr>
            <td><a href="#/event/${p.event_id}"><b>${p.event_name}</b></a><br><small>${p.kind === 'cycle' ? '' : `Round ${p.round_no}, `}pod ${p.pod_no}</small></td>
            <td>${p.players.map((x) => x.display_name).join(', ')}</td>
            <td><form class="row" data-declare-pod="${p.id}">${winnerSelect(p.players)}<button class="small primary" type="submit">Declare winner</button><p class="form-error"></p></form></td></tr>`)}
          </tbody></table></div>` : empty('Every pod has a result.')}
          <p><small>A winner you declare counts straight away. No confirmation needed.</small></p></section>

        <section class="section"><h2>Results to confirm (${con.games.length})</h2>
          ${con.games.length ? html`<div class="panel table-wrap"><table><tbody>${con.games.map((g) => html`<tr>
            <td>${dateFmt(g.played_on)}<br>${statusPill(g.status)}</td>
            <td>${g.players.map((x) => html`<span style="${x.confirmed === -1 ? 'color:var(--loss)' : ''}">${x.display_name}${x.confirmed === 1 ? ' ✓' : x.confirmed === -1 ? ' (disputes)' : ''}</span>`).reduce((a, x, i) => html`${a}${i ? ', ' : ''}${x}`, '')}
              ${g.event_name ? html`<br><small>${g.event_name}</small>` : ''}</td>
            <td><form class="row" data-confirm-game="${g.id}">${winnerSelect(g.players, g.winner_id)}<button class="small primary" type="submit">Confirm</button>
              <a class="btn small" href="#/game/${g.id}">Open</a><p class="form-error"></p></form></td></tr>`)}
          </tbody></table></div>` : empty('No results waiting.')}</section>

        <section class="section"><h2>Decks with problems (${con.flagged.length})</h2>
          ${con.flagged.length ? html`<div class="panel table-wrap"><table><tbody>${con.flagged.map((dk) => html`<tr>
            <td>${dk.display_name}</td><td><a href="#/deck/${dk.id}"><b>${dk.name}</b></a><br><small>${dk.commander}</small></td>
            <td>${flagChip(dk.flags)}<br><small class="muted">${[...(dk.flags.banned_names || []).map((n) => n + ' (banned)'), ...(dk.flags.missing_names || [])].slice(0, 6).join(', ')}${(dk.flags.missing + dk.flags.banned) > 6 ? '…' : ''}</small></td></tr>`)}</tbody></table></div>`
            : empty('Every current deck is legal against its owner\'s verified pool and the ban list.')}
          ${con.unchecked ? html`<p><small class="muted">${plural(con.unchecked, 'deck')} still being checked. Reload in a moment.</small></p>` : ''}</section>

        <section class="section"><h2>Pools to verify (${con.pools.length})</h2>
          ${con.pools.length ? html`<form id="pool-many">
            <div class="row" style="margin-bottom:.6rem">
              <button type="button" class="small" id="pick-passed">Tick the ${plural(con.pools.filter((p) => p.check?.passed).length, 'pool')} that passed the card check</button>
              <button type="button" class="small" id="pick-none">Untick all</button>
            </div>
            <div class="panel table-wrap"><table>
            <thead><tr><th><input type="checkbox" id="pick-all" aria-label="Tick every pool"></th><th>Player</th><th>Set</th><th>Card check</th><th>Submitted</th><th></th></tr></thead>
            <tbody>${con.pools.map((p) => html`<tr>
            <td><input type="checkbox" name="pool" value="${p.id}" aria-label="${p.display_name}, ${p.set_name}"></td>
            <td>${p.display_name}</td><td><b>${p.set_name}</b><br><small>${plural(p.card_count, 'card')}, ${p.boosters} boosters</small>${p.others_for_set ? html`<br><small class="form-error">Already has ${plural(p.others_for_set, 'submission')} for this set</small>` : ''}</td>
            <td>${!p.check ? html`<span class="pill">Not checked</span>` : p.check.passed ? html`<span class="pill verified">All cards in ${p.set_code}</span>` : p.check.unchecked ? html`<span class="pill pending">No Scryfall list, check by eye</span>` : html`<span class="pill rejected">${plural(p.check.not_found, 'card')} not in ${p.set_code}</span>`}</td>
            <td>${dateFmt(p.created_at)}</td><td><a class="btn small" href="#/pool/${p.id}">Review</a></td></tr>`)}</tbody></table></div>
            <div class="row" style="margin-top:.8rem">
              <input name="admin_note" placeholder="Note to players (optional)" aria-label="Note to players" style="flex:1;min-width:200px">
              <button class="primary" type="submit" data-many="verified" id="verify-many" disabled>Verify ticked</button>
              <button class="danger" type="submit" data-many="rejected" id="reject-many" disabled>Reject ticked</button>
            </div><p class="form-error"></p></form>` : empty('All caught up.')}</section>`,
      wire() {
        const many = $('#pool-many');
        if (many) {
          const boxes = $$('input[name=pool]', many);
          const sync = () => {
            const n = boxes.filter((b) => b.checked).length;
            $('#verify-many').disabled = $('#reject-many').disabled = !n;
            $('#verify-many').textContent = n ? `Verify ${plural(n, 'pool')}` : 'Verify ticked';
            $('#reject-many').textContent = n ? `Reject ${plural(n, 'pool')}` : 'Reject ticked';
            $('#pick-all').checked = n === boxes.length;
          };
          for (const b of boxes) b.onchange = sync;
          $('#pick-all').onchange = (e) => { for (const b of boxes) b.checked = e.target.checked; sync(); };
          const passed = new Set(con.pools.filter((p) => p.check?.passed).map((p) => String(p.id)));
          $('#pick-passed').onclick = () => { for (const b of boxes) b.checked = passed.has(b.value); sync(); };
          $('#pick-none').onclick = () => { for (const b of boxes) b.checked = false; sync(); };
          let status = 'verified';
          for (const b of $$('[data-many]', many)) b.onclick = () => (status = b.dataset.many);
          onSubmit(many, async (x) => {
            const ids = boxes.filter((b) => b.checked).map((b) => +b.value);
            if (!ids.length) throw new Error('Tick at least one pool');
            if (status === 'rejected' && !confirm(`Reject ${plural(ids.length, 'pool')}?`)) return;
            await api('POST', '/pool/review-many', { ids, status, admin_note: x.admin_note });
            toast(`${plural(ids.length, 'pool')} ${status}`); route();
          });
        }
        for (const f of $$('form[data-declare-pod]')) onSubmit(f, async (x) => {
          if (!x.winner_id) throw new Error('Choose the winner first');
          await api('POST', `/pods/${f.dataset.declarePod}/result`, { winner_id: x.winner_id === 'none' ? null : x.winner_id });
          toast('Winner declared'); route();
        });
        for (const f of $$('form[data-confirm-game]')) onSubmit(f, async (x) => {
          if (!x.winner_id) throw new Error('Choose the winner first');
          await api('PUT', `/games/${f.dataset.confirmGame}`, { winner_id: x.winner_id === 'none' ? null : x.winner_id, status: 'confirmed' });
          toast('Result confirmed'); route();
        });
      },
    };
  },

  // Weekly/fortnightly pod set-up, plus logging a game directly
  async pods() {
    const [c, games] = await Promise.all([api('GET', '/cycles'), api('GET', '/games')]);
    const cur = c.current;
    return {
      markup: html`<div class="grid two">
        <section>
          <h2>This ${cycleWord(c.settings)}: ${rangeFmt(cur.starts_on, cur.ends_on)}</h2>
          ${cur.detail ? html`<p>${cur.detail.rounds.flatMap((r) => r.pods).filter((p) => p.game_id).length} of ${cur.detail.rounds.flatMap((r) => r.pods).length} pods played. <a href="#/pods">See the pods</a></p>`
            : html`<p class="muted">Pods not made yet. ${plural(cur.in_count, 'player')} in.</p>`}
          <div class="row" style="margin-bottom:1.5rem"><a class="btn primary" href="#/games/new">Log a game</a><small class="muted">Games you log as an organiser count straight away.</small></div>
          <h2>Recent games</h2>
          ${games.length ? html`<div class="panel">${games.slice(0, 15).map(gameRow)}</div>` : empty('No games yet.')}
        </section>
        <aside>${organiserPodsPanel(c)}</aside></div>`,
      wire() { wireOrganiserPods(c); },
    };
  },

  async events() {
    const [events, users] = await Promise.all([api('GET', '/events'), api('GET', '/users')]);
    return {
      markup: html`<div class="grid two">
        <section>
          <h2>Events</h2>
          ${events.length ? html`<div class="stack">${events.map((e) => html`<form class="panel" data-event="${e.id}">
            <div class="head-row" style="margin-bottom:.6rem"><a href="#/event/${e.id}"><b>${e.name}</b></a>${statusPill(e.status)}</div>
            <p class="muted" style="margin:0 0 .8rem"><small>${e.swiss ? `Swiss, ${e.rounds_planned} rounds${e.top_cut ? ' + final' : ''}` : e.format === 'knockout' ? 'Knockout' : 'Pod rounds'}, ${plural(e.entrants, 'player')}, ${plural(e.rounds, 'round')} made${e.starts_at ? ', ' + dateFmt(e.starts_at) : ''}</small></p>
            ${e.winner_name ? html`<p style="margin:0 0 .8rem"><b>Champion: ${e.winner_name}</b></p>` : ''}
            <div class="row">
              <select name="winner_id" style="width:auto" aria-label="Champion of ${e.name}"><option value="">No champion yet</option>${users.map((u) => html`<option value="${u.id}" ${e.winner_id === u.id ? 'selected' : ''}>${u.display_name}</option>`)}</select>
              <select name="status" style="width:auto" aria-label="Status of ${e.name}">${['open', 'running', 'finished'].map((st) => html`<option ${st === e.status ? 'selected' : ''}>${st}</option>`)}</select>
              <button class="small primary" type="submit">Save</button><a class="btn small" href="#/event/${e.id}">${e.status === 'finished' ? 'Open' : 'Make pods'}</a>
            </div><p class="form-error"></p></form>`)}</div>` : empty('No events yet.')}
        </section>
        <form class="panel" id="ev-form" style="align-self:start"><h2>New event</h2>
          <div class="field"><label for="ev-name">Name</label><input id="ev-name" name="name" required placeholder="e.g. Release 2 launch night"></div>
          <div class="fields">
            <div class="field"><label for="ev-format">Format</label><select id="ev-format" name="format"><option value="swiss">Swiss tournament</option><option value="pods">Pod rounds</option><option value="knockout">Knockout</option></select></div>
            <div class="field"><label for="ev-date">Date</label><input id="ev-date" type="date" name="starts_at"></div>
          </div>
          <div class="fields" id="swiss-opts">
            <div class="field"><label for="ev-rounds">Swiss rounds</label><select id="ev-rounds" name="rounds_planned">${[2, 3, 4, 5, 6].map((n) => html`<option ${n === 3 ? 'selected' : ''}>${n}</option>`)}</select></div>
            <div class="field"><label style="display:flex;gap:.5rem;align-items:center;font-weight:400;margin-top:1.8rem"><input type="checkbox" name="top_cut" checked> Top 4 play a final</label></div>
          </div>
          <div class="field"><label>Players</label><div class="check-list">${users.map((u) => html`<label><input type="checkbox" name="user_ids" data-multi="1" value="${u.id}" checked> ${u.display_name}</label>`)}</div></div>
          <div class="field"><label for="ev-notes">Notes <span class="hint">— optional</span></label><input id="ev-notes" name="notes"></div>
          <p class="form-error"></p><button class="primary" type="submit">Create event</button></form></div>`,
      wire() {
        for (const f of $$('form[data-event]')) onSubmit(f, async (x) => {
          const before = events.find((e) => e.id === +f.dataset.event);
          const body = { status: x.status };
          if (String(before.winner_id ?? '') !== x.winner_id) { body.winner_id = x.winner_id || null; if (x.winner_id && x.status === before.status) delete body.status; }
          await api('PUT', '/events/' + f.dataset.event, body); toast(body.winner_id ? 'Champion declared' : 'Event saved'); route();
        });
        const fmt = $('#ev-format'); const sync = () => { $('#swiss-opts').hidden = fmt.value !== 'swiss'; }; fmt.onchange = sync; sync();
        onSubmit($('#ev-form'), async (x) => { const r = await api('POST', '/events', { ...x, top_cut: !!x.top_cut }); toast('Event created'); location.hash = '#/event/' + r.id; });
      },
    };
  },

  async seasons() {
    const [se, users, rel] = await Promise.all([api('GET', '/seasons'), api('GET', '/users'), api('GET', '/releases')]);
    const firstBlock = rel.blocks[0]?.name || '';
    const P = se.points;
    return {
      markup: html`<div class="grid two">
        <section>
          <p class="muted" style="margin-top:0">A season runs from one release to the next. Opening a new release in <a href="#/admin?tab=releases">Releases</a> ends the current season, crowns its leader and starts the next. Points reset. Ratings (ELO) carry over and keep pods level.</p>
          ${se.seasons.length ? '' : empty('No seasons yet. Start the league when your first release is ready to play.')}
          <div class="stack">${se.seasons.map((x) => html`<form class="panel" data-season="${x.id}">
            <div class="head-row" style="margin-bottom:.6rem"><h3 style="margin:0">${x.name}</h3>${x.ends_on ? statusPill('finished', 'Finished') : statusPill('running', 'Current')}</div>
            <div class="fields">
              <div class="field"><label for="sn-${x.id}">Name</label><input id="sn-${x.id}" name="name" value="${x.name}"></div>
              <div class="field"><label for="ss-${x.id}">Started</label><input id="ss-${x.id}" type="date" name="starts_on" value="${x.starts_on}"></div>
              <div class="field"><label for="se-${x.id}">Ended</label><input id="se-${x.id}" type="date" name="ends_on" value="${x.ends_on || ''}" ${x.ends_on ? '' : 'disabled'}></div>
              <div class="field"><label for="sc-${x.id}">Champion</label><select id="sc-${x.id}" name="champion_id"><option value="">${x.ends_on ? 'None' : 'Decided when it ends'}</option>${users.map((u) => html`<option value="${u.id}" ${x.champion_id === u.id ? 'selected' : ''}>${u.display_name}</option>`)}</select></div>
            </div>
            <div class="row"><button class="small primary" type="submit">Save</button><button type="button" class="small" data-view-season="${x.id}">Standings</button></div>
            <div data-season-table="${x.id}"></div><p class="form-error"></p></form>`)}</div>
        </section>
        <aside class="stack">
          ${se.seasons.length ? '' : html`<form class="panel alert" id="start-league"><h3>Start the league</h3>
            <p><small>Season 1 starts today. Points count from today; ratings use every confirmed game.</small></p>
            <div class="field"><label for="sl-name">Name</label><input id="sl-name" name="name" value="Season 1${firstBlock ? ': ' + firstBlock : ''}"></div>
            <p class="form-error"></p><button class="primary" type="submit">Start Season 1 today</button></form>`}
          <form class="panel" id="points-form"><h3>Points</h3>
            <div class="fields">
              <div class="field"><label for="pw">Win</label><input id="pw" type="number" min="0" max="10" name="points_win" value="${P.win}"></div>
              <div class="field"><label for="pd">Draw (nobody won)</label><input id="pd" type="number" min="0" max="10" name="points_draw" value="${P.draw}"></div>
              <div class="field"><label for="pb">Bye</label><input id="pb" type="number" min="0" max="10" name="points_bye" value="${P.bye}"></div>
            </div><p class="form-error"></p><button class="small primary" type="submit">Save points</button>
            <p><small class="muted">Applies to season and Swiss standings, including past results.</small></p></form>
          ${!se.seasons.length ? '' : html`<form class="panel" id="new-season"><h3>Start a new season now</h3>
            <p class="muted"><small>Normally automatic when a release opens. This ends ${se.current ? se.current.name : 'the current season'} today and crowns its leader, unless you've picked a champion.</small></p>
            <div class="field"><label for="ns-name">Name <span class="hint">— optional</span></label><input id="ns-name" name="name" placeholder="e.g. Season 3: Release 2"></div>
            <p class="form-error"></p><button class="small danger" type="submit">End this season and start a new one</button></form>`}
        </aside></div>`,
      wire() {
        for (const f of $$('form[data-season]')) onSubmit(f, async (x) => {
          await api('PUT', '/seasons/' + f.dataset.season, { name: x.name, starts_on: x.starts_on, ...(x.ends_on !== undefined ? { ends_on: x.ends_on } : {}), champion_id: x.champion_id || null });
          toast('Season saved'); route();
        });
        for (const b of $$('[data-view-season]')) b.onclick = async () => {
          const r = await api('GET', '/seasons/' + b.dataset.viewSeason);
          $(`[data-season-table="${b.dataset.viewSeason}"]`).innerHTML = String(r.standings.length ? html`<table style="margin-top:.8rem"><thead><tr><th>#</th><th>Player</th><th class="num">Pts</th><th class="num">W–L–D</th><th class="num">Byes</th></tr></thead><tbody>
            ${r.standings.map((st) => html`<tr><td>${st.rank}</td><td>${st.display_name}</td><td class="num"><b>${st.points}</b></td><td class="num">${st.wins}–${st.losses}–${st.draws}</td><td class="num">${st.byes}</td></tr>`)}</tbody></table>` : html`<p class="muted">No confirmed results in this season.</p>`);
        };
        onSubmit($('#points-form'), async (x) => { await api('PUT', '/cycles/settings', x); toast('Points saved'); route(); });
        if ($('#start-league')) onSubmit($('#start-league'), async (x) => {
          if (!confirm(`Start ${x.name || 'Season 1'} today?`)) return;
          await api('POST', '/seasons', { name: x.name, league_block: firstBlock }); toast('The league has started'); route();
        });
        if ($('#new-season')) onSubmit($('#new-season'), async (x) => {
          if (!confirm(`End ${se.current ? se.current.name : 'the current season'} today and start a new season?`)) return;
          await api('POST', '/seasons', x); toast('New season started'); route();
        });
      },
    };
  },

  async releases() {
    const r = await api('GET', '/releases');
    const nextUnassigned = r.unassigned.slice(0, 60);
    return {
      markup: html`<p class="muted">Opening a release lets every player submit card pools for its sets. If Discord is connected, it's announced there too.</p>
        <form class="panel section" id="plan-form"><h2 style="margin-top:0">Release dates</h2>
          <p class="muted" style="margin-top:0"><small>Fill in every release's opening month from a start month and a gap. You can then change any single release below.</small></p>
          <div class="fields">
            <div class="field"><label for="pl-start">${r.blocks[0]?.name || 'First release'} opens</label><input id="pl-start" type="month" name="start" value="${r.blocks[0]?.league_release || ''}" required></div>
            <div class="field"><label for="pl-gap">Then a new release every</label><select id="pl-gap" name="gap_pick">
              ${[2, 3, 4, 6].map((n) => html`<option value="${n}" ${n === 3 ? 'selected' : ''}>${n} months</option>`)}<option value="other">Another gap…</option></select></div>
            <div class="field" id="pl-other" hidden><label for="pl-n">Months between releases</label><input id="pl-n" type="number" min="1" max="24" name="gap_other" value="5"></div>
          </div>
          <p id="pl-preview" class="muted"></p>
          <p class="form-error"></p>
          <div class="row"><button class="primary" type="submit">Fill in the dates</button><button class="danger small" type="button" id="pl-clear">Clear all dates</button></div>
        </form>
        <div class="stack">${r.blocks.map((b) => html`<form class="panel" data-release="${b.name}">
          <div class="head-row" style="margin-bottom:.6rem"><h3 style="margin:0">${b.name}</h3>
            ${b.open ? statusPill('verified', 'Open') : b.partly ? statusPill('pending', 'Partly open') : statusPill('finished', 'Not open yet')}</div>
          <p style="margin:0 0 .8rem">${b.sets.map((st) => html`<span class="pill ${st.released ? 'verified' : ''}" style="margin:0 .3rem .3rem 0" title="${st.boosters ?? '?'} boosters">${st.code} · ${st.name.replace(/\s*\(.*\)/, '')}</span>`)}</p>
          <div class="row">
            <label for="rm-${b.name}" style="margin:0">Opens</label><input id="rm-${b.name}" type="month" name="league_release" value="${b.league_release || ''}" style="width:auto">
            <button class="small" type="submit" data-act="save">Save date</button>
            ${b.open ? html`<button class="small danger" type="submit" data-act="close">Close release</button>` : html`<button class="small primary" type="submit" data-act="open">Open release</button>`}
          </div><p class="form-error"></p></form>`)}</div>

        <form class="panel section" id="new-release" style="margin-top:1.5rem"><h2>New release</h2>
          <div class="fields">
            <div class="field"><label for="nr-name">Name</label><input id="nr-name" name="name" required placeholder="e.g. Release 4"></div>
            <div class="field"><label for="nr-month">Opens</label><input id="nr-month" type="month" name="league_release"></div>
          </div>
          <div class="field"><label>Sets <span class="hint">— the next sets not in any release, in release order</span></label>
            <div class="check-list" style="max-height:320px;overflow:auto;padding:.3rem">${nextUnassigned.map((st) => html`<label><input type="checkbox" name="codes" data-multi="1" value="${st.code}"> ${st.name} <small class="muted">${st.code}, ${st.release_date?.slice(0, 4)}</small></label>`)}</div></div>
          <label style="display:flex;gap:.5rem;align-items:center;font-weight:400"><input type="checkbox" name="released"> Open it straight away</label>
          <p class="form-error"></p><button class="primary" type="submit">Create release</button></form>`,
      wire() {
        const gapOf = () => $('#pl-gap').value === 'other' ? +$('#pl-n').value : +$('#pl-gap').value;
        const preview = () => {
          $('#pl-other').hidden = $('#pl-gap').value !== 'other';
          const st = $('#pl-start').value, gap = gapOf();
          if (!st || !(gap >= 1 && gap <= 24)) { $('#pl-preview').textContent = ''; return; }
          const [y, m] = st.split('-').map(Number);
          $('#pl-preview').innerHTML = String(html`<small>${r.blocks.map((b, i) => { const t = y * 12 + m - 1 + i * gap; return `${b.name}: ${monthFmt(`${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`)}`; }).join('; ')}</small>`);
        };
        for (const id of ['#pl-start', '#pl-gap', '#pl-n']) $(id).addEventListener('input', preview);
        $('#pl-gap').addEventListener('change', preview); preview();
        onSubmit($('#plan-form'), async (x) => {
          await api('POST', '/releases/schedule', { start: x.start, gap: gapOf() }); toast('Release dates filled in'); route();
        });
        $('#pl-clear').onclick = async () => {
          if (!confirm('Clear the opening month of every release?')) return;
          await api('POST', '/releases/schedule', { clear: true }); toast('Release dates cleared'); route();
        };
        for (const f of $$('form[data-release]')) {
          let act = 'save';
          for (const b of $$('[data-act]', f)) b.onclick = () => (act = b.dataset.act);
          onSubmit(f, async (x) => {
            const name = f.dataset.release;
            if (act === 'open' && !confirm(`Open ${name}? Players can then submit pools for its sets. If it hasn't been opened before, this also ends the current season, crowns its leader and starts a new season.`)) return;
            const body = { league_release: x.league_release };
            if (act !== 'save') body.released = act === 'open';
            await api('PUT', '/releases/' + encodeURIComponent(name), body);
            toast(act === 'open' ? `${name} is open` : act === 'close' ? `${name} closed` : 'Saved'); route();
          });
        }
        onSubmit($('#new-release'), async (x) => {
          if (!x.codes?.length) throw new Error('Tick at least one set');
          await api('POST', '/releases', { ...x, released: !!x.released }); toast('Release created'); route();
        });
      },
    };
  },

  async bans() {
    const [b, users, d] = await Promise.all([api('GET', '/bans'), api('GET', '/users'), api('GET', '/dashboard')]);
    const catLabel = { progressive: 'Monthly ban', 'winrate-unban': 'Win-rate unban', 'lowest-pick': 'Lowest win-rate pick' };
    const label = { ban: 'Banned', unban: 'Unbanned', pick: 'Picked' };
    return {
      markup: html`<div class="grid two">
        <section>
          <div class="panel section">
            <h3>Who's on duty</h3>
            ${d.lowest ? html`<p>${who(d.lowest)} has the lowest win rate (${pct(d.lowest.winrate)}): <b>two bans this month</b>.</p>` : html`<p class="muted">Not enough confirmed games yet to say who bans.</p>`}
            ${d.highest ? html`<p style="margin:0">${who(d.highest)} leads on ${pct(d.highest.winrate)}: <b>picks the quarterly unban</b>.</p>` : ''}
          </div>
          <h2>Recent changes</h2>
          ${b.history.filter((h) => h.category !== 'starting').length ? html`<div class="panel table-wrap"><table><tbody>${b.history.filter((h) => h.category !== 'starting').slice(0, 40).map((h) => html`<tr>
            <td>${monthFmt(h.month)}</td><td>${label[h.action]} ${cardLink(h.card_name)}${h.action === 'pick' && h.for_user_name ? ` for ${h.for_user_name}` : ''}<br><small>${catLabel[h.category] || h.category}${h.chosen_by_name ? ', chosen by ' + h.chosen_by_name : ''}</small></td>
            <td><button class="small danger" data-del-ban="${h.id}">Remove</button></td></tr>`)}</tbody></table></div>` : empty('No bans recorded yet. The starting ban list is on the Bans page.')}
        </section>
        <form class="panel" id="ban-form" style="align-self:start"><h2>Record a change</h2>
          <div class="field"><label for="bf-card">Card name</label><input id="bf-card" name="card_name" required list="banned-names" placeholder="e.g. Juggernaut"><datalist id="banned-names">${b.banned.map((n) => html`<option value="${n}">`)}</datalist></div>
          <div class="field"><label for="bf-action">Change</label><select id="bf-action" name="action"><option value="ban">Ban</option><option value="unban">Unban</option><option value="pick">Add to a player's pool</option></select></div>
          <div class="field"><label for="bf-cat">Type</label><select id="bf-cat" name="category">${Object.entries(catLabel).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></div>
          <div class="field"><label for="bf-by">Chosen by</label><select id="bf-by" name="chosen_by"><option value="">—</option>${users.map((u) => html`<option value="${u.id}" ${d.lowest?.id === u.id ? 'selected' : ''}>${u.display_name} (${pct(u.winrate)})</option>`)}</select></div>
          <div class="field" id="for-user" hidden><label for="bf-for">Whose pool?</label><select id="bf-for" name="for_user"><option value="">—</option>${users.map((u) => html`<option value="${u.id}">${u.display_name}</option>`)}</select></div>
          <div class="field"><label for="bf-month">Month</label><input id="bf-month" type="month" name="month" value="${today().slice(0, 7)}"></div>
          <div class="field"><label for="bf-reason">Reason <span class="hint">— optional</span></label><input id="bf-reason" name="reason"></div>
          <p class="form-error"></p><button class="primary" type="submit">Record</button></form></div>`,
      wire() {
        const f = $('#ban-form'), act = $('[name=action]', f), cat = $('[name=category]', f);
        act.onchange = () => { $('#for-user').hidden = act.value !== 'pick'; cat.value = act.value === 'pick' ? 'lowest-pick' : act.value === 'unban' ? 'winrate-unban' : 'progressive'; };
        onSubmit(f, async (x) => { await api('POST', '/bans', x); toast('Recorded'); route(); });
        for (const btn of $$('[data-del-ban]')) btn.onclick = async () => { if (!confirm('Remove this entry?')) return; await api('DELETE', '/bans/' + btn.dataset.delBan); route(); };
      },
    };
  },

  async players() {
    const users = await api('GET', '/admin/users');
    return {
      markup: html`<div class="head-row"><h2>Players</h2><a class="btn small" href="/api/admin/export" download>Download a backup (JSON)</a></div>
        <div class="panel table-wrap"><table><thead><tr><th>Player</th><th>Username</th><th>Role</th><th>Active</th><th>Weekly pods</th><th>Reset password</th><th></th></tr></thead><tbody>
        ${users.map((u) => html`<tr data-uid="${u.id}"><td>${u.display_name}</td><td>@${u.username}</td>
          <td><select name="role" style="width:auto" aria-label="Role"><option value="player" ${u.role === 'player' ? 'selected' : ''}>Player</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Organiser</option></select></td>
          <td><input type="checkbox" name="active" ${u.active ? 'checked' : ''} aria-label="Active"></td>
          <td><input type="checkbox" name="in_rotation" ${u.in_rotation ? 'checked' : ''} aria-label="In weekly pods"></td>
          <td><input name="new_password" type="text" placeholder="New password" autocomplete="off" style="max-width:12rem" aria-label="New password"></td>
          <td><button class="small" data-save="${u.id}">Save</button></td></tr>`)}</tbody></table></div>
        <p><small>New players sign up with the league code. Share the site link and the code in your Discord.</small></p>`,
      wire() {
        for (const b of $$('[data-save]')) b.onclick = async () => {
          const tr = b.closest('tr'); const v = (n) => $(`[name=${n}]`, tr);
          try { await api('PUT', '/admin/users/' + b.dataset.save, { role: v('role').value, active: v('active').checked, in_rotation: v('in_rotation').checked, new_password: v('new_password').value || undefined }); v('new_password').value = ''; toast('Saved'); }
          catch (x) { toast(x.message, true); }
        };
      },
    };
  },

  // Playgroup.gg: connection, the playgroup to use, linked players, games the sync couldn't place
  async playgroup(con) {
    const pgKey = (n) => String(n || '').trim().replace(/^@/, '').toLowerCase();
    const pgd = await api('GET', '/playgroup'), podsNow = con;
    const s = pgd.settings, chosen = pgd.playgroups.find((g) => g.id === s.id);
    const linked = pgd.players.filter((p) => p.playgroup_user_id), named = pgd.players.filter((p) => p.playgroup_name && !p.playgroup_user_id), none = pgd.players.filter((p) => !p.playgroup_name);
    const extra = (pgd.members || []).filter((m) => !m.linked);
    const ago = (t) => t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'never';
    return {
      markup: html`<div class="grid two">
        <section class="stack">
          <div class="panel">
            <h2 style="margin-top:0">Connection</h2>
            ${!pgd.connected ? html`<p><b>Not connected yet.</b> To connect:</p>
              <ol style="margin:0 0 .5rem 1.2rem;padding:0">
                <li>On Playgroup.gg, open your account settings and create an API key. Use an organiser's account that's in the league's playgroup.</li>
                <li>In Cloudflare, open Workers → progression-league → Settings → Variables and Secrets, and add a <b>Secret</b> called <code>PLAYGROUP_API_KEY</code> with the key as its value.</li>
                <li>Come back here and pick the playgroup.</li></ol>`
              : html`<p>${pgd.error ? html`<span class="form-error" style="display:inline">${pgd.error}</span>` : html`Connected as <b>${pgd.account}</b>.`}</p>
              <p class="muted"><small>Results last checked ${ago(s.last_sync)}${s.last_error ? html`, <span class="form-error" style="display:inline">${s.last_error}</span>` : ''}. Playgroup is checked every 15 minutes.
                ${plural(pgd.counts.logged || 0, 'game')} logged automatically so far.</small></p>
              ${s.id ? html`<button type="button" class="small" id="pg-sync">Check for new games now</button> <span id="pg-sync-out" class="muted"></span>` : ''}`}
          </div>
          ${pgd.connected ? html`<form class="panel" id="pg-settings"><h2 style="margin-top:0">League playgroup</h2>
            <div class="fields">
              <div class="field"><label for="pg-id">Playgroup</label><select id="pg-id" name="playgroup_id"><option value="">Choose…</option>
                ${pgd.playgroups.map((g) => html`<option value="${g.id}" ${g.id === s.id ? 'selected' : ''}>${g.name} (${plural(g.member_count || 0, 'member')})</option>`)}</select></div>
              <div class="field"><label for="pg-league">Playgroup league <span class="hint">— optional</span></label><select id="pg-league" name="league_id"><option value="">None</option>
                ${(chosen?.leagues || []).map((l) => html`<option value="${l.id}" ${l.id === s.league ? 'selected' : ''}>${l.name}${l.active ? '' : ' (ended)'}</option>`)}</select></div>
              <div class="field"><label for="pg-bracket">Bracket for new tables <span class="hint">— optional</span></label><select id="pg-bracket" name="bracket"><option value="">Not set</option>
                ${[1, 2, 3, 4, 5].map((n) => html`<option value="${n}" ${n === s.bracket ? 'selected' : ''}>${n}</option>`)}</select></div>
            </div>
            <div class="field"><label for="pg-invite">Join link for players</label><input id="pg-invite" name="invite_url" type="url" value="${s.invite}" placeholder="https://playgroup.gg/playgroups/join?playgroup_invite_token=…">
              <small class="muted">Shown only to signed-in players who haven't linked their Playgroup account yet.</small></div>
            <p class="form-error"></p><button class="primary" type="submit">Save</button></form>` : ''}
        </section>
        <section class="stack">
          ${pgd.unmatched.length ? html`<div class="panel"><h2 style="margin-top:0">Games to sort out (${pgd.unmatched.length})</h2>
            <p class="muted"><small>Finished Playgroup games that couldn't be matched to an open pod on their own.</small></p>
            ${pgd.unmatched.map((g) => html`<form data-pg-game="${g.id}" style="border-top:1px solid var(--line);padding:.7rem 0">
              <p style="margin:0 0 .3rem"><b>${dateFmt(g.ended_at)}</b>: ${g.players.map((x) => html`${x.winner ? html`<b>${x.user_name} (won)</b>` : x.user_name}${x.deck_name ? html` <small class="muted">${x.deck_name}</small>` : ''}`).reduce((a, b) => html`${a}, ${b}`)}</p>
              <p class="muted" style="margin:0 0 .4rem"><small>${g.note}</small></p>
              <div class="row"><select name="pod_id" style="width:auto;max-width:260px" aria-label="Pod"><option value="">Log as a game outside the pods</option>
                ${podsNow.pods.map((p) => html`<option value="${p.id}">${p.event_name}, pod ${p.pod_no}</option>`)}</select>
                <button class="small primary" type="submit" data-act="log">Log it</button><button class="small" type="submit" data-act="ignore">Ignore</button></div>
              <p class="form-error"></p></form>`)}</div>` : ''}
          <div class="panel"><h2 style="margin-top:0">Players</h2>
            <p class="muted"><small>Players link their account by putting their Playgroup username on their profile. Only linked players' games are logged automatically.</small></p>
            <table><tbody>
              ${linked.map((p) => html`<tr><td>${p.display_name}</td><td>${p.playgroup_name}</td><td><span class="pill verified">Linked</span></td></tr>`)}
              ${named.map((p) => html`<tr><td>${p.display_name}</td><td>${p.playgroup_name}</td><td><span class="pill pending">${linked.some((l) => pgKey(l.playgroup_name) === pgKey(p.playgroup_name)) ? 'Already linked to someone else' : s.id && pgd.members ? 'Not in the playgroup' : 'Not checked'}</span></td></tr>`)}
              ${none.map((p) => html`<tr><td>${p.display_name}</td><td class="muted">—</td><td><span class="pill">No username</span></td></tr>`)}
            </tbody></table>
            ${extra.length ? html`<p style="margin-top:.8rem"><small class="muted">In the playgroup but not linked to anyone here: ${extra.map((m) => m.username).join(', ')}</small></p>` : ''}
          </div>
        </section></div>`,
      wire() {
        if ($('#pg-settings')) onSubmit($('#pg-settings'), async (x) => { await api('PUT', '/playgroup', x); toast('Playgroup settings saved'); route(); });
        const sync = $('#pg-sync');
        if (sync) sync.onclick = async () => {
          sync.disabled = true; const tot = { logged: 0, unmatched: 0, ignored: 0 };
          try {
            for (let i = 0; i < 20; i++) {
              $('#pg-sync-out').textContent = 'Checking…';
              const r = await api('POST', '/playgroup/sync');
              for (const k in tot) tot[k] += r[k] || 0;
              if (!r.more) break;
            }
            toast(`${plural(tot.logged, 'game')} logged, ${tot.unmatched} to sort out`); route();
          } catch (e) { $('#pg-sync-out').textContent = e.message; sync.disabled = false; }
        };
        for (const f of $$('form[data-pg-game]')) {
          let act = 'log';
          for (const b of $$('[data-act]', f)) b.onclick = () => (act = b.dataset.act);
          onSubmit(f, async (x) => {
            const r = await api('POST', `/playgroup/games/${f.dataset.pgGame}`, { action: act, pod_id: x.pod_id || null });
            toast(act === 'log' ? 'Game logged' : 'Game ignored'); act === 'log' && r.game_id ? (location.hash = '#/game/' + r.game_id) : route();
          });
        }
      },
    };
  },
  async activity() {
    const log = await api('GET', '/admin/audit');
    return {
      markup: log.length ? html`<div class="panel table-wrap"><table><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>
        ${log.map((a) => html`<tr><td>${dateFmt(a.created_at)}</td><td>${a.display_name || html`<span class="muted">Scheduled job</span>`}</td><td><b>${a.action.replace(/_/g, ' ')}</b> <small class="muted">${a.detail}</small></td></tr>`)}
      </tbody></table></div>` : empty('Nothing logged yet.'),
    };
  },
};

// ---------- auth
pages.login = async (_, q) => {
  const L = state.league;
  const next = q.get('next') || '/';
  main.innerHTML = String(html`<div class="auth">
    <h1>${L.first_user ? 'Set up the league' : 'Welcome back'}</h1>
    ${L.first_user ? html`<p>No accounts exist yet. The first account becomes the organiser.</p>` : ''}
    <div class="tabs"><button aria-selected="${!L.first_user}" data-t="login">Log in</button><button aria-selected="${!!L.first_user}" data-t="register">Create account</button></div>
    <form id="login" class="panel" ${L.first_user ? 'hidden' : ''}>
      <div class="field"><label>Username</label><input name="username" autocomplete="username" required></div>
      <div class="field"><label>Password</label><input type="password" name="password" autocomplete="current-password" required></div>
      <p class="form-error"></p><button class="primary" type="submit">Log in</button></form>
    <form id="register" class="panel" ${L.first_user ? '' : 'hidden'}>
      ${L.needs_code ? html`<div class="field"><label>League code <span class="hint">— from the organisers</span></label><input name="league_code" required></div>` : ''}
      <div class="field"><label>Username <span class="hint">— for logging in</span></label><input name="username" autocomplete="username" pattern="[A-Za-z0-9_.\\-]{3,32}" required></div>
      <div class="field"><label>Display name <span class="hint">— what others see</span></label><input name="display_name" maxlength="48"></div>
      <div class="field"><label>Password <span class="hint">— at least 8 characters</span></label><input type="password" name="password" minlength="8" autocomplete="new-password" required></div>
      <p class="form-error"></p><button class="primary" type="submit">Create account</button></form></div>`);
  for (const b of $$('[data-t]')) b.onclick = () => { for (const x of $$('[data-t]')) x.setAttribute('aria-selected', x === b); $('#login').hidden = b.dataset.t !== 'login'; $('#register').hidden = b.dataset.t !== 'register'; };
  const done = async () => { await loadMe(); location.hash = '#' + next; };
  onSubmit($('#login'), async (f) => { await api('POST', '/auth/login', f); await done(); });
  onSubmit($('#register'), async (f) => { const r = await api('POST', '/auth/register', f); toast(r.role === 'admin' ? "You're the organiser" : 'Welcome to the league'); await loadMe(); location.hash = '#/me'; });
};
pages.logout = async () => { await api('POST', '/auth/logout'); await loadMe(); location.hash = '#/'; };

// ================================================================ router
const ROUTES = [
  [/^\/$/, 'dashboard'], [/^\/players$/, 'players'], [/^\/player\/(?<id>\d+)$/, 'player'], [/^\/me$/, 'me'],
  [/^\/decks$/, 'decks'], [/^\/decks\/new$/, 'deckForm'], [/^\/deck\/(?<id>\d+)\/update$/, 'deckForm'], [/^\/deck\/(?<id>\d+)$/, 'deck'],
  [/^\/pool$/, 'pool'], [/^\/pool\/(?<id>\d+)$/, 'poolView'],
  [/^\/games$/, 'games'], [/^\/games\/new$/, 'gameForm'], [/^\/game\/(?<id>\d+)$/, 'game'],
  [/^\/pods$/, 'pods'], [/^\/events$/, 'events'], [/^\/event\/(?<id>\d+)$/, 'event'],
  [/^\/bans$/, 'bans'], [/^\/sets$/, 'sets'], [/^\/admin$/, 'admin'], [/^\/login$/, 'login'], [/^\/logout$/, 'logout'],
];
let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const [path, qs] = (location.hash.slice(1) || '/').split('?');
  const q = new URLSearchParams(qs || '');
  renderNav(path);
  $('#nav').classList.remove('open');
  peek.style.display = 'none';
  const hit = ROUTES.find(([re]) => re.test(path));
  if (!hit) { main.innerHTML = String(empty("There's nothing at this address.", html`<a href="#/">Back to the overview</a>`)); return; }
  if (state.league.private && !state.user && hit[1] !== 'login') return needLogin();
  loading();
  try {
    await pages[hit[1]](path.match(hit[0]).groups || {}, q);
    if (seq === routeSeq) { main.focus({ preventScroll: true }); }
  } catch (e) {
    if (seq !== routeSeq) return;
    if (e.status === 401) return needLogin();
    main.innerHTML = String(empty(e.message, html`<a href="#/">Back to the overview</a>`));
  }
}
window.addEventListener('hashchange', () => { route(); scrollTo(0, 0); });
loadMe().catch(() => {}).then(route);
