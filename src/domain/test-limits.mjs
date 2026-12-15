// Guards the "limits" text (README, spec, Devpost draft) and the manifest: what the app does not do, how late an
// escalation can be, what is still roadmap, and which sources the write-up may quote. Source scan, like
// test-copy.mjs: it stops honest wording from being lost in later edits.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const docs = {
  'README.md': read('../../README.md'),
  'docs/spec.md': read('../../../docs/spec.md'),
  'docs/devpost.md': read('../../../docs/devpost.md'),
};
const manifest = read('../../manifest.yml');
const devpost = docs['docs/devpost.md'];

// ---------- Part 4: the scheduled trigger ----------
assert.match(manifest, /scheduledTrigger:/);
assert.match(manifest, /interval: hour\b/);
assert.doesNotMatch(manifest, /fiveMinute\s*$/m, 'the interval is hourly, not five-minute');
for (const [name, text] of Object.entries(docs)) {
  assert.match(text, /Escalation can be up to about an hour late\./, `${name}: the hourly delay`);
  assert.match(text, /Escalation is a state change plus a Jira comment; nothing is sent to anyone\./, `${name}: nothing is sent to anyone`);
  assert.match(text, /A dashboard load also re-checks\./, `${name}: a dashboard load also re-checks`);
  assert.doesNotMatch(text, /\b5 minutes late\b|a few minutes late/i, `${name}: no old five-minute delay claim`);
}

// ---------- Part 5a: the roadmap, in all three documents ----------
const ROADMAP = [
  /severity and duration on reports/i,
  /evidence photos and measurements/i,
  /temperature and humidity inputs/i,
  /separating evidence confidence, deterioration risk and urgency/i,
  /verification request for a single credible critical report/i,
  /recorded interventions and outcomes/i,
  /crop- and variety-specific shelf-life estimates/i,
  /agronomist-reviewed response guidance/i,
];
for (const [name, text] of Object.entries(docs)) {
  assert.match(text, /Roadmap, not built/, `${name}: the roadmap heading`);
  const from = text.search(/Roadmap, not built/);
  const section = text.slice(from, from + 1800);
  for (const item of ROADMAP) assert.match(section, item, `${name}: roadmap item ${item}`);
}

// ---------- Part 5b: the extra limits, in all three documents ----------
for (const [name, text] of Object.entries(docs)) {
  assert.match(text, /decision support from human observations, not measurement or prediction/i, `${name}: decision support limit`);
  assert.match(text, /quantities are covered by incidents, not confirmed loss/i, `${name}: quantities limit`);
  assert.match(
    text,
    /upstream-to-storage table is a hypothesis for a small set of pairs, defined by (me|the product owner), not validated/i,
    `${name}: the pairing table is a hypothesis`
  );
  assert.match(text, /observer names are typed text/i, `${name}: observer names are typed text`);
  assert.match(text, /illustrative defaults, not field-calibrated/i, `${name}: shelf-life table description`);
}

// ---------- Part 5c: the Devpost sources (the author must open and verify each paper before quoting) ----------
// (1) Kitinoja and Odeyemi (2019): ONE study's range, with other studies reporting different figures.
assert.match(devpost, /Kitinoja and Odeyemi \(2019\)/);
assert.match(devpost, /Journal of Horticulture and Postharvest Research/);
assert.match(devpost, /Nigeria, Rwanda and India/);
assert.match(devpost, /roughly 10 to 40 percent of tomatoes between (the )?farm and (the )?retail market/i);
assert.match(devpost, /poor handling and lack of storage/i);
assert.match(devpost, /one study's range/i);
assert.match(devpost, /other studies report different figures/i);
// (2) Etebu, Nwauzoma and Bawo (2013): pre-harvest practices can affect postharvest outcomes (the provenance idea).
assert.match(devpost, /Etebu, Nwauzoma and Bawo \(2013\)/);
assert.match(devpost, /Postharvest spoilage of tomato and control strategies in Nigeria/);
assert.match(devpost, /Journal of Biology, Agriculture and Healthcare 3\(10\)/);
assert.match(devpost, /pre-harvest production practices can affect postharvest outcomes/i);
// Neither paper is quoted as verified: a visible reminder sits next to each.
assert.ok((devpost.match(/\[VERIFY BEFORE QUOTING/g) || []).length >= 2, 'a verify reminder for each paper');
// Only the two given sources were added. The one remaining [SOURCE NEEDED: ...] is for the shelf-life defaults.
{
  const needed = devpost.match(/\[SOURCE NEEDED:[^\]]*\]/g) || [];
  assert.equal(needed.length, 1, `exactly one [SOURCE NEEDED: ...] should remain, found ${needed.length}`);
  assert.match(needed[0], /shelf-life/i, 'and it is the one for the shelf-life defaults');
}
// The loss range is attributed, never stated as the app's own finding.
assert.doesNotMatch(devpost, /\b(our|my) (data|research) (shows|found)/i);

console.log('Limits wording behaves as expected.');
