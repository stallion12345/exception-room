import assert from 'node:assert/strict';
import { evaluateLot } from './detector.js';
import { reconcile } from './reconcile.js';
import { buildProvenanceDemo } from './seed.js';

const H = 3600e3;
const now = Date.now();
const iso = (h) => new Date(now + h * H).toISOString();
const types = (acts) => acts.map((a) => `${a.type}:${a.lotId}`).sort();
const { lots, reports } = buildProvenanceDemo(now);
const r = Object.fromEntries(lots.map((l) => [l.id, evaluateLot(l, reports, now)]));

// Same lot, same storage reports: the clean plot stays quiet, the flagged plot fires
assert.equal(r.L6.need, 3);
assert.equal(r.L6.fire, false);
assert.equal(r.L7.need, 2);
assert.equal(r.L7.fire, true);
assert.ok(r.L7.why.includes('Upstream'), 'alert must cite the field evidence');
console.log('L6 (clean plot):  ', r.L6.why);
console.log('L7 (flagged plot):', r.L7.why);

// The bar never drops below two reports, even on a flagged plot
const urgent = { id: 'F', crop: 'leafy_greens', plotId: 'P1', qtyKg: 1, location: 'x',
                 harvestedAt: new Date(now - 60 * H).toISOString() };
assert.equal(evaluateLot(urgent, reports, now).need, 2);

// Field evidence recorded AFTER harvest does not count toward that lot
const early = { id: 'E', crop: 'tomato', plotId: 'P1', qtyKg: 1, location: 'x',
                harvestedAt: new Date(now - 150 * H).toISOString() };
assert.equal(evaluateLot(early, reports, now).upstream, null);

// Through reconciliation: only L7 opens an incident
assert.deepEqual(types(reconcile(lots, reports, [], now)), ['open:L7']);

// After a closure, plot history still counts but fresh storage reports are required
const closed = { lotId: 'L7', status: 'closed', openedAt: iso(-12), closedAt: iso(-1) };
assert.deepEqual(types(reconcile(lots, reports, [closed], now)), []);
const fresh = [
  { id: 'n1', lotId: 'L7', stage: 'post', reporter: 'Musa', category: 'damage', at: iso(-0.5) },
  { id: 'n2', lotId: 'L7', stage: 'post', reporter: 'Ibrahim', category: 'damage', at: iso(-0.4) },
];
assert.deepEqual(types(reconcile(lots, [...reports, ...fresh], [closed], now)), ['open:L7']);

console.log('\nProvenance behaves as expected.');