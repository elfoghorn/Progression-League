import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestNames, editDistance } from '../public/js/cardlist.js';

const NAMES = ['Lightning Bolt', 'Lightning Blast', 'Lord of the Pit', 'Juzám Djinn', 'Dark Ritual', 'Demonic Tutor', "Mishra's Factory", 'Fire // Ice', 'Island', 'Sol Ring', 'Su-Chi'];

test('edit distance counts swapped letters as one edit', () => {
  assert.equal(editDistance('bolt', 'blot', 3), 1);
  assert.equal(editDistance('ritual', 'ritaul', 3), 1);
  assert.equal(editDistance('abc', 'xyzxyz', 1), 2);   // stops early past max
});

test('suggests the right card for common misspellings', () => {
  assert.equal(suggestNames('Lightning Blot', NAMES)[0], 'Lightning Bolt');
  assert.equal(suggestNames('Lord of teh Pit', NAMES)[0], 'Lord of the Pit');
  assert.equal(suggestNames('Lordof the Pit', NAMES)[0], 'Lord of the Pit');
  assert.equal(suggestNames('Juzam Djin', NAMES)[0], 'Juzám Djinn');
  assert.equal(suggestNames('Mishras Factory', NAMES)[0], "Mishra's Factory");
  assert.equal(suggestNames('Demonic Tuter', NAMES)[0], 'Demonic Tutor');
  assert.equal(suggestNames('Lightning Bo', NAMES)[0], 'Lightning Bolt');
  assert.equal(suggestNames('Fir', NAMES)[0], 'Fire // Ice');
});

test('no suggestion for something unrelated', () => {
  assert.deepEqual(suggestNames('Made Up Card', NAMES), []);
  assert.deepEqual(suggestNames('Black Lotus', NAMES), []);
});

import { parseList } from '../public/js/cardlist.js';
test('reads set codes with any collector number, in any case', () => {
  const c = parseList("3 Gaea's Touch (drk) 77†\n5 Stone-Throwing Devils (arn) 33†\n1 Sol Ring (LEA) 274\n1 Island (LEA)\n2 Juzám Djinn").cards;
  assert.deepEqual(c.map((x) => [x.qty, x.name, x.set, x.number]), [
    [3, "Gaea's Touch", 'DRK', '77†'], [5, 'Stone-Throwing Devils', 'ARN', '33†'], [1, 'Sol Ring', 'LEA', '274'], [1, 'Island', 'LEA', null], [2, 'Juzám Djinn', null, null]]);
});
