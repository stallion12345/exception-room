// Storage and Jira access for the shared evaluation pass (src/domain/evaluate.js).
// Page loads (resolver) and the scheduled trigger build their `io` here, so both read and write the
// same state and use the same Jira code path. The only difference is allowUserFallback:
//   true  during a page load (a signed-in user exists, so a refused app call may be repeated as them)
//   false in the scheduled trigger (no user context: the app acts as itself only)
import { kvs } from '@forge/kvs';
import { normalizeState } from './domain/dashboard.js';
import { explainError } from './domain/jira.js';
import { STATE_KEY, syncJira } from './jira/sync.js';

export function makeIo({ allowUserFallback }) {
  return {
    loadState: async () => normalizeState(await kvs.get(STATE_KEY)),
    saveState: (state) => kvs.set(STATE_KEY, state),
    // Never throws: a Jira or config problem must not break the dashboard or the scheduled run.
    sync: async (now) => {
      try {
        return await syncJira({ now, allowUserFallback });
      } catch (e) {
        return { configured: false, syncError: explainError(e) };
      }
    },
  };
}
