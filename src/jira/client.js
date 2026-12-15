// Thin wrapper around the Jira Cloud REST API, called from resolvers with @forge/api.
// Every requestJira call is written out inline with the `route` template so `forge lint` can see
// which scopes are used (read:jira-work and write:jira-work) and so route() can escape parameters.
//
// Identity rules:
//   - Project list for the setup screen: the signed-in user (asUser), so they only see their projects.
//   - Everything else: the app (asApp). If Jira refuses the app (401/403) and the caller allows it
//     (a page-load request), the same call is repeated as the signed-in user.
//   - A scheduled trigger would pass allowUserFallback: false (there is no signed-in user there).
//
// No external hosts are contacted: these calls stay inside Atlassian, so the app keeps "Runs on Atlassian".
import api, { route } from '@forge/api';
import { JiraError, chooseIssueType } from '../domain/jira.js';

const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

// Turns Jira's error body into one readable string.
async function readDetail(res) {
  try {
    const body = await res.json();
    const parts = [
      ...(Array.isArray(body.errorMessages) ? body.errorMessages : []),
      ...Object.entries(body.errors || {}).map(([field, msg]) => `${field}: ${msg}`),
    ];
    return parts.join('; ') || body.message || `HTTP ${res.status}`;
  } catch (e) {
    return `HTTP ${res.status}`;
  }
}

async function failIfNotOk(res) {
  if (!res.ok) throw new JiraError(res.status, await readDetail(res));
  return res;
}

// Runs call(requester) as the app; on 401/403 optionally repeats it as the signed-in user.
// Network or runtime problems become a JiraError without a status so callers have one error type.
async function asAppThenUser(call, allowUserFallback) {
  let res;
  try {
    res = await call(api.asApp());
  } catch (e) {
    throw new JiraError(undefined, e && e.message);
  }
  if (allowUserFallback && (res.status === 401 || res.status === 403)) {
    try {
      res = await call(api.asUser());
    } catch (e) {
      throw new JiraError(undefined, e && e.message);
    }
  }
  return res;
}

// Projects the signed-in user can browse: [{ id, key, name }].
export async function listProjects() {
  // Not wrapped in try/catch on purpose: when the signed-in user has not yet allowed the app, asUser()
  // throws, and Forge only shows the user its "allow access" prompt if that error reaches the platform.
  const res = await api.asUser().requestJira(route`/rest/api/3/project/search?orderBy=name&maxResults=50`, {
    headers: { Accept: 'application/json' },
  });
  await failIfNotOk(res);
  const body = await res.json();
  return (body.values || []).map((p) => ({ id: String(p.id), key: p.key, name: p.name }));
}

// One harmless read as the app (no user fallback on purpose): can the app see this project?
export async function readProjectAsApp(projectKey) {
  let res;
  try {
    res = await api.asApp().requestJira(route`/rest/api/3/project/${projectKey}`, {
      headers: { Accept: 'application/json' },
    });
  } catch (e) {
    throw new JiraError(undefined, e && e.message);
  }
  await failIfNotOk(res);
  const project = await res.json();
  return { id: String(project.id), key: project.key, name: project.name };
}

// Finds a standard issue type for the project instead of assuming "Task" exists.
// First asks the project itself (expand=issueTypes); if that carries no usable type, asks the
// per-project issue type endpoint. Returns { projectId, projectName, issueTypeId, issueTypeName }.
export async function discoverIssueType(projectKey, allowUserFallback) {
  const pres = await asAppThenUser(
    (who) => who.requestJira(route`/rest/api/3/project/${projectKey}?expand=issueTypes`, {
      headers: { Accept: 'application/json' },
    }),
    allowUserFallback
  );
  await failIfNotOk(pres);
  const project = await pres.json();

  let chosen = chooseIssueType(project.issueTypes);
  if (!chosen) {
    const tres = await asAppThenUser(
      (who) => who.requestJira(route`/rest/api/3/issuetype/project?projectId=${String(project.id)}`, {
        headers: { Accept: 'application/json' },
      }),
      allowUserFallback
    );
    await failIfNotOk(tres);
    chosen = chooseIssueType(await tres.json());
  }
  if (!chosen) {
    throw new JiraError(400, 'this project has no standard issue type (only epics or sub-tasks) to create issues with');
  }
  return {
    projectId: String(project.id),
    projectName: project.name,
    issueTypeId: chosen.id,
    issueTypeName: chosen.name,
  };
}

// POST /rest/api/3/issue. Returns { key, id }.
export async function createIssue(payload, allowUserFallback) {
  const res = await asAppThenUser(
    (who) => who.requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    }),
    allowUserFallback
  );
  await failIfNotOk(res);
  const body = await res.json();
  return { key: body.key, id: body.id };
}

// POST /rest/api/3/issue/{key}/comment with an ADF body: { body: <ADF doc> }.
export async function addComment(issueKey, commentBody, allowUserFallback) {
  const res = await asAppThenUser(
    (who) => who.requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(commentBody),
    }),
    allowUserFallback
  );
  await failIfNotOk(res);
}

// Transitions the issue could move through right now.
export async function getTransitions(issueKey, allowUserFallback) {
  const res = await asAppThenUser(
    (who) => who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      headers: { Accept: 'application/json' },
    }),
    allowUserFallback
  );
  await failIfNotOk(res);
  const body = await res.json();
  return body.transitions || [];
}

// POST /rest/api/3/issue/{key}/transitions with { transition: { id } } (Jira answers 204, no body).
export async function doTransition(issueKey, transitionId, allowUserFallback) {
  const res = await asAppThenUser(
    (who) => who.requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ transition: { id: String(transitionId) } }),
    }),
    allowUserFallback
  );
  await failIfNotOk(res);
}
