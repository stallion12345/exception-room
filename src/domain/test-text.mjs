// Tests for the plural helper and for the wording the detector and the plot view produce:
// "1 report", "2 reports" (never "report(s)"), and shelf life always shown as an estimate ("est. 68 h of shelf life left").
import assert from 'node:assert/strict';
import { pluralize } from './text.js';
import { evaluateLot } from './detector.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { buildView, refreshState } from './dashboard.js';
import { buildPlotView, fieldFormOptions } from './plots.js';

const H = 3600e3;
const now = Date.parse('2026-12-09T12:00:00.000Z');
const ago = (h) => new Date(now - h * H).toISOString();
const lot = (extra = {}) => ({ id: 'A', crop: 'tomato', qtyKg: 100, location: 'x', harvestedAt: ago(100), ...extra });
const rp = (id, who, cat, h) => ({ id, lotId: 'A', stage: 'post', reporter: who, category: cat, at: ago(h) });

// ---------- pluralize ----------
assert.equal(pluralize(0, 'report'), '0 reports');
assert.equal(pluralize(1, 'report'), '1 report');
assert.equal(pluralize(2, 'report'), '2 reports');
assert.equal(pluralize(1, 'field report'), '1 field report');
assert.equal(pluralize(5, 'plot'), '5 plots');
assert.equal(pluralize(1, 'plot'), '1 plot');
assert.equal(pluralize(1, 'person', 'people'), '1 person');
assert.equal(pluralize(2, 'person', 'people'), '2 people');
assert.equal(pluralize(1, "'heat' report"), "1 'heat' report");
assert.equal(pluralize(3, "'heat' report"), "3 'heat' reports");
assert.doesNotThrow(() => pluralize(undefined, 'report'));
assert.doesNotThrow(() => pluralize(null, 'report'));
assert.doesNotThrow(() => pluralize(NaN, 'report'));

// ---------- The detector's reasons ----------
// held: singular and plural forms, no "(s)"
assert.equal(
  evaluateLot(lot(), [rp('a', 'Musa', 'delay', 3)], now).why,
  "Held: 1 'delay' report from 1 reporter; need 3 reports and 2 reporters."
);
assert.equal(
  evaluateLot(lot(), [rp('a', 'Musa', 'delay', 5), rp('b', 'Musa', 'delay', 4), rp('c', 'Musa', 'delay', 3)], now).why,
  "Held: 3 'delay' reports from 1 reporter; need 3 reports and 2 reporters."
);
assert.equal(
  evaluateLot(lot(), [rp('a', 'Musa', 'heat', 5), rp('b', 'Amina', 'heat', 3)], now).why,
  "Held: 2 'heat' reports from 2 reporters; need 3 reports and 2 reporters."
);
// fire: shelf life is an estimate, and the hours are spaced like the page shows them
assert.equal(
  evaluateLot(lot(), [rp('a', 'Musa', 'heat', 5), rp('b', 'Amina', 'heat', 4), rp('c', 'Musa', 'heat', 3)], now).why,
  "3 'heat' reports from 2 reporters in 24 h; est. 68 h of shelf life left, so 3 are enough to act."
);
assert.equal(evaluateLot(lot(), [], now).why, 'No reports in the last 24 h.');
assert.equal(evaluateLot(lot({ harvestedAt: ago(300) }), [], now).why, 'Estimated shelf life exhausted; record as a loss, not an alert.');

// ---------- The whole demo: no "(s)" anywhere a person reads, shelf life always an estimate ----------
{
  const a = buildSeed(now);
  const b = buildProvenanceDemo(now);
  const state = refreshState({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 1 }, now).state;
  const v = buildView(state, now);
  const texts = [];
  for (const r of v.rows) texts.push(r.why, r.reason, r.note, r.issueNote);
  for (const p of buildPlotView(state)) texts.push(p.note);
  const form = fieldFormOptions(state, now);
  for (const o of [...form.plots, ...form.categories, ...form.seen]) texts.push(o.label);
  for (const t of texts) {
    assert.doesNotMatch(String(t), /\w\(s\)/, `"(s)" left in: ${t}`);
  }
  // every reason that talks about hours of shelf life marks it as an estimate
  for (const r of v.rows) {
    for (const t of [r.why, r.reason]) {
      const m = String(t).match(/\d+\s?h of (\w+\s)?shelf life/i);
      if (m) assert.match(t, /est\. \d+ h of shelf life/, `shelf life not marked as an estimate in: ${t}`);
    }
  }
  assert.match(v.rows.find((r) => r.id === 'L1').reason, /est\. 68 h of shelf life left/);
  assert.match(v.rows.find((r) => r.id === 'L4').reason, /est\. 12 h of shelf life left/);
}

// ---------- The plot notes use the right singular and plural ----------
{
  const p = (id, plotId, who, cat, h) => ({ id, stage: 'field', plotId, reporter: who, category: cat, at: ago(h) });
  const plotOf = (state, id) => buildPlotView(state).find((x) => x.plotId === id);
  const withLot = (plotId) => ({ id: `L-${plotId}`, crop: 'tomato', plotId, qtyKg: 1, location: 'x', harvestedAt: ago(100) });

  // one report on a plot with a lot
  let s = { lots: [withLot('PA')], reports: [p('1', 'PA', 'Amina', 'pest_damage', 130)], incidents: [] };
  assert.match(plotOf(s, 'PA').note, /^1 field report, not corroborated yet\./);
  // two reports, the same observer twice: still not corroborated, and plural
  s = { lots: [withLot('PA')], reports: [p('1', 'PA', 'Amina', 'pest_damage', 130), p('2', 'PA', 'amina ', 'pest_damage', 120)], incidents: [] };
  assert.match(plotOf(s, 'PA').note, /^2 field reports, not corroborated yet\./);
  // none at all (the plot exists only because a lot came from it)
  s = { lots: [withLot('PA')], reports: [], incidents: [] };
  assert.match(plotOf(s, 'PA').note, /^0 field reports, not corroborated yet\./);
  // a plot with no lot yet
  s = { lots: [], reports: [p('1', 'PZ', 'Amina', 'pest_damage', 10)], incidents: [] };
  assert.match(plotOf(s, 'PZ').note, /^1 field report\. No lot has been harvested from this plot yet/);
  s = { lots: [], reports: [p('1', 'PZ', 'Amina', 'pest_damage', 10), p('2', 'PZ', 'Musa', 'pest_damage', 9)], incidents: [] };
  assert.match(plotOf(s, 'PZ').note, /^2 field reports\. No lot has been harvested from this plot yet/);
}

console.log('Plural wording and estimated shelf life behave as expected.');
