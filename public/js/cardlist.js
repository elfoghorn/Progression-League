// Shared decklist / card pool parsing. Handles Draftmancer, Moxfield, Archidekt,
// MTGO/Arena-style and plain "1 Card Name" text exports.

const SECTION_RE = /^(?:\/\/\s*)?(commanders?|companions?|deck|main(?:board)?|side(?:board)?|maybe(?:board)?|considering|tokens?)\s*:?\s*(?:\(\d+\))?\s*$/i;
const LINE_RE = /^(\d+)\s*x?\s+(.+)$/i;

export const BASICS = new Set([
  'plains', 'island', 'swamp', 'mountain', 'forest', 'wastes',
  'snow-covered plains', 'snow-covered island', 'snow-covered swamp',
  'snow-covered mountain', 'snow-covered forest', 'snow-covered wastes',
]);

export function normName(name) {
  return String(name || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/æ/gi, 'ae')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .split(/\s*\/\/?\s*/)[0]           // match split/MDFC cards on their front face
    .toLowerCase().replace(/\s+/g, ' ').trim();
}

function cleanName(rest) {
  let s = rest
    .replace(/\s*\^[^^]*\^\s*/g, ' ')          // Archidekt ^colour tags^
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')          // Archidekt [Category] tags
    .replace(/\s*\*[A-Z]+\*\s*/g, ' ')          // *F* foil / *E* etched markers
    .trim();
  let set = null, number = null;
  const m = s.match(/^(.*?)\s+\(([A-Za-z0-9]{2,6})\)(?:\s+(\S+))?\s*$/);
  if (m) { s = m[1]; set = m[2].toUpperCase(); number = m[3] || null; }
  return { name: s.trim(), set, number };
}

/**
 * Parse a card list.
 * Returns { cards: [{qty, name, set, section}], sections: Set }
 * section is 'commander' | 'main' | 'side' | 'maybe' | 'tokens'
 */
export function parseList(text) {
  const cards = [];
  let section = 'main';
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  for (let raw of lines) {
    const line = raw.trim();
    if (!line) { if (section === 'commander') section = 'main'; continue; } // blank line ends a commander block
    if (line.startsWith('#')) continue;
    const sec = line.match(SECTION_RE);
    if (sec) {
      const s = sec[1].toLowerCase();
      section = s.startsWith('command') ? 'commander'
        : s.startsWith('side') ? 'side'
        : (s.startsWith('maybe') || s.startsWith('consider')) ? 'maybe'
        : s.startsWith('token') ? 'tokens'
        : s.startsWith('compan') ? 'side' : 'main';
      continue;
    }
    if (line.startsWith('//')) continue;
    let qty = 1, rest = line;
    const m = line.match(LINE_RE);
    if (m) { qty = parseInt(m[1], 10); rest = m[2]; }
    const tagged = /\[[^\]]*\bcommander\b[^\]]*\]/i.test(rest); // Archidekt "[Commander{top}]" category
    const { name, set, number } = cleanName(rest);
    if (!name) continue;
    cards.push({ qty, name, set, number, section: tagged ? 'commander' : section });
  }
  return { cards };
}

/** Totals by normalised name. includeSections=null counts everything. */
export function tally(cards, includeSections = null) {
  const map = new Map();
  for (const c of cards) {
    if (includeSections && !includeSections.includes(c.section)) continue;
    const k = normName(c.name);
    const cur = map.get(k) || { name: c.name, qty: 0 };
    cur.qty += c.qty;
    map.set(k, cur);
  }
  return map;
}

export function deckCards(text) {
  // Deck = commander + main. Sideboard/maybeboard/tokens are ignored.
  return parseList(text).cards.filter(c => c.section === 'main' || c.section === 'commander');
}

export function countCards(cards) {
  return cards.reduce((n, c) => n + c.qty, 0);
}

// ---- spelling suggestions
const fold = (s) => normName(s).replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

/** Edit distance (with swapped neighbouring letters counting as one edit). Stops early once it passes max. */
export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}

/** The closest real card names to a misspelt one, best first. candidates: array of card names. */
export function suggestNames(name, candidates, limit = 3) {
  const q = fold(name);
  if (q.length < 3) return [];
  const max = q.length <= 5 ? 1 : q.length <= 10 ? 2 : 3;
  const flatQ = q.replace(/ /g, ''), out = [], seen = new Set();
  for (const c of candidates) {
    const k = fold(c);
    if (!k || seen.has(k)) continue;
    let d = editDistance(q, k, max);
    if (d > max) {
      const flatK = k.replace(/ /g, '');
      if (flatQ === flatK) d = 0;                                          // "Lordof the Pit"
      else if (q.length >= 6 && k.startsWith(q)) d = max;                  // cut short: "Lightning Bo"
      else if (Math.abs(flatQ.length - flatK.length) <= max && editDistance(flatQ, flatK, max) <= max) d = max;
      else continue;
    }
    seen.add(k);
    out.push({ name: c, d });
  }
  return out.sort((x, y) => x.d - y.d || x.name.length - y.name.length).slice(0, limit).map((x) => x.name);
}
