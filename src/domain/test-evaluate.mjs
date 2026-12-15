// Tests the shared evaluation pass (evaluate.js) that both getDashboard and the scheduled trigger use.
// Storage and Jira are in-memory fakes; time is passed in, so "hours later" is just a number.
import assert from 'node:assert/strict';
import { acknowledge } from './apply.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { evaluateAndSync } from './evaluate.js';
import { JiraError, mergeJiraFields, needsJiraWork, syncAllIncidents } from './jira.js';

const H = 3600e3;
const t0 = Date.parse('2026-12-09T12:00:00.000Z');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));

function demoState(now) {
  const a = buildSeed(now);
  const b = buildProvenanceDemo(now);
  return { lots: [...a.lots, ...b.lots], reports: [...a.reports, ...b.reports], incidents: [], epoch: 5 };
}

// A tiny world: saved state, a claim store with atomic create-if-absent, and a fake Jira.
function makeWorld({ state = demoState(t0), createImpl } = {}) {
  const w = { state, saves: 0, syncs: 0, creates: 0, comments: [], transitions: 0, kv: new Map() };
  const deps = {
    projectKey: 'EX',
    claim: async (k, v) => { await sleep(1); if (w.kv.has(k)) return false; w.kv.set(k, v); return true; },
    read: async (k) => w.kv.get(k),
    write: async (k, v) => { w.kv.set(k, v); },
    release: async (k) => { w.kv.delete(k); },
    persist: async (u) => {
      w.state = { ...w.state, incidents: w.state.incidents.map((i) => (i.id === u.id && i.claimId === u.claimId ? mergeJiraFields(i, u) : i)) };
    },
    recordError: async (inc, msg, at) => {
      w.state = { ...w.state, incidents: w.state.incidents.map((i) => (i.id === inc.id ? { ...i, issueError: msg, issueErrorAt: at } : i)) };
    },
    create: async (inc) => {
      w.creates += 1;
      const n = w.creates;
      await sleep(2);
      if (createImpl) return createImpl(n, inc);
      return { key: `EX-${n}`, id: String(n) };
    },
    comment: async (inc, event) => { w.comments.push(`${inc.lotId}:${event}`); },
    transition: async () => { w.transitions += 1; return 'done'; },
  };
  const io = {
    loadState: async () => clone(w.state),
    saveState: async (s) => { w.saves += 1; w.state = clone(s); },
    sync: async (now) => { w.syncs += 1; await syncAllIncidents(w.state.incidents, now, deps); return { configured: true }; },
  };
  w.run = (now, { scheduled = false } = {}) => evaluateAndSync({ now, io, onlyIfJiraWork: scheduled });
  w.inc = (lotId) => w.state.incidents.find((i) => i.lotId === lotId);
  return w;
}

// ---------- 1. A page load opens incidents and creates issues; running again changes nothing ----------
{
  const w = makeWorld();
  const r1 = await w.run(t0);
  assert.equal(r1.changed, true);
  assert.equal(w.saves, 1);
  assert.deepEqual(w.state.incidents.map((i) => i.lotId).sort(), ['L1', 'L4', 'L7']);
  assert.equal(w.creates, 3);
  assert.ok(w.state.incidents.every((i) => i.issueState === 'created' && /^EX-\d+$/.test(i.issueKey)));

  const before = JSON.stringify(w.state);
  const r2 = await w.run(t0);
  assert.equal(r2.changed, false, 'second page load changes nothing');
  assert.equal(w.saves, 1);
  assert.equal(w.creates, 3);
  assert.deepEqual(w.comments, []);
  assert.equal(JSON.stringify(w.state), before);

  // An idle scheduled run exits early: no Jira work, so the Jira sync is not even started.
  const syncsBefore = w.syncs;
  const r3 = await w.run(t0, { scheduled: true });
  assert.equal(r3.skipped, true);
  assert.equal(w.syncs, syncsBefore);

  // ---------- 2. Time passes with nobody on the page: escalation + one Jira comment each ----------
  const later = t0 + 7 * H;
  const s1 = await w.run(later, { scheduled: true });
  assert.equal(s1.changed, true);
  assert.equal(w.saves, 2);
  assert.ok(['L1', 'L4', 'L7'].every((id) => w.inc(id).escalatedTo === 'Program manager'));
  assert.deepEqual([...w.comments].sort(), ['L1:escalated', 'L4:escalated', 'L7:escalated']);
  assert.equal(w.transitions, 0, 'escalation never transitions');
  assert.equal(w.creates, 3, 'no new issues');

  // Idempotent: the same moment again, and a later moment, change and post nothing.
  const frozen = JSON.stringify(w.state);
  const savesNow = w.saves;
  const syncsNow = w.syncs;
  for (const when of [later, later, later + 30 * 60e3]) {
    const again = await w.run(when, { scheduled: true });
    assert.equal(again.changed, false);
    assert.equal(again.skipped, true, 'nothing left to do: exits early');
  }
  assert.equal(w.saves, savesNow);
  assert.equal(w.syncs, syncsNow);
  assert.equal(w.comments.length, 3);
  assert.equal(JSON.stringify(w.state), frozen, 'state is byte-for-byte unchanged');
}

// ---------- 3. Acknowledged incidents are not escalated ----------
{
  const w = makeWorld();
  await w.run(t0);
  w.state = { ...w.state, incidents: acknowledge(w.state.incidents, 'L1', t0 + H) };
  await w.run(t0 + 7 * H, { scheduled: true });
  assert.equal(w.inc('L1').escalatedAt, null);
  assert.deepEqual([...w.comments].sort(), ['L1:acknowledged', 'L4:escalated', 'L7:escalated']);
  const n = w.comments.length;
  await w.run(t0 + 7 * H, { scheduled: true });
  assert.equal(w.comments.length, n, 'acknowledgement comment is posted once');
}

// ---------- 4. Expiry: shelf life runs out, the incident closes itself and Jira gets a comment ----------
{
  const w = makeWorld();
  await w.run(t0);
  const s = await w.run(t0 + 13 * H, { scheduled: true });   // L4 had 12 h of shelf life left
  assert.equal(s.changed, true);
  assert.equal(w.inc('L4').status, 'closed');
  assert.match(w.inc('L4').closeReason, /^Estimated shelf life exhausted/);
  assert.ok(w.comments.includes('L4:closed'));
  assert.ok(!w.comments.includes('L4:escalated'), 'closing beats escalating');
  assert.equal(w.transitions, 0, 'a lot that expired is a loss, not a resolution: no transition');
  assert.equal(w.inc('L1').status, 'open');
  assert.equal(w.inc('L1').escalatedTo, 'Program manager');
  const frozen = JSON.stringify(w.state);
  const again = await w.run(t0 + 13 * H, { scheduled: true });
  assert.equal(again.changed, false);
  assert.equal(JSON.stringify(w.state), frozen);
  // an incident that has closed is never reopened by the passing of time
  await w.run(t0 + 14 * H, { scheduled: true });
  assert.equal(w.state.incidents.filter((i) => i.lotId === 'L4').length, 1);
}

// ---------- 5. Time alone can open an incident: fewer reports are needed as shelf life shrinks ----------
{
  const lot = { id: 'Y1', crop: 'tomato', qtyKg: 300, location: 'Test Store', harvestedAt: new Date(t0 - 20 * H).toISOString() };
  const at = (h) => new Date(t0 + h * H).toISOString();
  const reports = [
    { id: 'y1', lotId: 'Y1', stage: 'post', reporter: 'Amina', category: 'heat', at: at(45) },
    { id: 'y2', lotId: 'Y1', stage: 'post', reporter: 'Musa', category: 'heat', at: at(46) },
    { id: 'y3', lotId: 'Y1', stage: 'post', reporter: 'Amina', category: 'heat', at: at(46.5) },
  ];
  // Tomato shelf life is 168 h. Above 60% left (age under 67.2 h) 4 reports are needed, below it 3.
  const w = makeWorld({ state: { lots: [lot], reports, incidents: [], epoch: 7 } });
  const early = await w.run(t0 + 47.1 * H, { scheduled: true });   // age 67.1 h: 4 needed, 3 exist
  assert.equal(early.changed, false);
  const onTime = await w.run(t0 + 47.3 * H, { scheduled: true });  // age 67.3 h: only 3 needed now
  assert.equal(onTime.changed, true, 'the scheduled run opened it with nobody on the page');
  assert.equal(w.inc('Y1').status, 'open');
  assert.equal(w.creates, 1);
  assert.equal(w.inc('Y1').issueState, 'created');
}

// ---------- 6. A failed Jira create is retried by a later scheduled run ----------
{
  const w = makeWorld({ createImpl: (n) => { if (n === 1) throw new JiraError(403, 'no permission'); return { key: `EX-${n}`, id: String(n) }; } });
  await w.run(t0);
  const failed = w.state.incidents.filter((i) => i.issueState === 'failed');
  assert.equal(failed.length, 1);
  assert.match(failed[0].issueError, /refused/);
  assert.equal(w.creates, 3);
  const tooSoon = await w.run(t0 + 5e3, { scheduled: true });
  assert.equal(w.creates, 3, 'not retried inside the 15 s gap');
  assert.equal(tooSoon.skipped, false, 'a failed incident still counts as Jira work');
  await w.run(t0 + 20e3, { scheduled: true });
  assert.equal(w.creates, 4);
  assert.ok(w.state.incidents.every((i) => i.issueState === 'created' && i.issueError === null));
  const idle = await w.run(t0 + 21e3, { scheduled: true });
  assert.equal(idle.skipped, true);
  assert.equal(w.creates, 4);
}

// ---------- 7. Duplicate invocations (the docs warn they can happen) ----------
{
  const w = makeWorld();
  await w.run(t0);
  await Promise.all([w.run(t0 + 7 * H, { scheduled: true }), w.run(t0 + 7 * H, { scheduled: true })]);
  assert.deepEqual([...w.comments].sort(), ['L1:escalated', 'L4:escalated', 'L7:escalated'], 'each comment exactly once');
  assert.equal(w.creates, 3);
  assert.equal(w.state.incidents.length, 3);
  // and two page loads racing on a brand new demo: still one issue per incident
  const v = makeWorld();
  await Promise.all([v.run(t0), v.run(t0), v.run(t0)]);
  assert.equal(v.creates, 3, 'three simultaneous first loads create three issues in total');
  assert.equal(v.state.incidents.length, 3);
}

// ---------- 8. Empty install, idle exit, and the page-load path ----------
{
  const w = makeWorld({ state: { lots: [], reports: [], incidents: [] } });
  const idle = await w.run(t0, { scheduled: true });
  assert.equal(idle.skipped, true);
  assert.equal(idle.changed, false);
  assert.equal(w.syncs, 0, 'nothing to do: no Jira work at all');
  const page = await w.run(t0);               // a page load always syncs, so the banner info is fresh
  assert.equal(w.syncs, 1);
  assert.deepEqual(page.info, { configured: true });
  // storage returning nothing (fresh install) is fine
  const bare = await evaluateAndSync({ now: t0, io: { loadState: async () => undefined, saveState: async () => { throw new Error('should not save'); }, sync: async () => ({}) } });
  assert.equal(bare.changed, false);
}

// ---------- 9. needsJiraWork and the loop never throw ----------
{
  const inc = (extra) => ({ id: 'L1-i1', claimId: '0:L1-i1', lotId: 'L1', status: 'open', issueState: 'none', issueKey: null, jiraComments: {}, ...extra });
  assert.equal(needsJiraWork([]), false);
  assert.equal(needsJiraWork([inc({})]), true, 'open, no issue yet');
  assert.equal(needsJiraWork([inc({ status: 'closed' })]), false, 'closed before it got an issue: ignored');
  assert.equal(needsJiraWork([inc({ issueKey: 'EX-1', issueState: 'created' })]), false);
  assert.equal(needsJiraWork([inc({ issueKey: 'EX-1', issueState: 'created', acknowledgedAt: 'x' })]), true, 'comment pending');
  assert.equal(needsJiraWork([inc({ issueKey: 'EX-1', issueState: 'created', acknowledgedAt: 'x', jiraComments: { acknowledged: 'y' } })]), false);

  const errors = [];
  await syncAllIncidents([inc({})], t0, {
    projectKey: 'EX',
    claim: async () => { throw new Error('kv down'); },
    read: async () => undefined,
    recordError: async (i, msg) => { errors.push(`${i.id}: ${msg}`); },
  });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /L1-i1: .*kv down/);
  // even a failing recordError cannot make the loop throw
  await syncAllIncidents([inc({})], t0, {
    projectKey: 'EX',
    claim: async () => { throw new Error('kv down'); },
    read: async () => undefined,
    recordError: async () => { throw new Error('still down'); },
  });
}

console.log('Scheduled evaluation behaves as expected.');
