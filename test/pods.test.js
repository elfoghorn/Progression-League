// Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { podSizes, planCycle, pairWeights, pairKey, cycleWindow, addDays } from '../src/pods.js';

// Small deterministic PRNG so tests are repeatable
const seeded = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);

test('pod sizes: four first, remainder by mode', () => {
  const t = (n, m) => { const r = podSizes(n, m); return `${r.sizes.join(',')}|${r.sitOut}`; };
  assert.equal(t(8, 'fill'), '4,4|0');
  assert.equal(t(9, 'fill'), '3,3,3|0');
  assert.equal(t(10, 'fill'), '4,3,3|0');
  assert.equal(t(11, 'fill'), '4,4,3|0');
  assert.equal(t(13, 'fill'), '4,3,3,3|0');
  assert.equal(t(5, 'fill'), '5|0');
  assert.equal(t(3, 'fill'), '3|0');
  assert.equal(t(2, 'fill'), '|2');
  assert.equal(t(11, 'byes'), '4,4|3');
  assert.equal(t(5, 'byes'), '4|1');
  assert.equal(t(3, 'byes'), '3|0');
  for (let n = 3; n <= 40; n++) for (const m of ['fill', 'byes']) {
    const { sizes, sitOut } = podSizes(n, m);
    assert.equal(sizes.reduce((a, b) => a + b, 0) + sitOut, n, `n=${n} ${m} accounts for everyone`);
    assert.ok(sizes.every((s) => s >= 3 && s <= (n === 5 && m === 'fill' ? 5 : 4)), `n=${n} ${m} sizes ${sizes}`);
  }
});

test('byes rotate: nobody sits out twice before everyone has sat out once', () => {
  const players = Array.from({ length: 11 }, (_, i) => i + 1);
  const byes = new Map(); const rng = seeded(7);
  const seen = [];
  for (let c = 0; c < 4; c++) { // 4 cycles x 3 byes = 12 > 11 players
    const [r] = planCycle({ players, mode: 'byes', byeCounts: byes, rng });
    assert.equal(r.byes.length, 3);
    for (const p of r.byes) byes.set(p, (byes.get(p) || 0) + 1);
    seen.push(...r.byes);
  }
  const counts = [...byes.values()];
  assert.ok(Math.max(...counts) - Math.min(...players.map((p) => byes.get(p) || 0)) <= 1, 'bye counts within one of each other');
  assert.equal(new Set(seen.slice(0, 11)).size, 11, 'first 11 byes are 11 different people');
});

// Pigeonhole bounds: with k pods of 4 last week, a new pod of 4 must repeat a pairing when k < 4.
function repeatsBetween(a, b) {
  const prev = new Set(); for (const pod of a) for (const x of pod) for (const y of pod) if (x < y) prev.add(pairKey(x, y));
  let n = 0; for (const pod of b) for (const x of pod) for (const y of pod) if (x < y && prev.has(pairKey(x, y))) n++;
  return n;
}
function runWeeks(n, weeks, seed) {
  const players = Array.from({ length: n }, (_, i) => i + 1);
  const meetings = []; let day = '2026-12-07'; const rng = seeded(seed); const out = [];
  for (let c = 0; c < weeks; c++) {
    const [r] = planCycle({ players, weights: pairWeights(meetings, day), rng });
    for (const pod of r.pods) for (const a of pod) for (const b of pod) if (a < b) meetings.push({ a, b, on: day });
    out.push(r.pods); day = addDays(day, 7);
  }
  return out;
}

test('mixing: 16 players never share a pod with last week\'s pod-mates', () => {
  const w = runWeeks(16, 4, 42);
  for (let i = 1; i < w.length; i++) assert.equal(repeatsBetween(w[i - 1], w[i]), 0, `week ${i + 1}`);
});

test('mixing: 8 players hit the minimum possible repeats (4 pairs) week to week', () => {
  const w = runWeeks(8, 4, 42);
  for (let i = 1; i < w.length; i++) assert.equal(repeatsBetween(w[i - 1], w[i]), 4, `week ${i + 1}`);
});

test('two pods per player in one cycle: 12 players repeat only the unavoidable 3 pairs', () => {
  const players = Array.from({ length: 12 }, (_, i) => i + 1);
  const rounds = planCycle({ players, rounds: 2, rng: seeded(3) });
  assert.equal(rounds.length, 2);
  assert.equal(repeatsBetween(rounds[0].pods, rounds[1].pods), 3);
});

test('balanced pairing spreads the top win rates', () => {
  const players = [1, 2, 3, 4, 5, 6, 7, 8];
  const wr = new Map([[1, .8], [2, .7], [3, .2], [4, .2], [5, .15], [6, .1], [7, .1], [8, .05]]);
  const [r] = planCycle({ players, pairing: 'balanced', winrates: wr, rng: seeded(1) });
  const podOf = (id) => r.pods.findIndex((p) => p.includes(id));
  assert.notEqual(podOf(1), podOf(2));
});

test('fewer than 3 players makes no pods', () => {
  const [r] = planCycle({ players: [1, 2] });
  assert.deepEqual(r.pods, []); assert.deepEqual(r.byes.sort(), [1, 2]);
});

test('cycle windows', () => {
  assert.deepEqual(cycleWindow('2026-12-03', '2026-12-07', 7), { starts_on: '2026-12-07', ends_on: '2026-12-13', index: 0 });
  assert.deepEqual(cycleWindow('2026-12-13', '2026-12-07', 7).starts_on, '2026-12-07');
  assert.deepEqual(cycleWindow('2026-12-14', '2026-12-07', 7).starts_on, '2026-12-14');
  assert.deepEqual(cycleWindow('2026-12-27', '2026-12-07', 14), { starts_on: '2026-12-21', ends_on: '2027-01-03', index: 1 });
});

test('optimiser stays inside its budget for 40 players', () => {
  const players = Array.from({ length: 40 }, (_, i) => i + 1);
  const meetings = []; for (let i = 0; i < 400; i++) meetings.push({ a: 1 + (i % 40), b: 1 + ((i * 7) % 40), on: '2026-11-20' });
  const t = process.hrtime.bigint();
  planCycle({ players: players, rounds: 2, weights: pairWeights(meetings.filter((m) => m.a !== m.b), '2026-12-07') });
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  console.log(`  40 players, 2 rounds: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 60);
});
