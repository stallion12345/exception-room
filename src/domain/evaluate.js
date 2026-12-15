// THE one evaluation pass. A page load (getDashboard) and the scheduled trigger both call this
// function, so time-based behaviour (opening, escalating, expiring, Jira updates) lives in one place.
//
//   1. load the saved state
//   2. refreshState: reconcile + applyActions (open / escalate / close)
//   3. save only if that changed something
//   4. sync with Jira (create missing issues, post missing comments)
//
// It is idempotent: running it again with the same `now` changes nothing and posts nothing.
// All storage and Jira access comes in through `io`, so it runs under plain node in tests:
//   io.loadState()        -> Promise<state>
//   io.saveState(state)   -> Promise<void>
//   io.sync(now)          -> Promise<info>   (never throws; returns e.g. { configured, ... })
// onlyIfJiraWork: skip io.sync entirely when no incident needs Jira (the scheduled trigger sets this
// so an idle run costs one storage read and no Jira or config calls).
import { normalizeState, refreshState } from './dashboard.js';
import { needsJiraWork } from './jira.js';

export async function evaluateAndSync({ now, io, onlyIfJiraWork = false }) {
  const { state, changed } = refreshState(normalizeState(await io.loadState()), now);
  if (changed) await io.saveState(state);
  const skipped = onlyIfJiraWork && !needsJiraWork(state.incidents);
  const info = skipped ? { skipped: true } : await io.sync(now);
  return { state, changed, info, skipped };
}
