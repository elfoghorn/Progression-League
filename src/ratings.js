// Ratings for four-player free-for-all Commander. Pure functions — unit-tested in test/ratings.test.js.
//
// ELO: every game is scored as a set of head-to-heads. The winner beats each other player;
// the players who didn't win draw with each other. K is split across the pairings so a
// 4-player game moves a rating about as much as one 1v1 game. Ratings carry across seasons.
//
// Standings (a season or a Swiss event): points for wins, draws (no winner) and byes,
// ranked by points, then opponents' win rate (OMW, floored at 25% — the base rate in a
// 4-player pod), then wins, then ELO.

export const START_ELO = 1500;
export const K = 32;

/** games: [{ id, played_on, winner_id|null, players: [userId] }] in any order */
export function computeElo(games) {
  const r = new Map();
  const get = (id) => r.get(id) ?? START_ELO;
  const sorted = [...games].sort((a, b) => (a.played_on < b.played_on ? -1 : a.played_on > b.played_on ? 1 : a.id - b.id));
  for (const g of sorted) {
    const ps = [...new Set(g.players)];
    if (ps.length < 2) continue;
    const k = K / (ps.length - 1);
    const delta = new Map(ps.map((p) => [p, 0]));
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const a = ps[i], b = ps[j];
      const ea = 1 / (1 + 10 ** ((get(b) - get(a)) / 400));
      const sa = g.winner_id === a ? 1 : g.winner_id === b ? 0 : 0.5;
      delta.set(a, delta.get(a) + k * (sa - ea));
      delta.set(b, delta.get(b) + k * ((1 - sa) - (1 - ea)));
    }
    for (const p of ps) r.set(p, get(p) + delta.get(p));
  }
  return new Map([...r].map(([id, v]) => [id, Math.round(v)]));
}

export const DEFAULT_POINTS = { win: 3, draw: 1, loss: 0, bye: 1 };

/**
 * games: [{ winner_id|null, players: [userId] }] — confirmed games in the period
 * byes:  [userId, ...] — one entry per bye
 * returns sorted rows: { user_id, points, games, wins, losses, draws, byes, winrate, omw, elo, rank }
 */
export function computeStandings(games, byes = [], { points = DEFAULT_POINTS, elo = new Map() } = {}) {
  const rows = new Map();
  const row = (id) => {
    if (!rows.has(id)) rows.set(id, { user_id: id, points: 0, games: 0, wins: 0, losses: 0, draws: 0, byes: 0, opponents: [] });
    return rows.get(id);
  };
  for (const g of games) {
    const ps = [...new Set(g.players)];
    for (const p of ps) {
      const r = row(p);
      r.games++;
      if (g.winner_id == null) { r.draws++; r.points += points.draw; }
      else if (g.winner_id === p) { r.wins++; r.points += points.win; }
      else { r.losses++; r.points += points.loss; }
      for (const o of ps) if (o !== p) r.opponents.push(o);
    }
  }
  for (const b of byes) { const r = row(b); r.byes++; r.points += points.bye; }
  for (const r of rows.values()) r.winrate = r.games ? r.wins / r.games : null;
  const floored = (id) => Math.max(0.25, rows.get(id)?.winrate ?? 0.25);
  for (const r of rows.values()) {
    r.omw = r.opponents.length ? r.opponents.reduce((s, o) => s + floored(o), 0) / r.opponents.length : null;
    r.elo = elo.get(r.user_id) ?? START_ELO;
    delete r.opponents;
  }
  const out = [...rows.values()].sort((a, b) =>
    b.points - a.points || (b.omw ?? 0) - (a.omw ?? 0) || b.wins - a.wins || b.elo - a.elo || a.user_id - b.user_id);
  out.forEach((r, i) => { r.rank = i + 1; });
  return out;
}
