// Tests the logic behind the resolver (dashboard.js) with a fixed clock and no Forge.
import assert from 'node:assert/strict';
import { acknowledge, resolve } from './apply.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import {
  addReport, buildView, hasOpenIncident, normalizeState, refreshState, MAX_REPORTS,
} from './dashboard.js';

const now = Date.parse('2026-12-09T12:00:00.000Z');
const a = buildSeed(now);
const b = buildProvenanceDemo(now);
const demo = () => ({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [] });
const view = (state, t = now) => buildView(refreshState(state, t).state, t);
const ids = (rows) => rows.map((r) => r.id);
const row = (v, id) => v.rows.find((r) => r.id === id);

// Fresh install: storage returns undefined, the page shows the empty state.
assert.deepEqual(normalizeState(undefined), { lots: [], reports: [], incidents: [] });
assert.deepEqual(buildView(normalizeState(undefined), now), { rows: [], open: [], atRiskKg: 0 });
assert.equal(refreshState(normalizeState(undefined), now).changed, false);

// Demo data: seven lots, L1/L4/L7 alert and sort first, 800 + 200 + 700 kg under active incidents.
const first = refreshState(demo(), now);
assert.equal(first.changed, true, 'first load opens incidents, so it must be saved');
const v = buildView(first.state, now);
assert.equal(v.rows.length, 7, 'seven lots expected');
assert.deepEqual(ids(v.rows).slice(0, 3), ['L1', 'L4', 'L7']);
assert.deepEqual(ids(v.rows).slice(3), ['L2', 'L3', 'L5', 'L6']);
assert.deepEqual(v.open.map((o) => o.lotId), ['L1', 'L4', 'L7']);
assert.equal(v.atRiskKg, 1700);
assert.ok(row(v, 'L1').note.startsWith('Regional agronomist; escalates to Program manager in '), row(v, 'L1').note);
assert.equal(row(v, 'L5').hoursLeft, 68);
assert.equal(row(v, 'L5').alert, false);
assert.match(row(v, 'L7').why, /Upstream/);
assert.match(row(v, 'L6').why, /Held/);

// A second load saves nothing (no duplicates, nothing to escalate yet).
assert.equal(refreshState(first.state, now).changed, false);

// Acknowledge L1: note changes; it does not escalate later, the others do.
const acked = { ...first.state, incidents: acknowledge(first.state.incidents, 'L1', now) };
assert.equal(row(buildView(acked, now), 'L1').note, 'Acknowledged by Regional agronomist');
const later = refreshState(acked, now + 7 * 3600e3);
assert.equal(later.changed, true);
const lv = buildView(later.state, now + 7 * 3600e3);
assert.equal(row(lv, 'L1').note, 'Acknowledged by Regional agronomist');
assert.equal(row(lv, 'L4').note, 'Escalated to Program manager');

// Resolve L7: it leaves the open list and the kg under active incidents drops.
const res = { ...first.state, incidents: resolve(first.state.incidents, 'L7', now) };
assert.deepEqual(buildView(res, now).open.map((o) => o.lotId), ['L1', 'L4']);
assert.equal(buildView(res, now).atRiskKg, 1000);
assert.equal(hasOpenIncident(res, 'L7'), false);
assert.equal(hasOpenIncident(res, 'L1'), true);
assert.equal(hasOpenIncident(res, 42), false);

// Live flips from spec.md section 4.
const flip = (state, lotId, category, reporter, t) => {
  const r = addReport(state, { lotId, category, reporter }, t);
  assert.equal(r.error, undefined);
  return r.state;
};
let s = demo();
assert.equal(row(view(s), 'L6').alert, false);
s = flip(s, 'L6', 'damage', 'Amina', now + 1000);
assert.equal(row(view(s, now + 1000), 'L6').alert, true, 'L6 should flip to ALERT');
s = flip(s, 'L2', 'delay', 'Amina', now + 2000);
assert.equal(row(view(s, now + 2000), 'L2').alert, true, 'L2 should flip to ALERT');
// "amina " is the same observer as "Amina": a lone observer must not make L3 fire.
let t3 = demo();
t3 = flip(t3, 'L3', 'heat', 'Amina', now + 1000);
t3 = flip(t3, 'L3', 'heat', ' amina ', now + 20000);   // 20 s later: a deliberate second report, not a double-click
assert.equal(row(view(t3, now + 20000), 'L3').alert, false);

// Server-side validation.
const base = demo();
const err = (payload) => addReport(base, payload, now).error;
assert.equal(err(undefined), 'Choose a lot.');
assert.equal(err(null), 'Choose a lot.');
assert.equal(err({ lotId: 'NOPE', category: 'heat', reporter: 'A' }), 'Choose a lot.');
assert.equal(err({ lotId: 7, category: 'heat', reporter: 'A' }), 'Choose a lot.');
assert.equal(err({ lotId: 'L1', category: 'blight', reporter: 'A' }), 'Choose a problem type.');
assert.equal(err({ lotId: 'L1', category: undefined, reporter: 'A' }), 'Choose a problem type.');
assert.equal(err({ lotId: 'L1', category: 'pest_damage', reporter: 'A' }), 'Choose a problem type.');
assert.equal(err({ lotId: 'L1', category: 'heat', reporter: '   ' }), 'Enter who observed this.');
assert.equal(err({ lotId: 'L1', category: 'heat', reporter: 12 }), 'Enter who observed this.');
assert.equal(err({ lotId: 'L1', category: 'heat' }), 'Enter who observed this.');
assert.match(err({ lotId: 'L1', category: 'heat', reporter: 'x'.repeat(41) }), /40 characters/);
assert.equal(err({ lotId: 'L1', category: 'heat', reporter: 'x'.repeat(40) }), undefined, '40 characters is allowed');
assert.equal(err({ lotId: 'L1', category: 'heat', reporter: ' ' + 'x'.repeat(40) + ' ' }), undefined, 'trimmed before the length check');

// A stored report is a clean 'post' report; the input state is not changed.
const before = JSON.stringify(base);
const added = addReport(base, { lotId: 'L1', category: 'heat', reporter: '  Zara  ' }, now).state;
assert.equal(JSON.stringify(base), before, 'addReport must not mutate its input');
const last = added.reports[added.reports.length - 1];
assert.equal(last.reporter, 'Zara');
assert.equal(last.stage, 'post');
assert.equal(last.lotId, 'L1');
assert.equal(last.at, new Date(now).toISOString());

// Cap: never more than 300 reports, the newest is kept, the oldest go first.
let big = demo();
for (let i = 0; i < 320; i++) big = addReport(big, { lotId: 'L1', category: 'damage', reporter: `P${i}` }, now + i).state;
assert.equal(big.reports.length, MAX_REPORTS);
assert.equal(big.reports[big.reports.length - 1].reporter, 'P319');
assert.equal(new Set(big.reports.map((r) => r.id)).size, MAX_REPORTS, 'report ids stay unique');

// An expired lot is shown without crashing and has no alert.
const old = { lots: [{ id: 'X', crop: 'tomato', qtyKg: 5, location: 'x', harvestedAt: new Date(now - 300 * 3600e3).toISOString() }], reports: [], incidents: [] };
assert.equal(row(view(old), 'X').hoursLeft, 0);
assert.equal(row(view(old), 'X').alert, false);

console.log('Dashboard logic behaves as expected.');
