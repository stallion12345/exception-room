// Tests the plain-language wording the page shows (row.reason). These words only DESCRIBE what the
// detector decided; no test here changes or checks a rule (those live in the other suites).
import assert from 'node:assert/strict';
import { resolve } from './apply.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { addReport, buildView, plainWording, quietReason, refreshState } from './dashboard.js';

const H = 3600e3;
const now = Date.parse('2026-12-09T12:00:00.000Z');
const a = buildSeed(now);
const b = buildProvenanceDemo(now);
const demo = () => ({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [] });
const view = (state, t = now) => buildView(refreshState(state, t).state, t);
const row = (v, id) => v.rows.find((r) => r.id === id);

// ---------- plainWording ----------
assert.equal(plainWording("3 'heat' reports from 2 reporters in 24h; 68h of shelf life left"), "3 'heat' reports from 2 observers in 24 h; 68 h of shelf life left");
assert.equal(plainWording('1 reporter(s)'), '1 observer(s)');
assert.equal(plainWording('one reporter'), 'one observer');
assert.equal(plainWording(undefined), '');
assert.equal(plainWording(null), '');
assert.equal(plainWording('shell'), 'shell', 'letters before an h are left alone');

// ---------- Alerts and quiet lots on the demo data ----------
const v = view(demo());
assert.equal(row(v, 'L1').reason, "3 'heat' reports from 2 observers in 24 h; est. 68 h of shelf life left, so 3 are enough to act.");
assert.match(row(v, 'L4').reason, /^2 'delay' reports from 2 observers in 24 h; est\. 12 h of shelf life left/);
assert.match(row(v, 'L7').reason, /Upstream: 3 'pest_damage' field reports from 2 observers on plot P1/);
assert.match(row(v, 'L7').reason, /plausible amplifier of 'damage' problems, so one fewer report was needed\. This is a hypothesis, not a prediction\./, 'the alert names the pair');
assert.equal(row(v, 'L2').reason, "3 'delay' reports, but all from the same observer. At least 2 different observers must agree.");
assert.equal(row(v, 'L3').reason, '3 reports in the last 24 hours, but spread across 3 different problems. Only reports of the same problem add up.');
assert.equal(row(v, 'L5').reason, 'Nothing reported in the last 24 hours.');
assert.equal(row(v, 'L6').reason, "2 'damage' reports so far; 3 are needed with this much estimated shelf life left, from at least 2 observers.");

// No row ever shows the word "reporter" (the page says "observers").
for (const r of v.rows) assert.ok(!/reporter/i.test(r.reason), `${r.id}: ${r.reason}`);

// Every quiet lot has a non-empty reason, every alert too.
assert.ok(v.rows.every((r) => typeof r.reason === 'string' && r.reason.length > 10));

// The raw `why` is unchanged (it still feeds Jira and the stored incident).
assert.match(row(v, 'L1').why, /2 reporters/);

// ---------- The reason follows the data ----------
{
  // One more observer on L2: it becomes an alert and the reason is the alert text.
  const s = addReport(demo(), { lotId: 'L2', category: 'delay', reporter: 'Amina' }, now + 1000).state;
  const after = view(s, now + 1000);
  assert.equal(row(after, 'L2').alert, true);
  assert.match(row(after, 'L2').reason, /^4 'delay' reports from 2 observers/);

  // A single report: the singular form, and the "still short" wording.
  const one = { lots: [a.lots[1]], reports: [{ id: 'x', lotId: 'L2', stage: 'post', reporter: 'Musa', category: 'delay', at: new Date(now - H).toISOString() }], incidents: [] };
  assert.equal(row(view(one), 'L2').reason, "1 'delay' report so far; 3 are needed with this much estimated shelf life left, from at least 2 observers.");

  // After a person resolves L1 its old reports no longer count: the page says so instead of looking broken.
  const opened = refreshState(demo(), now).state;
  const resolved = { ...opened, incidents: resolve(opened.incidents, 'L1', now + 1000) };
  const rv = buildView(resolved, now + 2000);
  assert.equal(row(rv, 'L1').alert, false);
  assert.match(row(rv, 'L1').reason, /^Resolved\. Reports from before it was closed no longer count/);

  // Lot problems that are not about reports.
  const expired = { lots: [{ id: 'X', crop: 'tomato', qtyKg: 1, location: 'x', harvestedAt: new Date(now - 300 * H).toISOString() }], reports: [], incidents: [] };
  assert.equal(row(view(expired), 'X').reason, 'Estimated shelf life has run out, so this is recorded as a loss, not an alert.');
  const unknown = { lots: [{ id: 'U', crop: 'dragonfruit', qtyKg: 1, location: 'x', harvestedAt: new Date(now).toISOString() }], reports: [], incidents: [] };
  assert.match(row(view(unknown), 'U').reason, /No shelf-life data for 'dragonfruit'/);
  const noDate = { lots: [{ id: 'N', crop: 'tomato', qtyKg: 1, location: 'x' }], reports: [], incidents: [] };
  assert.match(row(view(noDate), 'N').reason, /harvest date/);
}

// ---------- quietReason on hand-made evaluations ----------
assert.equal(quietReason({ remainingHours: 50, fire: true }, false), 'Enough matching reports have arrived. An incident opens on the next check.');
assert.equal(quietReason({ remainingHours: 50, fire: false, reportCount: 0 }), 'Nothing reported in the last 24 hours.');
assert.match(quietReason({ remainingHours: 50, fire: false, reportCount: 2, need: 4, category: 'heat', categoryCount: 2, recentCount: 5 }), /^5 reports in the last 24 hours, but spread across 2 different problems/);

console.log('Display wording behaves as expected.');
