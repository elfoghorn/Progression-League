// Pod making for four-player free-for-all Commander.
// Pure functions only — no Cloudflare APIs — so this file can be unit-tested in Node.
// See docs/adr/007-four-player-pod-sizing.md and 008-pairing-optimiser.md.

const DAY = 86400000;
const BALANCE_WEIGHT = 20;     // how much spreading win rates matters against avoiding repeat opponents
const SAME_CYCLE_WEIGHT = 5;   // pairs already together in an earlier round of this cycle
const LEVEL_WEIGHT = 1;        // 'level' / 'swiss': how strongly pods cluster players with similar values
export const DEFAULT_BUDGET = 12000; // pod-score evaluations; keeps generation well inside 10 ms CPU

export const defaultRng = () => {
  const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 2 ** 32;
};

export function shuffle(arr, rng = defaultRng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/**
 * How many pods, of what size, for n players.
 *  fill: everyone plays — pods of 4, then pods of 3 for the remainder (exactly 5 players → one pod of 5)
 *  byes: only pods of 4 — the remainder sit out (3 players still get a pod of 3)
 */
export function podSizes(n, mode = 'fill') {
  if (n < 3) return { sizes: [], sitOut: n };
  if (n === 3) return { sizes: [3], sitOut: 0 };
  if (mode === 'byes') {
    const k = Math.floor(n / 4);
    return { sizes: Array(k).fill(4), sitOut: n - 4 * k };
  }
  if (n === 5) return { sizes: [5], sitOut: 0 };
  const k = Math.ceil(n / 4);
  const base = Math.floor(n / k), extra = n % k;
  return { sizes: Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0)), sitOut: 0 };
}

export const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Recency-weighted "how much have these two already played together" map. */
export function pairWeights(meetings, today) {
  // meetings: [{ a, b, on: 'YYYY-MM-DD', weight?: number }]
  const t = Date.parse(today + 'T00:00:00Z');
  const w = new Map();
  for (const m of meetings) {
    const days = Math.max(0, (t - Date.parse(String(m.on).slice(0, 10) + 'T00:00:00Z')) / DAY);
    const k = pairKey(m.a, m.b);
    w.set(k, (w.get(k) || 0) + (m.weight ?? 1) / (1 + days / 14));
  }
  return w;
}

function podCost(pod, W, ctx) {
  let c = 0;
  for (let i = 0; i < pod.length; i++) for (let j = i + 1; j < pod.length; j++) c += W.get(pairKey(pod[i], pod[j])) || 0;
  if (ctx.balanced) {
    let s = 0; for (const p of pod) s += ctx.wr.get(p) ?? ctx.avg;
    const d = s / pod.length - ctx.avg;
    c += BALANCE_WEIGHT * d * d * pod.length;
  }
  if (ctx.level) { // keep similar players together: variance of their values within the pod
    let s = 0; for (const p of pod) s += ctx.level.get(p) ?? 0;
    const m = s / pod.length;
    for (const p of pod) { const d = (ctx.level.get(p) ?? 0) - m; c += LEVEL_WEIGHT * d * d; }
  }
  return c;
}

function chunk(list, sizes) {
  const out = []; let i = 0;
  for (const s of sizes) { out.push(list.slice(i, i + s)); i += s; }
  return out;
}

function snakeOrder(players, sizes, wr, avg) {
  const sorted = [...players].sort((a, b) => (wr.get(b) ?? avg) - (wr.get(a) ?? avg));
  const pods = sizes.map(() => []);
  let i = 0, pass = 0;
  while (i < sorted.length) {
    const order = [...pods.keys()]; if (pass % 2) order.reverse();
    for (const p of order) if (i < sorted.length && pods[p].length < sizes[p]) pods[p].push(sorted[i++]);
    pass++;
  }
  return pods;
}

/** Arrange players into pods of the given sizes, minimising total cost within a fixed evaluation budget. */
/**
 * pairing: 'mix' (avoid repeat opponents), 'balanced' (also spread `winrates` across pods),
 * 'level' / 'swiss' (also group players with similar `level` values — ELO, or Swiss points).
 */
export function optimisePods(players, sizes, W, { pairing = 'mix', winrates = new Map(), level = null, rng = defaultRng, budget = DEFAULT_BUDGET } = {}) {
  if (!sizes.length) return [];
  const known = players.map((p) => winrates.get(p)).filter((x) => x != null);
  const ctx = { balanced: pairing === 'balanced', wr: winrates, avg: known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0.25,
    level: (pairing === 'level' || pairing === 'swiss') && level ? level : null };
  let evals = 0, best = null, bestCost = Infinity, restart = 0;
  while (evals < budget) {
    const pods = restart === 0 && ctx.balanced ? snakeOrder(players, sizes, ctx.wr, ctx.avg)
      : restart === 0 && ctx.level ? chunk([...players].sort((a, b) => (ctx.level.get(b) ?? 0) - (ctx.level.get(a) ?? 0)), sizes)
      : chunk(shuffle(players, rng), sizes);
    restart++;
    const costs = pods.map((p) => podCost(p, W, ctx)); evals += pods.length;
    let improved = true;
    while (improved && evals < budget) {
      improved = false;
      for (let a = 0; a < pods.length && evals < budget; a++) for (let b = a + 1; b < pods.length && evals < budget; b++) {
        for (let i = 0; i < pods[a].length && evals < budget; i++) for (let j = 0; j < pods[b].length && evals < budget; j++) {
          const A = pods[a], B = pods[b];
          [A[i], B[j]] = [B[j], A[i]];
          const ca = podCost(A, W, ctx), cb = podCost(B, W, ctx); evals += 2;
          if (ca + cb < costs[a] + costs[b] - 1e-9) { costs[a] = ca; costs[b] = cb; improved = true; }
          else [A[i], B[j]] = [B[j], A[i]];
        }
      }
    }
    const total = costs.reduce((x, y) => x + y, 0);
    if (total < bestCost - 1e-9) { bestCost = total; best = pods.map((p) => [...p]); }
    if (bestCost === 0 && !ctx.balanced && !ctx.level) break; // can't do better than no repeats at all
    if (pods.length === 1) break;              // only one possible arrangement
  }
  return best.map((p) => shuffle(p, rng));     // random turn order
}

/**
 * Plan every round of one cycle.
 * players: user ids available this cycle
 * byeCounts: Map<userId, byes so far>
 * returns [{ pods: [[ids]], byes: [ids] }]
 */
// byeRank: lower = first in line for a bye among players with equally few byes (Swiss: the lowest-ranked player)
export function planCycle({ players, rounds = 1, mode = 'fill', pairing = 'mix', weights = new Map(), byeCounts = new Map(), winrates = new Map(), level = null, byeRank = null, rng = defaultRng, budget = DEFAULT_BUDGET }) {
  const W = new Map(weights);
  const byes = new Map(byeCounts);
  const out = [];
  for (let r = 0; r < rounds; r++) {
    const { sizes, sitOut } = podSizes(players.length, mode);
    // Fewest byes so far sit out first; ties broken at random
    const order = shuffle(players, rng).sort((a, b) => (byes.get(a) || 0) - (byes.get(b) || 0) || (byeRank ? (byeRank.get(a) ?? 0) - (byeRank.get(b) ?? 0) : 0));
    const sitting = sizes.length ? order.slice(0, sitOut) : [...players];
    const playing = players.filter((p) => !sitting.includes(p));
    const pods = optimisePods(playing, sizes, W, { pairing, winrates, level, rng, budget: Math.floor(budget / rounds) });
    for (const p of sitting) byes.set(p, (byes.get(p) || 0) + 1);
    for (const pod of pods) for (let i = 0; i < pod.length; i++) for (let j = i + 1; j < pod.length; j++) {
      const k = pairKey(pod[i], pod[j]); W.set(k, (W.get(k) || 0) + SAME_CYCLE_WEIGHT);
    }
    out.push({ pods, byes: sitting });
  }
  return out;
}

/** The cycle that a date falls in. Dates before the first cycle map to the first cycle. */
export function cycleWindow(date, anchor, lengthDays) {
  const d = Date.parse(date + 'T00:00:00Z'), a = Date.parse(anchor + 'T00:00:00Z');
  const idx = d < a ? 0 : Math.floor((d - a) / DAY / lengthDays);
  const start = a + idx * lengthDays * DAY;
  const iso = (t) => new Date(t).toISOString().slice(0, 10);
  return { starts_on: iso(start), ends_on: iso(start + (lengthDays - 1) * DAY), index: idx };
}

export const addDays = (date, n) => new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
