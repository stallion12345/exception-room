import assert from 'node:assert/strict';
import { applyActions, acknowledge, resolve } from './apply.js';
import { reconcile } from './reconcile.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';

const H = 3600e3;
const now = Date.now();
const a = buildSeed(now);
const b = buildProvenanceDemo(now);
const lots = [...a.lots, ...b.lots];
const reports = [...a.reports, ...b.reports];
const types = (acts) => acts.map((x) => `${x.type}:${x.lotId}`).sort();

// Guard: all seven lots must be present, or the lifecycle checks below prove nothing.
assert.deepEqual(lots.map((l) => l.id), ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7'], 'seed lots changed or missing');

// Opening creates exactly one incident per firing lot, each with the default owner.
let inc = applyActions([], reconcile(lots, reports, [], now), now);
assert.equal(inc.length, 3, 'expected exactly three incidents');
assert.deepEqual(inc.filter((i) => i.status === 'open').map((i) => i.lotId).sort(), ['L1', 'L4', 'L7']);
assert.ok(inc.every((i) => i.owner === 'Regional agronomist'), 'every incident needs the default owner');

// Running again changes nothing (no duplicates).
assert.deepEqual(reconcile(lots, reports, inc, now), []);

// Later, unacknowledged incidents escalate.
const later = now + 7 * H;
assert.deepEqual(types(reconcile(lots, reports, inc, later)), ['escalate:L1', 'escalate:L4', 'escalate:L7']);

// Acknowledging L1 stops its escalation only.
inc = acknowledge(inc, 'L1', now + 1 * H);
assert.deepEqual(types(reconcile(lots, reports, inc, later)), ['escalate:L4', 'escalate:L7']);

// Escalation happens once, and only for the incidents that were escalated.
inc = applyActions(inc, reconcile(lots, reports, inc, later), later);
assert.deepEqual(reconcile(lots, reports, inc, later), []);
assert.equal(inc.find((i) => i.lotId === 'L4').escalatedTo, 'Program manager');
assert.equal(inc.find((i) => i.lotId === 'L7').escalatedTo, 'Program manager');
assert.equal(inc.find((i) => i.lotId === 'L1').escalatedTo, null, 'acknowledged L1 must not be escalated');

// Resolving L7 closes it with the human reason, leaves the others open, and old reports cannot reopen it.
inc = resolve(inc, 'L7', later);
const l7 = inc.find((i) => i.lotId === 'L7');
assert.equal(l7.status, 'closed');
assert.equal(l7.closeReason, 'Resolved by a person');
assert.equal(inc.find((i) => i.lotId === 'L1').status, 'open');
assert.equal(inc.find((i) => i.lotId === 'L4').status, 'open');
assert.deepEqual(reconcile(lots, reports, inc, later), []);
assert.equal(inc.filter((i) => i.lotId === 'L7').length, 1, 'resolved L7 must not be duplicated');

console.log('Incident lifecycle behaves as expected.');
