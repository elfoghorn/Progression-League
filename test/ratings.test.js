// Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeElo, computeStandings, START_ELO } from '../src/ratings.js';
import { planCycle } from '../src/pods.js';

const seeded = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);

test('ELO: winner gains what the others lose; a strong winner gains less', () => {
  const r = computeElo([{ id: 1, played_on: '2026-12-01', winner_id: 1, players: [1, 2, 3, 4] }]);
  assert.ok(r.get(1) > START_ELO && r.get(2) < START_ELO);
  assert.equal(r.get(2), r.get(3));
  const total = [1, 2, 3, 4].reduce((s, p) => s + r.get(p), 0);
  assert.ok(Math.abs(total - 4 * START_ELO) <= 2, 'ratings are conserved (within rounding)');
  const games = [];
  for (let i = 0; i < 10; i++) games.push({ id: i, played_on: '2026-12-01', winner_id: 1, players: [1, 2, 3, 4] });
  const r10 = computeElo(games);
  const first = r.get(1) - START_ELO, tenth = r10.get(1) - computeElo(games.slice(0, 9)).get(1);
  assert.ok(tenth < first, 'each further win against weaker players is worth less');
});

test('ELO: a draw between equals changes nothing', () => {
  const r = computeElo([{ id: 1, played_on: '2026-12-01', winner_id: null, players: [1, 2, 3, 4] }]);
  for (const p of [1, 2, 3, 4]) assert.equal(r.get(p), START_ELO);
});

test('standings: points, byes and tiebreak by opponents', () => {
  const games = [
    { winner_id: 1, players: [1, 2, 3, 4] },
    { winner_id: 5, players: [5, 6, 7, 8] },
    { winner_id: 2, players: [2, 6, 3, 7] },
    { winner_id: null, players: [1, 5, 4, 8] },
  ];
  const s = computeStandings(games, [9, 9]);
  const by = new Map(s.map((r) => [r.user_id, r]));
  assert.equal(by.get(1).points, 4); assert.equal(by.get(5).points, 4); // win + draw
  assert.equal(by.get(9).points, 2); assert.equal(by.get(9).byes, 2);   // two byes
  assert.equal(by.get(2).points, 3);
  assert.equal(s[0].points, 4);
  assert.ok(s.findIndex((r) => r.user_id === 2) > 1);
  // 1 and 5 tie on points; 1's opponents (2,3,4) have a better record than 5's (6,7,8) → 1 ranks first
  assert.equal(s[0].user_id, 1);
});

test('level pairing groups similar ratings; swiss groups similar points', () => {
  const players = [1, 2, 3, 4, 5, 6, 7, 8];
  const elo = new Map(players.map((p) => [p, p <= 4 ? 4 : -4])); // two clear tiers
  const [r] = planCycle({ players, pairing: 'level', level: elo, rng: seeded(5) });
  for (const pod of r.pods) assert.equal(new Set(pod.map((p) => p <= 4)).size, 1, 'each pod is one tier');
  const pts = new Map(players.map((p) => [p, [6, 6, 6, 6, 0, 0, 0, 0][p - 1]]));
  const [s] = planCycle({ players, pairing: 'swiss', level: pts, rng: seeded(9) });
  for (const pod of s.pods) assert.equal(new Set(pod.map((p) => pts.get(p))).size, 1, 'each pod has one points band');
});

test('swiss byes go to the lowest-ranked player without a bye', () => {
  const players = [1, 2, 3, 4, 5];
  const byeRank = new Map([[1, 5], [2, 4], [3, 3], [4, 2], [5, 1]]); // 5 is lowest-ranked
  const [r] = planCycle({ players, mode: 'byes', pairing: 'swiss', level: new Map(), byeRank, rng: seeded(2) });
  assert.deepEqual(r.byes, [5]);
  const [r2] = planCycle({ players, mode: 'byes', pairing: 'swiss', level: new Map(), byeRank, byeCounts: new Map([[5, 1]]), rng: seeded(2) });
  assert.deepEqual(r2.byes, [4], 'already had a bye → next lowest');
});
