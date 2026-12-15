// Guards the wording decisions (copy) in the page, the README and the write-up, by scanning the source text.
// These are not logic tests: they stop an old phrase creeping back in after an edit.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const files = {
  'src/frontend/index.jsx': read('../frontend/index.jsx'),
  'README.md': read('../../README.md'),
  'docs/spec.md': read('../../../docs/spec.md'),
  'docs/devpost.md': read('../../../docs/devpost.md'),
  'docs/video-script.md': read('../../../docs/video-script.md'),
  'docs/submission-checklist.md': read('../../../docs/submission-checklist.md'),
};
const manifest = read('../../manifest.yml');

// Matches of `re` whose sentence has no negation before them ("does not claim to prevent losses" is allowed).
function affirmativeClaims(text, re) {
  const out = [];
  for (const m of text.matchAll(re)) {
    const sentenceStart = Math.max(text.lastIndexOf('.', m.index - 1), text.lastIndexOf('\n', m.index - 1), -1) + 1;
    const before = text.slice(sentenceStart, m.index);
    if (!/\b(not|never|no|nor|cannot)\b|n't\b/i.test(before)) out.push(m[0]);
  }
  return out;
}
const jsx = files['src/frontend/index.jsx'];
const readme = files['README.md'];

for (const [name, text] of Object.entries(files)) {
  // The quantity is a lot's size covered by an incident, never "at risk" and never a confirmed loss.
  assert.doesNotMatch(text, /(kg|kilograms) at risk|quantity at risk/i, `${name} still says "at risk" for the quantity`);
  assert.doesNotMatch(text, /Optional: get a Jira issue/, `${name} still calls the Jira banner optional`);
  // Shelf life hours are always marked as an estimate ("est. 68 h of shelf life left").
  assert.doesNotMatch(text, /(?<!est\. )(?<!\d)\d+\s?h of (the )?shelf life/i, `${name} shows shelf life hours without "est."`);
  // Plurals are handled ("1 field report", "2 field reports"), never "report(s)".
  assert.doesNotMatch(text, /\b(report|plot|lot|reporter|observer|issue)\(s\)/i, `${name} still uses "(s)"`);
  // The app helps teams act in time; it never claims to prevent losses. Saying it does NOT is fine and wanted,
  // so only an affirmative claim fails (no "not", "never", "no" or "n't" earlier in the same sentence).
  assert.deepEqual(affirmativeClaims(text, /\b(prevent|avoid)(s|ed|ing)?\s+(any\s+|the\s+|all\s+)?(post-?harvest\s+)?(produce\s+)?(loss(es)?|spoilage|waste)\b/gi), [], `${name} claims to prevent or avoid losses`);
}
for (const name of ['README.md', 'docs/spec.md', 'docs/devpost.md']) {
  assert.match(files[name], /helps teams act in time on corroborated warnings/i, `${name}: the agreed wording`);
  assert.match(files[name], /illustrative defaults, not field-calibrated/i, `${name}: how the shelf-life table is described`);
}

// The page: kg wording, estimated shelf life, plural helper, banner, tagline.
assert.match(jsx, /kg<\/Strong> under active incidents<\/Text>/, 'the summary row says kg under active incidents');
assert.match(jsx, /kg<\/Strong> in this lot<\/Text>/, 'each alert card says N kg in this lot');
assert.match(jsx, /`est\. \$\{hours\} h of shelf life left`/, 'the card says est. N h of shelf life left');
assert.match(jsx, /label: 'Shelf life \(est\.\)'/, 'the table column says Shelf life (est.)');
{
  const mentions = [...jsx.matchAll(/shelf[ -]life/gi)];
  assert.ok(mentions.length >= 4, 'the page talks about shelf life in several places');
  for (const m of mentions) {
    const around = jsx.slice(Math.max(0, m.index - 40), m.index) + '|' + jsx.slice(m.index, m.index + 30);
    assert.match(around, /est\.|estimated/i, `page text "${around.replace(/\s+/g, ' ')}" does not mark shelf life as an estimate`);
  }
}
assert.match(jsx, /from '\.\.\/domain\/text\.js'/, 'the page uses the plural helper');
assert.match(jsx, /pluralize\(/);
assert.match(jsx, /title="Recommended: get a Jira issue for every incident"/);
assert.match(jsx, /act in time on corroborated warnings/, 'the tagline says what the app does');
assert.doesNotMatch(jsx, /\bprevent/i);

// README: step 1 is the Jira setup, ending with a reload of the demo data.
assert.match(readme, /\*\*Step 1\. Set up Jira/);
assert.match(readme, /Recommended/);
assert.ok(readme.indexOf('Step 1. Set up Jira') < readme.indexOf('Step 2.'), 'step 1 comes before step 2');
{
  const step1 = readme.slice(readme.indexOf('Step 1. Set up Jira'), readme.indexOf('Step 2.'));
  for (const needle of ['Verify Jira access', 'Save Jira settings', 'Reload demo data']) assert.ok(step1.includes(needle), `step 1 mentions ${needle}`);
}
assert.match(readme, /kg under active incidents/);
assert.match(readme, /N kg in this lot|kg in this lot/);

// The checklist and its label are shown on alert cards.
assert.match(jsx, /from '\.\.\/domain\/steps\.js'/);
assert.match(jsx, /CHECKLIST_TITLE/);
assert.match(jsx, /CHECKLIST_LABEL/);

// Menu title and trigger interval.
assert.match(manifest, /title: Exception Room\b/);
assert.match(manifest, /interval: hour\b/);
assert.doesNotMatch(manifest, /fiveMinute\s*$/m);

console.log('Copy and wording behave as expected.');
