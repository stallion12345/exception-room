// Tests for src/domain/jira.js: payload builders, choosers, error wording and the duplicate guard.
// No Forge, no network. The "storage" and "Jira" are in-memory fakes with the same guarantees as the
// real ones (kvs.set with keyPolicy FAIL_IF_EXISTS is an atomic create-if-absent).
import assert from 'node:assert/strict';
import { applyActions } from './apply.js';
import { reconcile } from './reconcile.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { refreshState, buildView } from './dashboard.js';
import {
  JiraError, STUCK_AFTER_MS, RETRY_AFTER_MS, buildSummary, buildIssuePayload, buildCommentBody,
  chooseIssueType, chooseTransition, describeJiraError, explainError, isIssueTypeRejection,
  planCreate, claimKey, commentKey, ensureIssue, pendingEvents, syncEvents, issueNote, mergeJiraFields,
} from './jira.js';

const now = Date.parse('2026-12-09T12:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const config = { projectKey: 'EX', issueTypeId: '10001' };

const lotL1 = { id: 'L1', crop: 'tomato', qtyKg: 800, location: 'Kano Aggregation Point', harvestedAt: iso(now - 100 * 3600e3) };
const baseIncident = (extra = {}) => ({
  id: 'L1-i1', claimId: '0:L1-i1', lotId: 'L1', status: 'open', category: 'heat', reportCount: 3, reporterCount: 2,
  why: "3 'heat' reports from 2 reporters in 24h; 68h of shelf life left, so 3 are enough to act.",
  qtyKg: 800, owner: 'Regional agronomist', openedAt: iso(now), escalateAt: iso(now + 6 * 3600e3),
  acknowledgedAt: null, escalatedAt: null, escalatedTo: null, closedAt: null, closeReason: null,
  issueState: 'none', issueKey: null, issueId: null, issueAttempt: 0, issueClaimedAt: null,
  issueError: null, issueErrorAt: null, jiraComments: {}, jiraTransition: null, ...extra,
});

// ---------- ADF validity ----------
const BLOCKS = new Set(['paragraph', 'bulletList', 'listItem']);
function assertAdf(node, top = true) {
  if (top) { assert.equal(node.type, 'doc'); assert.equal(node.version, 1); assert.ok(node.content.length > 0); }
  for (const n of node.content || []) {
    if (n.type === 'text') {
      assert.equal(typeof n.text, 'string');
      assert.ok(n.text.length > 0, 'ADF text nodes must not be empty');
    } else {
      assert.ok(BLOCKS.has(n.type), `unexpected ADF node ${n.type}`);
      assert.ok(Array.isArray(n.content) && n.content.length > 0, `${n.type} needs content`);
      assertAdf(n, false);
    }
  }
}

// ---------- Payload builder ----------
{
  const p = buildIssuePayload(baseIncident(), lotL1, config);
  assert.deepEqual(Object.keys(p), ['fields']);
  assert.deepEqual(Object.keys(p.fields).sort(), ['description', 'issuetype', 'project', 'summary'], 'minimum fields only');
  assert.deepEqual(p.fields.project, { key: 'EX' });
  assert.deepEqual(p.fields.issuetype, { id: '10001' });
  assert.equal(p.fields.summary, '[Exception Room] L1 tomato: 3 heat reports');
  assertAdf(p.fields.description);
  const flat = JSON.stringify(p.fields.description);
  for (const needle of ['3 \'heat\' reports', 'Quantity in this lot: 800 kg (covered by this incident; not a confirmed loss)', 'Owner: Regional agronomist', 'Escalate by: ' + iso(now + 6 * 3600e3), 'Kano Aggregation Point']) {
    assert.ok(flat.includes(needle), `description should contain: ${needle}`);
  }
  assert.ok(!/dose|dosage|treat with|spray|blight/i.test(flat), 'no doses, treatments or diagnoses');
  assert.equal(JSON.stringify(buildIssuePayload(baseIncident(), lotL1, { ...config, issueTypeId: 10001 })).includes('"id":"10001"'), true, 'numeric type id is sent as a string');

  // summary details
  assert.equal(buildSummary(baseIncident({ category: 'delay', reportCount: 2 }), { crop: 'leafy_greens' }), '[Exception Room] L1 leafy greens: 2 delay reports');
  assert.equal(buildSummary(baseIncident({ reportCount: null }), lotL1), '[Exception Room] L1 tomato: heat reports');
  assert.equal(buildSummary(baseIncident(), undefined), '[Exception Room] L1 lot: 3 heat reports', 'missing lot does not crash');
  const long = buildSummary(baseIncident({ lotId: 'L1', category: 'x'.repeat(400) }), lotL1);
  assert.ok(long.length <= 255 && !/\n/.test(long));
  assert.ok(!/\n/.test(buildSummary(baseIncident({ category: 'he\nat' }), lotL1)), 'summary is one line');
  // description still valid with a missing lot and an empty why
  assertAdf(buildIssuePayload(baseIncident({ why: '' }), undefined, config).fields.description);
}

// ---------- Comment bodies ----------
{
  const ack = buildCommentBody('acknowledged', baseIncident({ acknowledgedAt: iso(now + 1000) }));
  assertAdf(ack.body);
  assert.ok(JSON.stringify(ack).includes('Acknowledged by Regional agronomist'));
  const esc = buildCommentBody('escalated', baseIncident({ escalatedAt: iso(now), escalatedTo: 'Program manager' }));
  assert.ok(JSON.stringify(esc).includes('Escalated to Program manager'));
  const human = buildCommentBody('closed', baseIncident({ closedAt: iso(now), closeReason: 'Resolved by a person' }));
  assert.ok(JSON.stringify(human).includes('Resolved by a person'));
  const auto = buildCommentBody('closed', baseIncident({ closedAt: iso(now), closeReason: 'Estimated shelf life exhausted; record as a loss, not an alert.' }));
  assert.ok(JSON.stringify(auto).includes('Estimated shelf life exhausted'));
  assertAdf(buildCommentBody('something-else', baseIncident()).body);
}

// ---------- Issue type chooser ----------
{
  const types = [
    { id: '1', name: 'Epic', subtask: false, hierarchyLevel: 1 },
    { id: '2', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
    { id: '3', name: 'Story', subtask: false, hierarchyLevel: 0 },
    { id: '4', name: 'Task', subtask: false, hierarchyLevel: 0 },
    { id: '5', name: 'Bug', subtask: false, hierarchyLevel: 0 },
  ];
  assert.deepEqual(chooseIssueType(types), { id: '4', name: 'Task' }, 'prefers Task');
  assert.deepEqual(chooseIssueType(types.filter((t) => t.name !== 'Task')), { id: '3', name: 'Story' }, 'else first standard type');
  assert.equal(chooseIssueType([types[0], types[1]]), null, 'only epic and subtask: nothing usable');
  assert.equal(chooseIssueType([]), null);
  assert.equal(chooseIssueType(undefined), null);
  assert.equal(chooseIssueType(null), null);
  assert.deepEqual(chooseIssueType([{ id: 7, name: 'task' }]), { id: '7', name: 'task' }, 'no hierarchy info: still fine, id becomes a string');
  assert.equal(chooseIssueType([{ id: 8, name: 'Epic' }]), null, 'epic without hierarchy info is still excluded');
  assert.equal(chooseIssueType([null, {}, { id: 9 }, { name: 'x' }]), null, 'junk entries are skipped');
}

// ---------- Transition chooser ----------
{
  const t = (id, name, cat, extra = {}) => ({ id, name, to: { statusCategory: { key: cat } }, ...extra });
  assert.deepEqual(chooseTransition([t('11', 'Start', 'indeterminate'), t('31', 'Done', 'done')]), { id: '31', name: 'Done' });
  assert.deepEqual(chooseTransition([t('41', 'Won\'t fix', 'done'), t('31', 'Done', 'done')]), { id: '31', name: 'Done' }, 'prefers a Done-like name');
  assert.deepEqual(chooseTransition([t('41', 'Won\'t fix', 'done')]), { id: '41', name: 'Won\'t fix' }, 'any done-category transition if no better name');
  assert.equal(chooseTransition([t('31', 'Done', 'done', { hasScreen: true })]), null, 'needs-a-screen transitions are not safe');
  assert.equal(chooseTransition([t('31', 'Done', 'done', { isAvailable: false })]), null);
  assert.equal(chooseTransition([t('11', 'Start', 'indeterminate'), t('1', 'Back', 'new')]), null);
  assert.equal(chooseTransition([]), null);
  assert.equal(chooseTransition(undefined), null);
  assert.equal(chooseTransition([{ id: '1', name: 'x' }, null]), null, 'missing "to" is ignored');
}

// ---------- Error wording ----------
{
  assert.match(describeJiraError({ status: 403, projectKey: 'EX' }), /refused.*create issues in project EX/);
  assert.match(describeJiraError({ status: 401 }), /refused/);
  assert.match(describeJiraError({ status: 404, projectKey: 'EX' }), /could not find project EX/);
  assert.match(describeJiraError({ status: 400, detail: 'Field "foo" is required' }), /rejected the new issue: Field "foo" is required/);
  assert.match(describeJiraError({ status: 429 }), /rate-limiting/);
  assert.match(describeJiraError({ status: 503 }), /server problem \(HTTP 503\)/);
  assert.match(describeJiraError({ detail: 'socket hang up' }), /socket hang up/);
  assert.match(describeJiraError(), /unknown error/);
  assert.ok(describeJiraError({ status: 400, detail: 'x'.repeat(5000) }).length < 600, 'long Jira details are clipped');
  assert.match(explainError(new JiraError(403, 'nope'), 'EX'), /refused/);
  assert.match(explainError(new Error('boom'), 'EX'), /boom/);
  assert.match(explainError(undefined, 'EX'), /unknown error/);
  assert.equal(isIssueTypeRejection(400, 'issuetype: The issue type selected is invalid.'), true);
  assert.equal(isIssueTypeRejection(400, 'Specify a valid issue type'), true);
  assert.equal(isIssueTypeRejection(400, 'summary is required'), false);
  assert.equal(isIssueTypeRejection(403, 'issuetype'), false);
}

// ---------- State machine: planCreate ----------
{
  assert.deepEqual(planCreate(baseIncident(), now), { action: 'claim', attempt: 1, reason: 'new' });
  assert.deepEqual(planCreate(baseIncident({ issueState: undefined }), now), { action: 'claim', attempt: 1, reason: 'new' });
  assert.equal(planCreate(baseIncident({ issueState: 'created', issueKey: 'EX-1' }), now).action, 'skip');
  assert.equal(planCreate(baseIncident({ issueState: 'none', issueKey: 'EX-1' }), now).action, 'skip', 'a key always wins');
  const fresh = baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: iso(now - STUCK_AFTER_MS + 1) });
  assert.deepEqual(planCreate(fresh, now), { action: 'skip', reason: 'in-progress' });
  const stuck = baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: iso(now - STUCK_AFTER_MS) });
  assert.deepEqual(planCreate(stuck, now), { action: 'claim', attempt: 2, reason: 'stuck' }, 'stuck exactly at 60 s');
  const nodate = baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: null });
  assert.equal(planCreate(nodate, now).action, 'claim', 'unreadable claim time counts as stuck');
  const wait = baseIncident({ issueState: 'failed', issueAttempt: 1, issueErrorAt: iso(now - RETRY_AFTER_MS + 1) });
  assert.deepEqual(planCreate(wait, now), { action: 'skip', reason: 'retry-wait' });
  const retry = baseIncident({ issueState: 'failed', issueAttempt: 1, issueErrorAt: iso(now - RETRY_AFTER_MS) });
  assert.deepEqual(planCreate(retry, now), { action: 'claim', attempt: 2, reason: 'retry' });
  assert.equal(planCreate(baseIncident({ issueState: 'banana' }), now).action, 'claim', 'unknown state is treated as none');
}

// ---------- In-memory environment with an atomic claim ----------
function makeEnv({ createImpl, commentImpl, transitionImpl, claimId } = {}) {
  const store = new Map();
  const log = [];
  const calls = { create: 0, comment: [], transition: 0 };
  let saved = null;
  const deps = (name = 'A') => ({
    projectKey: 'EX',
    claim: async (k, v) => {                       // await first so concurrent callers interleave,
      await sleep(1);                              // then check-and-set in one synchronous step (atomic)
      if (store.has(k)) return false;
      store.set(k, v);
      log.push(`${name}:claim:${k}`);
      return true;
    },
    read: async (k) => store.get(k),
    write: async (k, v) => { store.set(k, v); },
    release: async (k) => { store.delete(k); },
    persist: async (inc) => { saved = inc; log.push(`${name}:persist:${inc.issueState || inc.status}`); },
    create: async () => {
      log.push(`${name}:create`);
      calls.create += 1;
      const n = calls.create;            // this call's own number, fixed before any waiting
      await sleep(5);
      if (createImpl) return createImpl(n);
      return { key: `EX-${n}`, id: String(100 + n) };
    },
    comment: async (inc, event) => {
      log.push(`${name}:comment:${event}`);
      calls.comment.push(event);
      await sleep(2);
      if (commentImpl) return commentImpl(event, calls.comment.length);
    },
    transition: async () => {
      calls.transition += 1;
      if (transitionImpl) return transitionImpl();
      return 'done';
    },
  });
  return { store, log, calls, deps, saved: () => saved, claimId };
}

// Single caller: success path, 'creating' saved BEFORE Jira is called.
{
  const env = makeEnv();
  const { incident, changed } = await ensureIssue(baseIncident(), now, env.deps());
  assert.equal(changed, true);
  assert.equal(incident.issueState, 'created');
  assert.equal(incident.issueKey, 'EX-1');
  assert.equal(incident.issueId, '101');
  assert.equal(incident.issueAttempt, 1);
  assert.equal(incident.issueError, null);
  const order = env.log.map((l) => l.replace(/^A:/, ''));
  assert.deepEqual(order, [`claim:${claimKey(baseIncident(), 1)}`, 'persist:creating', 'create']);
  assert.equal(env.store.get(claimKey(baseIncident(), 1)).status, 'created');
  // Already created: nothing happens, nothing is called.
  const again = await ensureIssue(incident, now + 1000, env.deps());
  assert.equal(again.changed, false);
  assert.equal(env.calls.create, 1);
}

// TWO CALLERS at the same moment (two page loads racing): exactly one issue.
{
  const env = makeEnv();
  const inc = baseIncident();
  const [a, b] = await Promise.all([ensureIssue(inc, now, env.deps('A')), ensureIssue(inc, now, env.deps('B'))]);
  assert.equal(env.calls.create, 1, 'only one Jira issue may be created');
  const winners = [a, b].filter((r) => r.incident.issueKey);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].incident.issueKey, 'EX-1');
  const loser = [a, b].find((r) => !r.incident.issueKey);
  assert.equal(loser.changed, false, 'the loser changes nothing and saves nothing');
  assert.equal(env.log.filter((l) => /:persist:/.test(l)).length, 1, 'only the winner saves');
  // A later evaluation with the loser's stale copy adopts the winner's result and never creates again.
  const later = await ensureIssue(inc, now + 2000, env.deps('C'));
  assert.equal(later.incident.issueKey, 'EX-1');
  assert.equal(later.incident.issueState, 'created');
  assert.equal(env.calls.create, 1);
}

// FIVE callers.
{
  const env = makeEnv();
  const inc = baseIncident();
  const rs = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((n) => ensureIssue(inc, now, env.deps(n))));
  assert.equal(env.calls.create, 1);
  assert.equal(rs.filter((r) => r.incident.issueKey).length, 1);
}

// Different incidents never block each other (claim keys differ), and different demo runs differ too.
{
  const env = makeEnv();
  const i1 = baseIncident();
  const i2 = baseIncident({ id: 'L4-i1', claimId: '0:L4-i1', lotId: 'L4' });
  const i1again = baseIncident({ claimId: '999:L1-i1' });   // same lot and sequence in a later demo run
  const rs = await Promise.all([i1, i2, i1again].map((i) => ensureIssue(i, now, env.deps())));
  assert.equal(env.calls.create, 3);
  assert.equal(new Set(rs.map((r) => r.incident.issueKey)).size, 3);
  assert.notEqual(claimKey(i1, 1), claimKey(i1again, 1));
}

// Failure: stored in plain words, retry waits RETRY_AFTER_MS, then succeeds as attempt 2.
{
  let n = 0;
  const env = makeEnv({ createImpl: () => { n += 1; if (n === 1) throw new JiraError(403, 'no permission'); return { key: 'EX-7', id: '700' }; } });
  const r1 = await ensureIssue(baseIncident(), now, env.deps());
  assert.equal(r1.changed, true);
  assert.equal(r1.incident.issueState, 'failed');
  assert.equal(r1.incident.issueKey, null);
  assert.match(r1.incident.issueError, /refused.*project EX/);
  assert.equal(r1.incident.issueErrorAt, iso(now));
  assert.equal(r1.incident.issueAttempt, 1);
  assert.equal(env.store.get(claimKey(baseIncident(), 1)).status, 'failed');
  const early = await ensureIssue(r1.incident, now + RETRY_AFTER_MS - 1, env.deps());
  assert.equal(early.changed, false);
  assert.equal(env.calls.create, 1, 'no hammering inside the retry gap');
  const r2 = await ensureIssue(r1.incident, now + RETRY_AFTER_MS, env.deps());
  assert.equal(r2.incident.issueState, 'created');
  assert.equal(r2.incident.issueKey, 'EX-7');
  assert.equal(r2.incident.issueAttempt, 2);
  assert.equal(r2.incident.issueError, null, 'the old error is cleared on success');
  assert.equal(env.calls.create, 2);
}

// Two callers retrying the same failed incident: still one new issue.
{
  let n = 0;
  const env = makeEnv({ createImpl: () => { n += 1; if (n === 1) throw new JiraError(503, 'down'); return { key: `EX-${n}`, id: String(n) }; } });
  const failed = (await ensureIssue(baseIncident(), now, env.deps())).incident;
  const later = now + RETRY_AFTER_MS + 1;
  await Promise.all([ensureIssue(failed, later, env.deps('A')), ensureIssue(failed, later, env.deps('B')), ensureIssue(failed, later, env.deps('C'))]);
  assert.equal(env.calls.create, 2, 'one failed attempt plus exactly one retry');
}

// Stuck 'creating': fresh = left alone, 60 s old = taken over once (and heals if the old attempt did finish).
{
  const env = makeEnv();
  env.store.set(claimKey(baseIncident(), 1), { status: 'creating', at: iso(now - 30e3) });
  const freshInc = baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: iso(now - 30e3) });
  assert.equal((await ensureIssue(freshInc, now, env.deps())).changed, false);
  assert.equal(env.calls.create, 0, 'someone is still creating it');

  env.store.set(claimKey(baseIncident(), 1), { status: 'creating', at: iso(now - 61e3) });
  const stuckInc = baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: iso(now - 61e3) });
  const rs = await Promise.all([ensureIssue(stuckInc, now, env.deps('A')), ensureIssue(stuckInc, now, env.deps('B'))]);
  assert.equal(env.calls.create, 1, 'two callers racing for a stuck incident: one takeover');
  assert.equal(rs.filter((r) => r.incident.issueKey).length, 1);
  assert.equal(rs.find((r) => r.incident.issueKey).incident.issueAttempt, 2);
}

// Heal: a lost state write (saved incident still says 'none' or 'creating') never causes a second issue.
{
  const env = makeEnv();
  env.store.set(claimKey(baseIncident(), 1), { status: 'created', key: 'EX-42', id: '4200', at: iso(now - 5000) });
  const none = await ensureIssue(baseIncident(), now, env.deps());           // state reverted to 'none'
  assert.equal(none.incident.issueKey, 'EX-42');
  assert.equal(env.calls.create, 0);
  const creating = await ensureIssue(baseIncident({ issueState: 'creating', issueAttempt: 1, issueClaimedAt: iso(now - 1000) }), now, env.deps());
  assert.equal(creating.incident.issueKey, 'EX-42');
  assert.equal(env.calls.create, 0);
}

// Persist failure: Jira is NOT called.
{
  const env = makeEnv();
  const d = env.deps();
  d.persist = async () => { throw new Error('storage down'); };
  const r = await ensureIssue(baseIncident(), now, d);
  assert.equal(r.incident.issueState, 'failed');
  assert.equal(env.calls.create, 0);
}

// Never throws on a missing deps.projectKey and keeps going after a plain Error.
{
  const env = makeEnv({ createImpl: () => { throw new Error('socket hang up'); } });
  const r = await ensureIssue(baseIncident(), now, env.deps());
  assert.equal(r.incident.issueState, 'failed');
  assert.match(r.incident.issueError, /socket hang up/);
}

// ---------- Comments and the closing transition ----------
{
  const created = baseIncident({ issueState: 'created', issueKey: 'EX-1', issueAttempt: 1 });
  assert.deepEqual(pendingEvents(created), []);
  assert.deepEqual(pendingEvents({ ...created, issueKey: null, acknowledgedAt: iso(now) }), [], 'no issue, nothing to comment on');
  const acked = { ...created, acknowledgedAt: iso(now + 1000) };
  assert.deepEqual(pendingEvents(acked), ['acknowledged']);

  const env = makeEnv();
  const r = await syncEvents(acked, now + 2000, env.deps());
  assert.deepEqual(env.calls.comment, ['acknowledged']);
  assert.equal(r.incident.jiraComments.acknowledged, iso(now + 2000));
  assert.equal(env.calls.transition, 0, 'acknowledge never transitions');
  const r2 = await syncEvents(r.incident, now + 3000, env.deps());
  assert.equal(r2.changed, false);
  assert.deepEqual(env.calls.comment, ['acknowledged'], 'no repeat comment');

  // two callers at once: one comment
  const env2 = makeEnv();
  await Promise.all([syncEvents(acked, now, env2.deps('A')), syncEvents(acked, now, env2.deps('B')), syncEvents(acked, now, env2.deps('C'))]);
  assert.deepEqual(env2.calls.comment, ['acknowledged'], 'two callers, one comment');

  // escalation: comment only
  const env3 = makeEnv();
  const esc = { ...created, escalatedAt: iso(now + 1000), escalatedTo: 'Program manager' };
  const er = await syncEvents(esc, now + 2000, env3.deps());
  assert.deepEqual(env3.calls.comment, ['escalated']);
  assert.equal(env3.calls.transition, 0);
  assert.ok(er.incident.jiraComments.escalated);

  // acknowledge + escalate + resolve all pending: posted in order
  const env4 = makeEnv();
  const all = { ...created, acknowledgedAt: iso(now), escalatedAt: iso(now), escalatedTo: 'Program manager', status: 'closed', closedAt: iso(now), closeReason: 'Resolved by a person' };
  const ar = await syncEvents(all, now, env4.deps());
  assert.deepEqual(env4.calls.comment, ['acknowledged', 'escalated', 'closed']);
  assert.equal(ar.incident.jiraTransition, 'done');
  assert.equal(env4.calls.transition, 1);

  // auto-close (shelf life gone): comment only, no transition
  const env5 = makeEnv();
  const autoClosed = { ...created, status: 'closed', closedAt: iso(now), closeReason: 'Estimated shelf life exhausted; record as a loss, not an alert.' };
  const cr = await syncEvents(autoClosed, now, env5.deps());
  assert.deepEqual(env5.calls.comment, ['closed']);
  assert.equal(env5.calls.transition, 0);
  assert.equal(cr.incident.jiraTransition, null);

  // no safe transition found: comment stays, transition recorded as 'none'
  const env6 = makeEnv({ transitionImpl: () => 'none' });
  const nr = await syncEvents({ ...created, status: 'closed', closedAt: iso(now), closeReason: 'Resolved by a person' }, now, env6.deps());
  assert.equal(nr.incident.jiraTransition, 'none');
  assert.equal(nr.incident.issueError, null);

  // transition fails: the comment is kept, the error is stored in plain words, no endless retry
  const env7 = makeEnv({ transitionImpl: () => { throw new JiraError(400, 'Transition not allowed'); } });
  const tr = await syncEvents({ ...created, status: 'closed', closedAt: iso(now), closeReason: 'Resolved by a person' }, now, env7.deps());
  assert.ok(tr.incident.jiraComments.closed, 'comment kept');
  assert.equal(tr.incident.jiraTransition, 'failed');
  assert.match(tr.incident.issueError, /could not be moved to Done/);
  assert.deepEqual(pendingEvents(tr.incident), [], 'nothing left to retry');

  // comment fails: error stored, claim released, the next evaluation retries and succeeds
  let fail = true;
  const env8 = makeEnv({ commentImpl: () => { if (fail) throw new JiraError(503, 'down'); } });
  const f1 = await syncEvents(acked, now, env8.deps());
  assert.equal(f1.changed, true);
  assert.match(f1.incident.issueError, /Could not add the acknowledged comment on EX-1/);
  assert.equal(f1.incident.jiraComments.acknowledged, undefined);
  assert.equal(env8.store.has(commentKey(acked, 'acknowledged')), false, 'claim released so it can be retried');
  fail = false;
  const f2 = await syncEvents(f1.incident, now + 20000, env8.deps());
  assert.ok(f2.incident.jiraComments.acknowledged);
  assert.equal(f2.incident.issueError, null);
  assert.deepEqual(env8.calls.comment, ['acknowledged', 'acknowledged'], 'failed once, retried once');
}

// ---------- Dashboard notes ----------
{
  assert.equal(issueNote(baseIncident(), false), '');
  assert.equal(issueNote(baseIncident(), true), 'Waiting to sync with Jira');
  assert.equal(issueNote(baseIncident({ issueState: 'creating' }), true), 'Creating in Jira...');
  assert.equal(issueNote(baseIncident({ issueState: 'created', issueKey: 'EX-1' }), true), '');
  assert.equal(issueNote(baseIncident({ issueState: 'failed', issueError: 'Jira refused' }), true), 'Jira refused');
}

// ---------- Incident ids, claim ids and the view ----------
{
  // Two page loads that open the same incident independently must agree on its id.
  const a = buildSeed(now);
  const b = buildProvenanceDemo(now);
  const state = { lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 555 };
  const x = refreshState(state, now);
  const y = refreshState(state, now + 1234);   // a racing request, a moment later
  assert.deepEqual(x.state.incidents.map((i) => i.id), y.state.incidents.map((i) => i.id));
  assert.deepEqual(x.state.incidents.map((i) => i.id).sort(), ['L1-i1', 'L4-i1', 'L7-i1']);
  assert.ok(x.state.incidents.every((i) => i.claimId === `555:${i.id}`));
  assert.ok(x.state.incidents.every((i) => i.issueState === 'none' && i.issueKey === null && i.jiraComments && typeof i.jiraComments === 'object'));
  assert.equal(x.state.epoch, 555, 'epoch survives refresh');
  // Without an epoch (older data) the claim id still exists.
  assert.ok(refreshState({ ...state, epoch: undefined }, now).state.incidents.every((i) => i.claimId.startsWith('0:')));
  // A reopened lot gets a new sequence number, so a new claim key and a new issue.
  const closed = x.state.incidents.map((i) => (i.lotId === 'L1' ? { ...i, status: 'closed', closedAt: iso(now + 1000), closeReason: 'Resolved by a person' } : i));
  const fresh = [
    { id: 'n1', lotId: 'L1', stage: 'post', reporter: 'Amina', category: 'heat', at: iso(now + 2000) },
    { id: 'n2', lotId: 'L1', stage: 'post', reporter: 'Musa', category: 'heat', at: iso(now + 3000) },
    { id: 'n3', lotId: 'L1', stage: 'post', reporter: 'Amina', category: 'heat', at: iso(now + 4000) },
  ];
  const re = refreshState({ ...state, reports: [...state.reports, ...fresh], incidents: closed }, now + 5000);
  const second = re.state.incidents.find((i) => i.lotId === 'L1' && i.status === 'open');
  assert.equal(second.id, 'L1-i2');
  assert.notEqual(claimKey(second, 1), claimKey(closed.find((i) => i.lotId === 'L1'), 1));
  assert.equal(second.reportCount, 3, 'the open action carries the report count into the incident');

  // Real incidents produce the summaries from the brief.
  const bySummary = Object.fromEntries(x.state.incidents.map((i) => [i.lotId, buildSummary(i, state.lots.find((l) => l.id === i.lotId))]));
  assert.equal(bySummary.L1, '[Exception Room] L1 tomato: 3 heat reports');
  assert.equal(bySummary.L4, '[Exception Room] L4 leafy greens: 2 delay reports');
  assert.equal(bySummary.L7, '[Exception Room] L7 tomato: 2 damage reports');
  assert.match(JSON.stringify(buildIssuePayload(x.state.incidents.find((i) => i.lotId === 'L7'), state.lots.find((l) => l.id === 'L7'), config)), /Upstream/);

  // The view shows the key as text, or the waiting / error note when Jira is configured.
  const withIssue = { ...x.state, incidents: x.state.incidents.map((i) => (i.lotId === 'L1' ? { ...i, issueState: 'created', issueKey: 'EX-12' } : i.lotId === 'L4' ? { ...i, issueState: 'failed', issueError: 'Jira refused the request (HTTP 403).' } : i)) };
  const v = buildView(withIssue, now, true);
  const row = (id) => v.rows.find((r) => r.id === id);
  assert.equal(row('L1').issueKey, 'EX-12');
  assert.equal(row('L1').issueNote, '');
  assert.equal(row('L4').issueKey, '');
  assert.match(row('L4').issueNote, /refused/);
  assert.equal(row('L7').issueNote, 'Waiting to sync with Jira');
  assert.equal(row('L2').issueKey, '');
  assert.equal(row('L2').issueNote, '');
  assert.equal(v.open.find((o) => o.lotId === 'L1').issueKey, 'EX-12');
  assert.equal(buildView(withIssue, now, false).rows.find((r) => r.id === 'L7').issueNote, '', 'no Jira notes before setup');
}

// ---------- Saving Jira results without clobbering other changes ----------
{
  const stale = baseIncident({ issueState: 'created', issueKey: 'EX-5', issueId: '5', issueAttempt: 1, jiraComments: { acknowledged: iso(now) } });
  // A person resolved the incident while the Jira step was running: the resolution survives.
  const fresh = baseIncident({ status: 'closed', closedAt: iso(now), closeReason: 'Resolved by a person', jiraComments: { escalated: iso(now) } });
  const merged = mergeJiraFields(fresh, stale);
  assert.equal(merged.status, 'closed');
  assert.equal(merged.closeReason, 'Resolved by a person');
  assert.equal(merged.issueKey, 'EX-5');
  assert.equal(merged.issueState, 'created');
  assert.deepEqual(Object.keys(merged.jiraComments).sort(), ['acknowledged', 'escalated'], 'comment markers are unioned');
  // A stale copy without a key never erases a created issue.
  const saved = baseIncident({ issueState: 'created', issueKey: 'EX-5' });
  assert.equal(mergeJiraFields(saved, baseIncident({ issueState: 'failed', issueError: 'x' })), saved);
  // Inputs are not mutated.
  assert.equal(fresh.issueKey, null);
}

// ---------- The upstream pair in the Jira description ----------
{
  // The real L7 incident: its Jira description carries the why text, which names the pair and says it is a hypothesis.
  const sa = buildSeed(now);
  const sb = buildProvenanceDemo(now);
  const st = refreshState({ lots: [...sa.lots, ...sb.lots], reports: [...sa.reports, ...sb.reports], incidents: [], epoch: 9 }, now).state;
  const l7 = st.incidents.find((i) => i.lotId === 'L7');
  assert.deepEqual(l7.upstreamPair, { field: 'pest_damage', storage: 'damage', plotId: 'P1', count: 3, observers: 2 });
  const doc = buildIssuePayload(l7, st.lots.find((l) => l.id === 'L7'), config).fields.description;
  assertAdf(doc);
  assert.ok(
    JSON.stringify(doc).includes("'pest_damage' field reports from 2 observers on plot P1 in the week before harvest are a plausible amplifier of 'damage' problems, so one fewer report was needed. This is a hypothesis, not a prediction."),
    'the Jira description names the pair and says it is a hypothesis'
  );
  // An incident with no upstream evidence says nothing about one.
  const l1 = st.incidents.find((i) => i.lotId === 'L1');
  assert.ok(!JSON.stringify(buildIssuePayload(l1, st.lots.find((l) => l.id === 'L1'), config).fields.description).includes('plausible amplifier'));
  // Shelf life in the description is shown as an estimate.
  assert.ok(JSON.stringify(buildIssuePayload(l1, st.lots.find((l) => l.id === 'L1'), config).fields.description).includes('est. 68 h of shelf life left'));
}

console.log('Jira logic behaves as expected.');
