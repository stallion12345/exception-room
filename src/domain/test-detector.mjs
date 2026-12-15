import assert from 'node:assert/strict';
import { evaluateLot } from './detector.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';

const H = 3600e3;
const now = Date.now();
const { lots, reports } = buildSeed(now);

// Expected outcome for every seeded lot (spec.md section 4, L1 to L5).
const expected = { L1: true, L2: false, L3: false, L4: true, L5: false };

// Fails loudly if a seed lot goes missing or is added (a loop over lots cannot notice that).
assert.deepEqual(lots.map((l) => l.id), Object.keys(expected), 'seed lots changed or missing');

// Fails loudly if seed reports vanish: r1 to r14, each attached to a known lot.
assert.deepEqual(
  reports.map((r) => r.id),
  Array.from({ length: 14 }, (_, i) => `r${i + 1}`),
  'seed reports r1 to r14 changed or missing'
);
assert.ok(reports.every((r) => lots.some((l) => l.id === r.lotId)), 'a seed report points at an unknown lot');
// L5 must exist and must carry its three old reports, otherwise "quiet" would be quiet for the wrong reason.
assert.equal(reports.filter((r) => r.lotId === 'L5').length, 3, 'L5 must have reports r12 to r14');

// Provenance demo: L6, L7, field reports f1 to f4, post reports p1 to p4.
const prov = buildProvenanceDemo(now);
assert.deepEqual(prov.lots.map((l) => l.id), ['L6', 'L7'], 'provenance lots changed or missing');
assert.deepEqual(prov.reports.map((r) => r.id).sort(), ['f1', 'f2', 'f3', 'f4', 'p1', 'p2', 'p3', 'p4'],
  'provenance reports changed or missing');

for (const lot of lots) {
  const r = evaluateLot(lot, reports, now);
  console.log(lot.id, lot.crop, 'fire=' + r.fire, '|', r.why);
  assert.equal(r.fire, expected[lot.id], `${lot.id} behaved wrongly`);
}
console.log('\nAll scenarios behave as expected.');

// --- edge cases ---
const mk = (id, crop, ageH) => ({
  id, crop, qtyKg: 1, location: 'x', harvestedAt: new Date(now - ageH * H).toISOString(),
});
const rp = (id, lotId, reporter, category, hAgo) => ({
  id, lotId, reporter, category, at: new Date(now - hAgo * H).toISOString(),
});

// A report exactly 24h old counts.
let e = evaluateLot(mk('E1', 'tomato', 100),
  [rp('a', 'E1', 'A', 'heat', 24), rp('b', 'E1', 'B', 'heat', 5), rp('c', 'E1', 'A', 'heat', 1)], now);
assert.equal(e.fire, true, 'report exactly at the window edge should count');

// A report 24.01h old does not.
e = evaluateLot(mk('E2', 'tomato', 100),
  [rp('a', 'E2', 'A', 'heat', 24.01), rp('b', 'E2', 'B', 'heat', 5), rp('c', 'E2', 'A', 'heat', 1)], now);
assert.equal(e.fire, false, 'report outside the window should not count');

// Future-dated reports are ignored.
e = evaluateLot(mk('E3', 'tomato', 100),
  [rp('a', 'E3', 'A', 'heat', -5), rp('b', 'E3', 'B', 'heat', -4), rp('c', 'E3', 'A', 'heat', -3)], now);
assert.equal(e.fire, false, 'future-dated reports should be ignored');

// Unknown crop: no crash, no fire (even with plenty of reports).
e = evaluateLot(mk('E4', 'dragonfruit', 10),
  [rp('a', 'E4', 'A', 'heat', 3), rp('b', 'E4', 'B', 'heat', 2), rp('c', 'E4', 'C', 'heat', 1)], now);
assert.equal(e.fire, false, 'unknown crop should not fire');

// Expired lot (200h old tomato, 168h shelf life): does not fire.
e = evaluateLot(mk('E5', 'tomato', 200),
  [rp('a', 'E5', 'A', 'heat', 3), rp('b', 'E5', 'B', 'heat', 2), rp('c', 'E5', 'C', 'heat', 1)], now);
assert.equal(e.fire, false, 'expired lot should not alert');

console.log('Edge cases pass.');
