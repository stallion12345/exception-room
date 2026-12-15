// Tests for the three critical issues found in the hostile review. Each section names the failure it prevents.
import assert from 'node:assert/strict';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { REPEAT_WINDOW_MS, addReport, buildView, isRepeatSubmission, refreshState } from './dashboard.js';
import { addFieldReport, buildPlotView } from './plots.js';
import { JiraError, isKeyConflict, loadSetupView } from './jira.js';

const H = 3600e3;
const now = Date.parse('2026-12-09T12:00:00.000Z');
const a = buildSeed(now);
const b = buildProvenanceDemo(now);
const demo = () => ({ lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 1 });
const row = (state, id, t = now) => buildView(refreshState(state, t).state, t).rows.find((r) => r.id === id);

// ======================================================================================
// 1. The duplicate guard must recognise a lost claim however the SDK reports it.
//    Failure it prevents: "Verify Jira access" telling every judge that duplicate protection failed.
// ======================================================================================
{
  // The real shape: ForgeKvsAPIError keeps the status in responseDetails, not in e.status.
  const sdkError = (code, status, message = 'Request failed') => {
    const e = new Error(message);
    e.name = 'ForgeKvsError';
    e.code = code;
    e.responseDetails = { status, statusText: 'x' };
    return e;
  };
  assert.equal(isKeyConflict(sdkError('KEY_CONFLICT', 409)), true);
  assert.equal(isKeyConflict(sdkError('SOMETHING_UNEXPECTED', 409)), true, 'the 409 alone is enough, whatever the code is called');
  assert.equal(isKeyConflict(sdkError('KEY_ALREADY_EXISTS', 400)), true, 'code with an underscore');
  assert.equal(isKeyConflict(sdkError('UNKNOWN_ERROR', 500, 'The key already exists')), true, 'message wording');
  assert.equal(isKeyConflict(Object.assign(new Error('x'), { status: 409 })), true);
  assert.equal(isKeyConflict(Object.assign(new Error('x'), { statusCode: 409 })), true);
  // Things that are NOT a conflict must still be rethrown by claim().
  assert.equal(isKeyConflict(sdkError('KEY_NOT_FOUND', 404)), false);
  assert.equal(isKeyConflict(sdkError('INTERNAL_ERROR', 500, 'Service unavailable')), false);
  assert.equal(isKeyConflict(sdkError('TOO_MANY_REQUESTS', 429, 'Rate limit exceeded')), false);
  assert.equal(isKeyConflict(new Error('socket hang up')), false);
  assert.equal(isKeyConflict(Object.assign(new Error('trace 409abc'), { code: 'X' })), false, 'a stray "409" in text is not a conflict');
  assert.equal(isKeyConflict(undefined), false);
  assert.equal(isKeyConflict(null), false);
  assert.equal(isKeyConflict('409'), false);
}

// ======================================================================================
// 2. The user-consent error from asUser() must reach the platform, not be turned into text.
//    Failure it prevents: Jira settings never being able to list projects for a first-time user.
// ======================================================================================
{
  const config = { projectKey: 'EX' };
  const loadConfig = async () => config;

  // A normal list.
  const ok = await loadSetupView({ loadConfig, listProjects: async () => [{ key: 'EX', name: 'Example' }] });
  assert.deepEqual(ok, { config, projects: [{ key: 'EX', name: 'Example' }], projectsError: null });

  // Jira answered with an HTTP error: shown to the person in plain words, screen still renders.
  const refused = await loadSetupView({ loadConfig, listProjects: async () => { throw new JiraError(403, 'nope'); } });
  assert.deepEqual(refused.projects, []);
  assert.match(refused.projectsError, /refused the request \(HTTP 403\)/);
  assert.equal(refused.config, config);

  // The consent error (and any other non-Jira error) is rethrown UNCHANGED so Forge can show its prompt.
  const consent = new Error('The user has not granted access to this app');
  await assert.rejects(
    loadSetupView({ loadConfig, listProjects: async () => { throw consent; } }),
    (err) => err === consent,
    'the very same error object must come out'
  );
  // A storage failure while reading the saved config is not hidden either.
  await assert.rejects(loadSetupView({ loadConfig: async () => { throw new Error('kvs down'); }, listProjects: async () => [] }), /kvs down/);
}

// ======================================================================================
// 3. A double-click (or the same form in two tabs) must not count as two reports.
//    Failure it prevents: an alert firing one report early because someone clicked twice.
// ======================================================================================
{
  const one = { lotId: 'L2', category: 'delay', reporter: 'Amina' };
  const count = (s) => s.reports.filter((r) => r.lotId === 'L2' && r.reporter === 'Amina').length;

  // Straight double-click, 50 ms apart.
  let s = addReport(demo(), one, now).state;
  s = addReport(s, one, now + 50).state;
  assert.equal(count(s), 1, 'the second click is ignored');

  // The headline case: one older report plus ONE person double-clicking must not fire (3 reports are needed).
  const base = {
    lots: [a.lots[1]],
    reports: [{ id: 'x', lotId: 'L2', stage: 'post', reporter: 'Musa', category: 'delay', at: new Date(now - H).toISOString() }],
    incidents: [],
  };
  let q = addReport(base, one, now).state;
  q = addReport(q, one, now + 50).state;
  assert.equal(q.reports.length, 2);
  assert.equal(row(q, 'L2', now + 100).alert, false, 'two real reports are not enough when three are needed');
  // A real third report from a different person still fires it.
  q = addReport(q, { lotId: 'L2', category: 'delay', reporter: 'Ibrahim' }, now + 10000).state;
  assert.equal(row(q, 'L2', now + 10000).alert, true);

  // Spelling differences are the same person.
  let spelled = addReport(demo(), one, now).state;
  spelled = addReport(spelled, { ...one, reporter: '  amina ' }, now + 200).state;
  assert.equal(spelled.reports.filter((r) => r.lotId === 'L2').length, 3 + 1);

  // Edge of the window: just inside is a repeat, exactly at it and later is a new report.
  let w = addReport(demo(), one, now).state;
  w = addReport(w, one, now + REPEAT_WINDOW_MS - 1).state;
  assert.equal(count(w), 1);
  w = addReport(w, one, now + REPEAT_WINDOW_MS).state;
  assert.equal(count(w), 2, 'a deliberate second report after the window counts');

  // Different lot, problem or person is never a repeat.
  let d = addReport(demo(), one, now).state;
  d = addReport(d, { ...one, lotId: 'L3' }, now + 10).state;
  d = addReport(d, { ...one, category: 'heat' }, now + 20).state;
  d = addReport(d, { ...one, reporter: 'Musa' }, now + 30).state;
  assert.equal(d.reports.length, demo().reports.length + 4);

  // Field reports: same behaviour, and the backdated time is compared fairly.
  const f = { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 5 };
  let fs = addFieldReport(demo(), f, now).state;
  const before = fs.reports.length;
  fs = addFieldReport(fs, f, now + 60).state;
  assert.equal(fs.reports.length, before, 'field double-click ignored');
  // a different "seen" day from the same person is a new observation
  fs = addFieldReport(fs, { ...f, daysAgo: 6 }, now + 120).state;
  assert.equal(fs.reports.length, before + 1);
  // the demo flip still works with a single click
  const flipped = addFieldReport(demo(), f, now).state;
  assert.equal(buildPlotView(flipped).find((p) => p.plotId === 'P2').flagged, true);
  // but a double-click alone cannot flag a plot with one real observer
  let lone = addFieldReport(demo(), { plotId: 'P2', category: 'pest_damage', reporter: 'Musa', daysAgo: 5 }, now).state;
  lone = addFieldReport(lone, { plotId: 'P2', category: 'pest_damage', reporter: 'Musa', daysAgo: 5 }, now + 40).state;
  assert.equal(buildPlotView(lone).find((p) => p.plotId === 'P2').flagged, false);

  // The helper itself is safe on junk.
  assert.equal(isRepeatSubmission([null, 7, undefined, {}], { lotId: 'L1', category: 'heat', reporter: 'A', at: new Date(now).toISOString() }), false);
  assert.equal(isRepeatSubmission([], { lotId: 'L1', category: 'heat', reporter: 'A', at: new Date(now).toISOString() }), false);
}

console.log('Review fixes behave as expected.');
