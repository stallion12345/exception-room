// Everything about turning incidents into Jira issues that does NOT need Forge:
// payload builders, choosers, error wording and the duplicate-protection state machine.
// Forge/Jira/kvs calls are passed in as `deps`, so the whole flow is testable with plain node.
// Nothing here reads the clock: `now` is always an argument.

import { CHECKLIST_LABEL, CHECKLIST_TITLE, stepsFor } from './steps.js';

export const SUMMARY_PREFIX = '[Exception Room]';
export const STUCK_AFTER_MS = 60 * 1000;    // an issue marked 'creating' for longer than this is retried
export const RETRY_AFTER_MS = 15 * 1000;    // minimum gap between retries after a failure
export const MAX_CLAIM_TRIES = 3;           // attempt numbers tried in one evaluation
export const HUMAN_CLOSE_REASON = 'Resolved by a person';

// ---------- Errors ----------

export class JiraError extends Error {
  constructor(status, detail) {
    super(`Jira error ${status || ''}: ${detail || ''}`.trim());
    this.name = 'JiraError';
    this.status = status;   // HTTP status, or undefined if the call never got a response
    this.detail = detail;
  }
}

const clip = (s, n = 200) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// Plain-words explanation shown on the dashboard and stored on the incident.
export function describeJiraError({ status, detail, projectKey } = {}) {
  const where = projectKey ? `project ${projectKey}` : 'the chosen project';
  if (status === 401 || status === 403) {
    return `Jira refused the request (HTTP ${status}). Give the Exception Room app permission to create issues in ${where}, then reload. The app retries by itself.`;
  }
  if (status === 404) return `Jira could not find ${where} or its issue type. Open Jira setup and choose the project again.`;
  if (status === 400) {
    return `Jira rejected the new issue: ${clip(detail) || 'invalid fields'}. The project may require extra fields; try a simpler project in Jira setup.`;
  }
  if (status === 429) return 'Jira is rate-limiting requests right now. The app will try again.';
  if (status >= 500) return `Jira had a server problem (HTTP ${status}). The app will try again.`;
  return `Could not complete the Jira request: ${clip(detail) || 'unknown error'}. The app will try again.`;
}

export function explainError(err, projectKey) {
  if (err && typeof err === 'object' && 'status' in err && 'detail' in err) {
    return describeJiraError({ status: err.status, detail: err.detail, projectKey });
  }
  return describeJiraError({ detail: err && err.message, projectKey });
}

// Jira says the issue type is not valid for the project: rediscover it instead of failing for good.
export function isIssueTypeRejection(status, detail) {
  return status === 400 && /issuetype|issue type/i.test(String(detail || ''));
}

// ---------- Atlassian Document Format (ADF) ----------

const textNode = (t) => ({ type: 'text', text: String(t) || '-' });   // ADF forbids empty text nodes
const para = (t) => ({ type: 'paragraph', content: [textNode(t)] });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((i) => ({ type: 'listItem', content: [para(i)] })),
});
const doc = (blocks) => ({ type: 'doc', version: 1, content: blocks });

const cropLabel = (crop) => String(crop || 'lot').replace(/_/g, ' ');

// "[Exception Room] L1 tomato: 3 heat reports" (Jira summaries are one line, max 255 characters).
export function buildSummary(incident, lot) {
  const n = incident.reportCount;
  const what = Number.isFinite(n) && n > 0
    ? `${n} ${incident.category} reports`
    : `${incident.category || 'corroborated'} reports`;
  const s = `${SUMMARY_PREFIX} ${incident.lotId} ${cropLabel(lot && lot.crop)}: ${what}`.replace(/\s+/g, ' ').trim();
  return s.length > 255 ? `${s.slice(0, 254)}…` : s;
}

// Body for POST /rest/api/3/issue. Minimum fields only: project, issue type, summary, description.
export function buildIssuePayload(incident, lot, config) {
  const where = lot ? `${lot.id} (${cropLabel(lot.crop)}) at ${lot.location}` : String(incident.lotId);
  return {
    fields: {
      project: { key: config.projectKey },
      issuetype: { id: String(config.issueTypeId) },
      summary: buildSummary(incident, lot),
      description: doc([
        para(incident.why),
        bullets([
          `Lot: ${where}`,
          `Quantity in this lot: ${incident.qtyKg} kg (covered by this incident; not a confirmed loss)`,
          `Owner: ${incident.owner}`,
          `Escalate by: ${incident.escalateAt}`,
        ]),
        // General handling only, for this problem, with the label that says what it is not.
        para(CHECKLIST_TITLE),
        para(CHECKLIST_LABEL),
        bullets(stepsFor(incident.category)),
        para('Opened automatically by Exception Room. This is an early warning from corroborated reports, not a diagnosis. Ask an agronomist what to do.'),
      ]),
    },
  };
}

// Body for POST /rest/api/3/issue/{key}/comment.
export function buildCommentBody(event, incident) {
  let line;
  if (event === 'acknowledged') {
    line = `Acknowledged by ${incident.owner} in Exception Room at ${incident.acknowledgedAt}. Escalation is stopped.`;
  } else if (event === 'escalated') {
    line = `Escalated to ${incident.escalatedTo} at ${incident.escalatedAt}: nobody acknowledged this before ${incident.escalateAt}.`;
  } else if (event === 'closed') {
    line = incident.closeReason === HUMAN_CLOSE_REASON
      ? `Resolved by a person in Exception Room at ${incident.closedAt}.`
      : `Closed by Exception Room at ${incident.closedAt}: ${incident.closeReason}`;
  } else {
    line = `Exception Room update: ${event}.`;
  }
  return { body: doc([para(line)]) };
}

// ---------- Choosers ----------

// Standard (non-subtask, non-epic) issue type. Prefers one named "Task", else the first usable one.
export function chooseIssueType(types) {
  if (!Array.isArray(types)) return null;
  const usable = types.filter((t) =>
    t && t.id != null && typeof t.name === 'string' &&
    t.subtask !== true &&
    (t.hierarchyLevel === undefined ? t.name.trim().toLowerCase() !== 'epic' : t.hierarchyLevel === 0)
  );
  if (usable.length === 0) return null;
  const pick = usable.find((t) => t.name.trim().toLowerCase() === 'task') || usable[0];
  return { id: String(pick.id), name: pick.name };
}

// A transition into a "done"-category status that needs no screen input. Returns { id, name } or null.
export function chooseTransition(transitions) {
  if (!Array.isArray(transitions)) return null;
  const ok = transitions.filter((t) =>
    t && t.id != null && t.hasScreen !== true && t.isAvailable !== false &&
    t.to && t.to.statusCategory && t.to.statusCategory.key === 'done'
  );
  if (ok.length === 0) return null;
  const pick = ok.find((t) => /^(done|resolve|close|complete)/i.test(String(t.name || ''))) || ok[0];
  return { id: String(pick.id), name: String(pick.name || '') };
}

// ---------- Issue state machine ----------
// issueState: 'none' -> 'creating' -> 'created' | 'failed'; 'failed' and a stuck 'creating' go back to 'creating'.

const safeKey = (s) => String(s).replace(/[^A-Za-z0-9:_-]/g, '_');
const claimId = (incident) => incident.claimId || `0:${incident.id}`;
const iso = (ms) => new Date(ms).toISOString();

// Storage key whose first atomic write decides who may call Jira for this incident and attempt.
export const claimKey = (incident, attempt) => `jira-claim:${safeKey(claimId(incident))}:${attempt}`;
export const commentKey = (incident, event) => `jira-comment:${safeKey(claimId(incident))}:${event}`;

// Should anyone try to create an issue for this incident right now, and as which attempt number?
export function planCreate(incident, now) {
  if (incident.issueKey || incident.issueState === 'created') return { action: 'skip', reason: 'created' };
  const prev = incident.issueAttempt || 0;
  const state = ['creating', 'failed'].includes(incident.issueState) ? incident.issueState : 'none';
  if (state === 'none') return { action: 'claim', attempt: prev + 1, reason: 'new' };
  if (state === 'failed') {
    const at = Date.parse(incident.issueErrorAt);
    if (Number.isFinite(at) && now - at < RETRY_AFTER_MS) return { action: 'skip', reason: 'retry-wait' };
    return { action: 'claim', attempt: prev + 1, reason: 'retry' };
  }
  const at = Date.parse(incident.issueClaimedAt);
  if (Number.isFinite(at) && now - at < STUCK_AFTER_MS) return { action: 'skip', reason: 'in-progress' };
  return { action: 'claim', attempt: prev + 1, reason: 'stuck' };
}

export const markClaimed = (incident, now, attempt) =>
  ({ ...incident, issueState: 'creating', issueAttempt: attempt, issueClaimedAt: iso(now) });
export const markCreated = (incident, issue, now) =>
  ({ ...incident, issueState: 'created', issueKey: issue.key, issueId: issue.id == null ? null : String(issue.id), issueError: null, issueErrorAt: null });
export const markFailed = (incident, message, now) =>
  ({ ...incident, issueState: 'failed', issueError: message, issueErrorAt: iso(now) });

const swallow = async (fn) => { try { await fn(); } catch (e) { /* best effort */ } };

// Creates the Jira issue for one incident, at most once, even if several callers run at the same time.
// deps:
//   claim(key, value) -> Promise<boolean>   ATOMIC create-if-absent. true only for the single winner.
//   read(key)         -> Promise<object|undefined>
//   write(key, value) -> Promise<void>      overwrite
//   persist(incident) -> Promise<void>      save the incident in the app state (called BEFORE Jira is called)
//   create(incident)  -> Promise<{ key, id }>  throws JiraError on failure
//   projectKey        -> string (only for error wording)
// Returns { incident, changed }.
export async function ensureIssue(incident, now, deps) {
  if (incident.issueKey || incident.issueState === 'created') return { incident, changed: false };

  // Heal: an earlier attempt may have succeeded although its result never reached the saved incident.
  const prev = incident.issueAttempt || 0;
  if (prev > 0) {
    const rec = await deps.read(claimKey(incident, prev));
    if (rec && rec.status === 'created') return { incident: markCreated(incident, rec, now), changed: true };
  }

  const plan = planCreate(incident, now);
  if (plan.action === 'skip') return { incident, changed: false };

  for (let attempt = plan.attempt; attempt < plan.attempt + MAX_CLAIM_TRIES; attempt++) {
    const key = claimKey(incident, attempt);
    const won = await deps.claim(key, { status: 'creating', at: iso(now) });
    if (!won) {
      const rec = await deps.read(key);
      if (rec && rec.status === 'created') return { incident: markCreated(incident, rec, now), changed: true };
      if (rec && rec.status === 'creating' && now - Date.parse(rec.at) < STUCK_AFTER_MS) {
        return { incident, changed: false };            // another caller is creating it right now
      }
      continue;                                          // that attempt failed or is stuck: try the next number
    }

    const claimed = markClaimed(incident, now, attempt);
    try {
      await deps.persist(claimed);                       // 'creating' is saved before Jira is called
    } catch (e) {
      await swallow(() => deps.write(key, { status: 'failed', at: iso(now) }));
      return { incident: markFailed(claimed, 'Could not save progress before creating the Jira issue. The app will try again.', now), changed: true };
    }
    let created;
    try {
      created = await deps.create(claimed);
    } catch (e) {
      await swallow(() => deps.write(key, { status: 'failed', at: iso(now) }));
      return { incident: markFailed(claimed, explainError(e, deps.projectKey), now), changed: true };
    }
    await swallow(() => deps.write(key, { status: 'created', key: created.key, id: created.id, at: iso(now) }));
    return { incident: markCreated(claimed, created, now), changed: true };
  }
  return { incident, changed: false };
}

// ---------- Comments and the closing transition ----------

// Events that still need a Jira comment (only once the incident has an issue).
export function pendingEvents(incident) {
  if (!incident.issueKey) return [];
  const done = incident.jiraComments || {};
  const out = [];
  if (incident.acknowledgedAt && !done.acknowledged) out.push('acknowledged');
  if (incident.escalatedAt && !done.escalated) out.push('escalated');
  if (incident.status === 'closed' && !done.closed) out.push('closed');
  return out;
}

// Adds each missing comment exactly once (atomic claim per event). A person's resolve also tries
// a transition to a done-category status; if that fails the comment stays and the error is stored.
// deps: claim, release(key), comment(incident, event), transition(incident) -> 'done'|'none', persist, projectKey
export async function syncEvents(incident, now, deps) {
  let inc = incident;
  let changed = false;
  for (const event of pendingEvents(incident)) {
    const key = commentKey(inc, event);
    if (!(await deps.claim(key, { at: iso(now) }))) continue;   // someone else is posting (or posted) it
    try {
      await deps.comment(inc, event);
    } catch (e) {
      await swallow(() => deps.release(key));                   // let the next evaluation retry
      inc = { ...inc, issueError: `Could not add the ${event} comment on ${inc.issueKey}. ${explainError(e, deps.projectKey)}`, issueErrorAt: iso(now) };
      await deps.persist(inc);
      return { incident: inc, changed: true };
    }
    inc = { ...inc, jiraComments: { ...(inc.jiraComments || {}), [event]: iso(now) }, issueError: null, issueErrorAt: null };
    if (event === 'closed' && inc.closeReason === HUMAN_CLOSE_REASON && deps.transition) {
      try {
        inc = { ...inc, jiraTransition: await deps.transition(inc) };
      } catch (e) {
        inc = { ...inc, jiraTransition: 'failed', issueError: `Comment added, but ${inc.issueKey} could not be moved to Done. ${explainError(e, deps.projectKey)}`, issueErrorAt: iso(now) };
      }
    }
    await deps.persist(inc);
    changed = true;
  }
  return { incident: inc, changed };
}

// Short text for the dashboard's Jira column when there is no issue key to show (or a problem to report).
export function issueNote(incident, configured) {
  if (!configured) return '';
  if (incident.issueError) return incident.issueError;
  if (incident.issueState === 'creating') return 'Creating in Jira...';
  if (incident.issueState === 'created') return '';
  return 'Waiting to sync with Jira';
}

// ---------- Saving Jira results without clobbering other changes ----------

export const JIRA_FIELDS = [
  'issueState', 'issueKey', 'issueId', 'issueAttempt', 'issueClaimedAt', 'issueError', 'issueErrorAt', 'jiraTransition',
];

// `fresh` is the incident as currently saved; `updated` is what a Jira step produced from an older copy.
// Only the Jira bookkeeping fields are taken from `updated`, so an acknowledgement or resolution that a
// person saved in the meantime is kept. A stale copy can never erase a created issue.
export function mergeJiraFields(fresh, updated) {
  if (fresh.issueKey && !updated.issueKey) return fresh;
  const out = { ...fresh };
  for (const f of JIRA_FIELDS) out[f] = updated[f];
  out.jiraComments = { ...(fresh.jiraComments || {}), ...(updated.jiraComments || {}) };
  return out;
}

// ---------- The sync loop (shared by page loads and the scheduled trigger) ----------

// Does this incident still need anything from Jira? An open incident without an issue (new, or failed
// and waiting for a retry) does. So does any incident with a comment still to post. Incidents that
// closed before they ever got an issue are not turned into issues afterwards.
export function incidentNeedsJira(incident) {
  if (!incident.issueKey) return incident.status === 'open';
  return pendingEvents(incident).length > 0;
}

export const needsJiraWork = (incidents) => incidents.some(incidentNeedsJira);

// Creates missing issues and posts missing comments for every incident, never throwing.
// deps: everything ensureIssue and syncEvents need, plus recordError(incident, message, atIso).
// Whatever goes wrong is stored on the incident and retried on the next evaluation.
export async function syncAllIncidents(incidents, now, deps) {
  for (const original of incidents) {
    if (!incidentNeedsJira(original)) continue;
    try {
      let incident = original;
      if (!incident.issueKey) {
        const created = await ensureIssue(incident, now, deps);
        incident = created.incident;
        if (created.changed) await deps.persist(incident);
      }
      if (incident.issueKey) await syncEvents(incident, now, deps);
    } catch (e) {
      try {
        await deps.recordError(original, explainError(e, deps.projectKey), iso(now));
      } catch (e2) { /* storage itself is down: nothing more we can do */ }
    }
  }
}

// ---------- Review fixes ----------

// Did kvs.set(..., { keyPolicy: 'FAIL_IF_EXISTS' }) lose because the key already exists?
// The Forge KVS SDK throws ForgeKvsAPIError, which keeps the HTTP status in responseDetails.status
// (not in e.status) and the server's error code in e.code, so look at all of those.
export function isKeyConflict(e) {
  if (!e || typeof e !== 'object') return false;
  const status = (e.responseDetails && e.responseDetails.status) || e.status || e.statusCode;
  if (status === 409) return true;
  return /CONFLICT|ALREADY[_ ]EXISTS|already exists/i.test(`${e.code} ${e.message}`);
}

// Loads what the Jira settings screen needs. A failed HTTP answer from Jira becomes a plain message the
// screen can show. Anything else (for asUser(), this includes the "this user has not allowed the app yet"
// error) is rethrown UNCHANGED: Forge only asks the user for consent when that error is not caught.
export async function loadSetupView({ loadConfig, listProjects }) {
  const config = await loadConfig();
  try {
    return { config, projects: await listProjects(), projectsError: null };
  } catch (e) {
    if (!(e instanceof JiraError)) throw e;
    return { config, projects: [], projectsError: explainError(e) };
  }
}
