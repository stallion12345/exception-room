// Connects the pure Jira logic (src/domain/jira.js) to Forge storage and the Jira client.
// Everything stored about Jira lives under its own keys, so "Reset" (which deletes the demo state)
// never forgets the chosen project:
//   state                      the app state: { lots, reports, incidents, epoch }
//   jira-config                { projectKey, projectId, projectName, issueTypeId, issueTypeName, savedAt }
//   jira-claim:<id>:<n>        atomic "I am creating the issue" markers (see ensureIssue)
//   jira-comment:<id>:<event>  atomic "I am posting this comment" markers
import { kvs } from '@forge/kvs';
import { normalizeState } from '../domain/dashboard.js';
import {
  JiraError, buildCommentBody, buildIssuePayload, chooseTransition, isIssueTypeRejection, isKeyConflict,
  mergeJiraFields, needsJiraWork, syncAllIncidents,
} from '../domain/jira.js';
import * as jira from './client.js';

export const STATE_KEY = 'state';
export const CONFIG_KEY = 'jira-config';

// ---------- Setup storage ----------

export async function loadConfig() {
  const c = await kvs.get(CONFIG_KEY);
  return c && c.projectKey && c.issueTypeId ? c : null;
}
export const saveConfig = (config) => kvs.set(CONFIG_KEY, config);
export const clearConfig = () => kvs.delete(CONFIG_KEY);

// ---------- Atomic claim ----------

// kvs.set with keyPolicy FAIL_IF_EXISTS is meant as a create-if-absent: one caller wins. How the SDK reports
// a loss is checked in isKeyConflict (src/domain/jira.js); any other error is rethrown, so the incident
// shows a clear error instead of risking a duplicate.
export async function claim(key, value) {
  try {
    await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    if (isKeyConflict(e)) return false;
    throw e;
  }
}

// Checks the duplicate guard really works on this site: the second claim of a key must lose.
export async function selfTestClaim(now) {
  const key = `selftest:${now}`;
  try {
    const first = await claim(key, { at: now });
    const second = await claim(key, { at: now });
    return first === true && second === false;
  } catch (e) {
    return false;
  } finally {
    try { await kvs.delete(key); } catch (e) { /* ignore */ }
  }
}

// ---------- Saving one incident without overwriting other changes ----------

async function persistIncident(updated) {
  const state = normalizeState(await kvs.get(STATE_KEY));
  let found = false;
  const incidents = state.incidents.map((i) => {
    if (i.id !== updated.id || i.claimId !== updated.claimId) return i;
    found = true;
    return mergeJiraFields(i, updated);
  });
  if (found) await kvs.set(STATE_KEY, { ...state, incidents });   // reset or reload in between: nothing to save
}

// Stores only the error text on the saved incident (its other Jira fields stay as they are).
async function recordError(incident, message, atIso) {
  const state = normalizeState(await kvs.get(STATE_KEY));
  let found = false;
  const incidents = state.incidents.map((i) => {
    if (i.id !== incident.id || i.claimId !== incident.claimId) return i;
    found = true;
    return { ...i, issueError: message, issueErrorAt: atIso };
  });
  if (found) await kvs.set(STATE_KEY, { ...state, incidents });
}

// ---------- The sync pass ----------

// Creates missing issues and posts missing comments for every incident, never throwing.
// Used by page loads (allowUserFallback: true, a user is present) and by the scheduled trigger
// (allowUserFallback: false, there is no user, so everything runs as the app).
// Returns { configured, projectKey, projectName, issueTypeName } for the dashboard.
export async function syncJira({ now, allowUserFallback }) {
  const config = await loadConfig();
  if (!config) return { configured: false };
  const info = {
    configured: true, projectKey: config.projectKey, projectName: config.projectName, issueTypeName: config.issueTypeName,
  };

  let current = config;   // the issue type may be re-discovered while we run
  const state = normalizeState(await kvs.get(STATE_KEY));
  if (!needsJiraWork(state.incidents)) return info;

  const createWithRediscovery = async (incident) => {
    const lot = state.lots.find((l) => l.id === incident.lotId);
    try {
      return await jira.createIssue(buildIssuePayload(incident, lot, current), allowUserFallback);
    } catch (e) {
      // Jira rejected the stored issue type: look it up again once, remember it, retry once.
      if (!(e instanceof JiraError) || !isIssueTypeRejection(e.status, e.detail)) throw e;
      const found = await jira.discoverIssueType(current.projectKey, allowUserFallback);
      current = { ...current, issueTypeId: found.issueTypeId, issueTypeName: found.issueTypeName };
      await saveConfig(current);
      return jira.createIssue(buildIssuePayload(incident, lot, current), allowUserFallback);
    }
  };

  const deps = {
    projectKey: config.projectKey,
    claim,
    read: (key) => kvs.get(key),
    write: (key, value) => kvs.set(key, value),
    release: (key) => kvs.delete(key),
    persist: persistIncident,
    recordError,
    create: createWithRediscovery,
    comment: (incident, event) => jira.addComment(incident.issueKey, buildCommentBody(event, incident), allowUserFallback),
    // Move to a "done"-category status only if one exists that needs no screen input.
    transition: async (incident) => {
      const choice = chooseTransition(await jira.getTransitions(incident.issueKey, allowUserFallback));
      if (!choice) return 'none';
      await jira.doTransition(incident.issueKey, choice.id, allowUserFallback);
      return 'done';
    },
  };

  await syncAllIncidents(state.incidents, now, deps);
  return info;
}
