// Scheduled trigger entry point (manifest: scheduledTrigger -> function scheduled-sync -> index.scheduled).
// It runs the SAME evaluation pass as a page load, but with no user: time passes, incidents escalate or
// close, and Jira gets its comments, even if nobody opens the page.
//
// Facts from the Forge docs this relies on:
//   - there is no user context, and the returned value is ignored;
//   - if the function throws, nothing is retried (the next interval simply runs again);
//   - duplicate invocations can happen, so the pass is idempotent (see test-evaluate.mjs);
//   - an idle run should be cheap: scheduled runs count toward billable function duration.
import { evaluateAndSync } from './domain/evaluate.js';
import { makeIo } from './runtime.js';

export async function scheduled() {
  const now = Date.now();
  try {
    const result = await evaluateAndSync({
      now,
      io: makeIo({ allowUserFallback: false }),
      onlyIfJiraWork: true,   // nothing for Jira to do: skip the Jira/config calls entirely
    });
    // One log line per run (the platform allows 100 lines per runtime minute).
    console.log(`scheduled evaluation: changed=${result.changed} jiraSkipped=${result.skipped}`);
  } catch (e) {
    console.error(`scheduled evaluation failed: ${e && e.message}`);
  }
}
