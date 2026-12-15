// Tests for NEXT_STEPS, the "Suggested next steps" checklist: exactly 3 short general handling steps for each
// storage problem, shown on the alert cards (through the view model) and in the Jira issue description.
// The wording of each step is a draft the product owner will review, so these tests pin the STRUCTURE and the
// safety rules (no chemicals, doses or diagnoses, always labelled), not the sentences.
import assert from 'node:assert/strict';
import { CATEGORIES } from './apply.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { buildView, refreshState } from './dashboard.js';
import { buildIssuePayload } from './jira.js';
import { CHECKLIST_LABEL, CHECKLIST_TITLE, NEXT_STEPS, stepsFor } from './steps.js';

const now = Date.parse('2026-12-09T12:00:00.000Z');

// The words that must never appear in a step (whole words, any case). The first line is the agreed list; the
// second line is the wider safety net from the earlier rules: no treatments, diagnoses or disease names.
const FORBIDDEN_AGREED = /\b(chemicals?|spray\w*|pesticides?|fungicides?|insecticides?|herbicides?|doses?|dosage|dilute\w*|ml|mg)\b/i;
const FORBIDDEN_WIDER = /\b(treat\w*|diagnos\w*|blight|mildew|disease\w*|antibiotic\w*|ppm|litres?|liters?)\b/i;
const safe = (text) => !FORBIDDEN_AGREED.test(text) && !FORBIDDEN_WIDER.test(text);

// The scanner itself works (so a pass really means something).
for (const bad of ['Spray the crates', 'Use a fungicide', 'Mix 5 ml in water', 'Apply 2 mg', 'Check the dosage', 'Dilute it', 'a Chemical wash', 'Treat the lot']) {
  assert.ok(!safe(bad), `the scanner should reject: ${bad}`);
}
for (const ok of ['Move the lot to shade.', 'Check for mould or soft spots.', 'Handle gently and avoid overfilled crates.', 'html and mgmt are not the words']) {
  assert.ok(safe(ok), `the scanner should allow: ${ok}`);
}

// ---------- Title and label ----------
assert.equal(CHECKLIST_TITLE, 'Suggested next steps');
assert.equal(CHECKLIST_LABEL, 'General handling checklist, not agronomic advice. Confirm with your extension officer.');
assert.ok(safe(CHECKLIST_TITLE) && safe(CHECKLIST_LABEL));

// ---------- The steps ----------
assert.deepEqual(Object.keys(NEXT_STEPS).sort(), [...CATEGORIES].sort(), 'one checklist for each storage problem, and no others');
for (const c of CATEGORIES) {
  const steps = NEXT_STEPS[c];
  assert.ok(Array.isArray(steps), `${c}: a list`);
  assert.equal(steps.length, 3, `${c}: exactly 3 steps`);
  assert.equal(new Set(steps).size, 3, `${c}: no repeated step`);
  for (const s of steps) {
    assert.equal(typeof s, 'string');
    assert.ok(s.trim() === s && s.length >= 10 && s.length <= 90, `${c}: a short sentence, got "${s}"`);
    assert.ok(safe(s), `${c}: forbidden word in "${s}"`);
  }
}
// The lists cannot be changed from outside.
assert.ok(Object.isFrozen(NEXT_STEPS) && CATEGORIES.every((c) => Object.isFrozen(NEXT_STEPS[c])));

// ---------- stepsFor ----------
for (const c of CATEGORIES) assert.deepEqual(stepsFor(c), NEXT_STEPS[c]);
for (const odd of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '', undefined, null, 7, 'HEAT', 'blight']) {
  const s = stepsFor(odd);
  assert.ok(Array.isArray(s) && s.length === 3, `a generic list of 3 for ${String(odd)}`);
  assert.ok(s.every(safe));
}
const copy = stepsFor('heat');
copy.push('tampered');
assert.ok(!NEXT_STEPS.heat.includes('tampered') && NEXT_STEPS.heat.length === 3, 'callers get a copy');

// ---------- On the alert cards (the view model) ----------
{
  const a = buildSeed(now);
  const b = buildProvenanceDemo(now);
  const state = refreshState({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 1 }, now).state;
  const v = buildView(state, now);
  const row = (id) => v.rows.find((r) => r.id === id);
  assert.deepEqual(row('L1').steps, NEXT_STEPS.heat);
  assert.deepEqual(row('L4').steps, NEXT_STEPS.delay);
  assert.deepEqual(row('L7').steps, NEXT_STEPS.damage);
  for (const id of ['L2', 'L3', 'L5', 'L6']) assert.deepEqual(row(id).steps, [], `${id} is quiet: no checklist`);
  for (const o of v.open) assert.deepEqual(o.steps, row(o.lotId).steps, `${o.lotId} open entry carries the checklist`);
}

// ---------- In the Jira issue description ----------
{
  const lot = { id: 'L1', crop: 'tomato', qtyKg: 800, location: 'Kano Aggregation Point', harvestedAt: new Date(now - 100 * 3600e3).toISOString() };
  const config = { projectKey: 'EX', issueTypeId: '10001' };
  const incident = (category) => ({
    id: 'L1-i1', lotId: 'L1', status: 'open', category, reportCount: 3, why: `3 '${category}' reports from 2 reporters in 24 h.`,
    qtyKg: 800, owner: 'Regional agronomist', escalateAt: new Date(now + 6 * 3600e3).toISOString(),
  });
  const walk = (node, out = []) => { out.push(node); (node.content || []).forEach((n) => walk(n, out)); return out; };
  for (const c of [...CATEGORIES, 'something-new']) {
    const doc = buildIssuePayload(incident(c), lot, config).fields.description;
    assert.equal(doc.type, 'doc');
    const nodes = walk(doc);
    for (const n of nodes) if (n.type === 'text') assert.ok(n.text.length > 0, 'no empty ADF text');
    const texts = nodes.filter((n) => n.type === 'text').map((n) => n.text);
    // the heading and the label are their own paragraphs, exactly as in the app
    assert.ok(texts.includes(CHECKLIST_TITLE), `${c}: the heading "${CHECKLIST_TITLE}" is in the description`);
    assert.ok(texts.includes(CHECKLIST_LABEL), `${c}: the label is in the description`);
    for (const step of stepsFor(c)) assert.ok(texts.includes(step), `${c}: step missing from the Jira description: ${step}`);
    // the steps are a real bullet list of 3 items, after the facts and after the heading and label
    const lists = nodes.filter((n) => n.type === 'bulletList');
    assert.equal(lists.length, 2, `${c}: the facts list and the steps list`);
    assert.equal(lists[1].content.length, 3, `${c}: 3 steps in the list`);
    const order = texts.indexOf(CHECKLIST_TITLE) < texts.indexOf(CHECKLIST_LABEL) && texts.indexOf(CHECKLIST_LABEL) < texts.indexOf(stepsFor(c)[0]);
    assert.ok(order, `${c}: heading, then label, then the steps`);
    // The fixed disclaimer sentence says "not a diagnosis"; that negation is the only allowed use of the word.
    assert.ok(safe(texts.join(' | ').replace(/not a diagnosis/g, '').replace(/Regional agronomist/g, 'owner')), `${c}: forbidden wording in the Jira description`);
  }
}

console.log('Suggested next steps behave as expected.');
