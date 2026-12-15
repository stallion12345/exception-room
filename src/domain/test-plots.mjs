// Tests the field-report form logic and the plot view (plots.js). The detector's rules are NOT tested
// here or changed: these tests only check that the new input reaches them and the view reports them.
import assert from 'node:assert/strict';
import * as detector from './detector.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { buildView, refreshState } from './dashboard.js';
import {
  FIELD_CATEGORIES, FIELD_CATEGORY_LABELS, addFieldReport, buildPlotView, fieldFormOptions, plotIds,
} from './plots.js';

const H = 3600e3;
const DAY = 24 * H;
const now = Date.parse('2026-12-09T12:00:00.000Z');
const a = buildSeed(now);
const b = buildProvenanceDemo(now);
const demo = () => ({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 1 });
const plot = (state, id) => buildPlotView(state).find((p) => p.plotId === id);
const add = (state, payload, t = now) => {
  const r = addFieldReport(state, payload, t);
  assert.equal(r.error, undefined, `unexpected error: ${r.error}`);
  return r.state;
};
const alerting = (state, lotId, t = now) => buildView(refreshState(state, t).state, t).rows.find((r) => r.id === lotId).alert;

// ---------- The five problem types ----------
assert.deepEqual(FIELD_CATEGORIES, ['pest_damage', 'disease_signs', 'wet_harvest', 'late_harvest', 'rough_handling']);
for (const c of FIELD_CATEGORIES) assert.ok(FIELD_CATEGORY_LABELS[c], `label for ${c}`);

// ---------- Plots present in state ----------
assert.deepEqual(plotIds(demo()), ['P1', 'P2']);
assert.deepEqual(plotIds({ lots: [], reports: [], incidents: [] }), []);
assert.deepEqual(plotIds({ lots: [{ id: 'X', plotId: 'P9' }], reports: [{ stage: 'field', plotId: 'P3' }, { stage: 'post', plotId: 'P5' }, null], incidents: [] }), ['P3', 'P9'], 'lots and field reports count, post reports and junk do not');

// ---------- The plot view mirrors the detector (spec 3.4) ----------
{
  const view = buildPlotView(demo());
  assert.deepEqual(view.map((p) => p.plotId), ['P1', 'P2'], 'flagged plot first');
  const p1 = plot(demo(), 'P1');
  assert.equal(p1.flagged, true);
  assert.equal(p1.category, 'pest_damage');
  assert.equal(p1.count, 3);
  assert.equal(p1.observers, 2);
  assert.deepEqual(p1.lots, ['L7']);
  assert.match(p1.note, /3 'pest_damage' field reports from 2 observers/);
  assert.match(p1.note, /For L7, it lowers the bar by one report when the storage problem is 'damage'/);
  const p2 = plot(demo(), 'P2');
  assert.equal(p2.flagged, false);
  assert.equal(p2.count, 0);
  assert.equal(p2.fieldReports, 1);
  assert.match(p2.note, /not corroborated yet/);
  assert.match(p2.note, /2 different observers/);
}

// ---------- Wording: no diagnosis, no treatment, anywhere ----------
{
  const words = /dose|dosage|treat|spray|fungicide|pesticide|blight|mildew|rot\b|apply /i;
  const text = JSON.stringify([buildPlotView(demo()), fieldFormOptions(demo(), now), FIELD_CATEGORY_LABELS]);
  assert.ok(!words.test(text), `forbidden wording found: ${text.match(words)}`);
  assert.match(JSON.stringify(buildPlotView(demo())), /agronomist/);
}

// ---------- Form options ----------
{
  const o = fieldFormOptions(demo(), now);
  assert.deepEqual(o.plots.map((p) => p.value), ['P1', 'P2']);
  assert.equal(o.plots.find((p) => p.value === 'P2').label, 'P2 - L6 harvested 4.2 days ago');
  assert.deepEqual(o.categories.map((c) => c.value), FIELD_CATEGORIES);
  assert.deepEqual(o.seen.map((s) => s.value), ['0', '1', '2', '3', '4', '5', '6', '7']);
  // every option value the form can send is accepted by the backend validation
  for (const s of o.seen) {
    assert.equal(addFieldReport(demo(), { plotId: 'P1', category: 'wet_harvest', reporter: 'A', daysAgo: s.value }, now).error, undefined);
  }
  assert.equal(o.seen[0].label, 'Today');
  assert.equal(o.seen[1].label, '1 day ago');
  assert.equal(o.seen[5].label, '5 days ago');
  assert.deepEqual(fieldFormOptions({ lots: [], reports: [], incidents: [] }, now).plots, [], 'no plots: the form is hidden');
  const noLot = fieldFormOptions({ lots: [], reports: [{ stage: 'field', plotId: 'P3' }], incidents: [] }, now);
  assert.equal(noLot.plots[0].label, 'P3 - no lot yet');
  const badDate = fieldFormOptions({ lots: [{ id: 'Z', plotId: 'P4', harvestedAt: 'x' }], reports: [], incidents: [] }, now);
  assert.equal(badDate.plots[0].label, 'P4 - Z');
}

// ---------- Validation (same care as addReport) ----------
{
  const base = demo();
  const err = (p) => addFieldReport(base, p, now).error;
  const ok = { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 5 };
  assert.equal(err(undefined), 'Choose a plot.');
  assert.equal(err(null), 'Choose a plot.');
  assert.equal(err({ ...ok, plotId: 'P99' }), 'Choose a plot.');
  assert.equal(err({ ...ok, plotId: 2 }), 'Choose a plot.');
  assert.equal(err({ ...ok, plotId: undefined }), 'Choose a plot.');
  assert.equal(err({ ...ok, category: 'heat' }), 'Choose a problem type.', 'storage categories are not field categories');
  assert.equal(err({ ...ok, category: 'blight' }), 'Choose a problem type.');
  assert.equal(err({ ...ok, category: undefined }), 'Choose a problem type.');
  assert.equal(err({ ...ok, reporter: '   ' }), 'Enter who observed this.');
  assert.equal(err({ ...ok, reporter: 12 }), 'Enter who observed this.');
  assert.equal(err({ ...ok, reporter: undefined }), 'Enter who observed this.');
  assert.match(err({ ...ok, reporter: 'x'.repeat(41) }), /40 characters/);
  assert.equal(err({ ...ok, reporter: 'x'.repeat(40) }), undefined);
  assert.equal(err({ ...ok, reporter: ` ${'x'.repeat(40)} ` }), undefined, 'trimmed before the length check');
  for (const bad of [-1, 8, 1.5, 'abc', '', undefined, null, NaN, Infinity, {}]) {
    assert.equal(err({ ...ok, daysAgo: bad }), 'Choose when it was seen.', `daysAgo ${String(bad)}`);
  }
  for (const good of [0, 7, '5', ' 3 ']) assert.equal(err({ ...ok, daysAgo: good }), undefined, `daysAgo ${good}`);
}

// ---------- What is stored ----------
{
  const base = demo();
  const before = JSON.stringify(base);
  const next = add(base, { plotId: 'P2', category: 'disease_signs', reporter: '  Zara  ', daysAgo: '3' });
  assert.equal(JSON.stringify(base), before, 'input state is not mutated');
  const r = next.reports[next.reports.length - 1];
  assert.equal(r.stage, 'field');
  assert.equal(r.plotId, 'P2');
  assert.equal(r.lotId, undefined, 'field reports belong to a plot, not a lot');
  assert.equal(r.reporter, 'Zara');
  assert.equal(r.category, 'disease_signs');
  assert.equal(r.at, new Date(now - 3 * DAY).toISOString());
  assert.equal(next.epoch, 1, 'other state fields survive');
  // ids stay unique even for several reports in the same millisecond
  let s = demo();
  for (let i = 0; i < 5; i++) s = add(s, { plotId: 'P1', category: 'wet_harvest', reporter: `P${i}`, daysAgo: 2 });
  assert.equal(new Set(s.reports.map((x) => x.id)).size, s.reports.length);
}

// ---------- LIVE: a judge flips L6 by adding field evidence ----------
{
  // P2 has one pest_damage report (Musa, 5 days ago). L6 has two damage reports and needs 3: quiet.
  let s = demo();
  assert.equal(alerting(s, 'L6'), false);
  assert.equal(plot(s, 'P2').flagged, false);

  // A second observer, seen 5 days ago (before L6 was harvested 4.2 days ago): P2 is corroborated, L6 needs 2.
  s = add(s, { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 5 });
  const p2 = plot(s, 'P2');
  assert.equal(p2.flagged, true);
  assert.equal(p2.count, 2);
  assert.equal(p2.observers, 2);
  assert.deepEqual(p2.lots, ['L6']);
  assert.equal(alerting(s, 'L6'), true, 'L6 flips to ALERT');
  const incident = refreshState(s, now).state.incidents.find((i) => i.lotId === 'L6');
  assert.match(incident.why, /Upstream: 2 'pest_damage' field reports from 2 observers on plot P2/);
  // the plot that was already flagged is untouched
  assert.equal(plot(s, 'P1').count, 3);
  assert.equal(plot(s, 'P1').observers, 2);
}

// ---------- The honest limits of the live demo (the detector's rules, unchanged) ----------
{
  // Seen "today": it is AFTER the lots were harvested, so it cannot lower any bar.
  const today = add(demo(), { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 0 });
  assert.equal(plot(today, 'P2').flagged, false);
  assert.equal(alerting(today, 'L6'), false);
  assert.equal(plot(today, 'P2').fieldReports, 2, 'it is still recorded');
  // Seen 4 days ago = 96 h, i.e. 4 h after L6 was harvested (100 h ago): also too late.
  assert.equal(alerting(add(demo(), { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 4 }), 'L6'), false);
  // The same person under two spellings is one observer.
  let one = add(demo(), { plotId: 'P2', category: 'pest_damage', reporter: 'Musa', daysAgo: 5 });
  one = add(one, { plotId: 'P2', category: 'pest_damage', reporter: ' musa ', daysAgo: 6 });
  assert.equal(plot(one, 'P2').flagged, false);
  assert.equal(alerting(one, 'L6'), false);
  // Two different problems are not pooled.
  const mixed = add(demo(), { plotId: 'P2', category: 'wet_harvest', reporter: 'Amina', daysAgo: 5 });
  assert.equal(plot(mixed, 'P2').flagged, false);
  assert.equal(alerting(mixed, 'L6'), false);
  // A new problem type can corroborate on its own and flag the plot.
  let wet = add(demo(), { plotId: 'P2', category: 'wet_harvest', reporter: 'Amina', daysAgo: 5 });
  wet = add(wet, { plotId: 'P2', category: 'wet_harvest', reporter: 'Ibrahim', daysAgo: 6 });
  assert.equal(plot(wet, 'P2').flagged, true);
  assert.equal(plot(wet, 'P2').category, 'wet_harvest');
  // A flagged plot lowers the bar only for the storage problems it is paired with (UPSTREAM_AMPLIFIES).
  assert.equal(alerting(wet, 'L6'), detector.amplifies('wet_harvest', 'damage'));
}

// ---------- Plots without lots, and lots on one plot ----------
{
  const lone = { lots: [], reports: [], incidents: [] };
  assert.deepEqual(buildPlotView(lone), []);
  const noLot = { lots: [], reports: [{ id: 'f', stage: 'field', plotId: 'P3', reporter: 'A', category: 'pest_damage', at: new Date(now).toISOString() }], incidents: [] };
  const v = buildPlotView(noLot);
  assert.equal(v[0].flagged, false);
  assert.deepEqual(v[0].lots, []);
  assert.match(v[0].note, /No lot has been harvested from this plot yet/);
  assert.equal(addFieldReport(noLot, { plotId: 'P3', category: 'pest_damage', reporter: 'B', daysAgo: 1 }, now).error, undefined, 'a plot that has only field reports can still be chosen');

  // two lots from one plot: harvested before vs after the evidence
  const at = (h) => new Date(now - h * H).toISOString();
  const state = {
    lots: [
      { id: 'E1', crop: 'tomato', plotId: 'PX', qtyKg: 1, location: 'x', harvestedAt: at(100) },
      { id: 'E2', crop: 'tomato', plotId: 'PX', qtyKg: 1, location: 'x', harvestedAt: at(400) },
    ],
    reports: [
      { id: 'a', stage: 'field', plotId: 'PX', reporter: 'A', category: 'pest_damage', at: at(150) },
      { id: 'b', stage: 'field', plotId: 'PX', reporter: 'B', category: 'pest_damage', at: at(140) },
    ],
    incidents: [],
  };
  const px = buildPlotView(state)[0];
  assert.equal(px.flagged, true);
  assert.deepEqual(px.lots, ['E1', 'E2']);
  assert.match(px.note, /For E1, it lowers/, 'only the lot whose harvest those reports precede is named');
  assert.ok(!/E2/.test(px.note.split('For ')[1]));
}

// ---------- Cap ----------
{
  let s = demo();
  for (let i = 0; i < 320; i++) s = add(s, { plotId: 'P1', category: 'late_harvest', reporter: `S${i}`, daysAgo: 3 }, now + i);
  assert.equal(s.reports.length, 300);
  assert.equal(s.reports[s.reports.length - 1].reporter, 'S319');
}

console.log('Field reports and plot view behave as expected.');
