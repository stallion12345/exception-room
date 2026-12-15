// Backend resolver. Thin on purpose: it loads state from Forge storage, calls the pure
// functions in src/domain/, and saves. All rules live in the domain modules (and their tests).
// Jira work lives in src/jira/ and never makes the dashboard fail: its problems are stored on the incident.
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { acknowledge, resolve } from '../domain/apply.js';
import { buildSeed, buildProvenanceDemo } from '../domain/seed.js';
import {
  addReport, buildView, hasOpenIncident, normalizeState,
} from '../domain/dashboard.js';
import { evaluateAndSync } from '../domain/evaluate.js';
import { addFieldReport, buildPlotView, fieldFormOptions } from '../domain/plots.js';
import { JiraError, describeJiraError, explainError, loadSetupView } from '../domain/jira.js';
import * as jira from '../jira/client.js';
import {
  STATE_KEY, clearConfig, loadConfig, saveConfig, selfTestClaim,
} from '../jira/sync.js';
import { makeIo } from '../runtime.js';

const resolver = new Resolver();

// Page loads have a signed-in user, so a refused app call to Jira may be repeated as that user.
const io = makeIo({ allowUserFallback: true });

// Everything is one record under one key: { lots, reports, incidents, epoch }.
// Writes are last-write-wins (documented limit; fine for a demo).
const load = async () => normalizeState(await kvs.get(STATE_KEY));
const save = (state) => kvs.set(STATE_KEY, state);

// Jira keys look like EX or MYPROJ1. Anything else is rejected before it reaches a URL.
const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,24}$/;

// Shows the page. The evaluation pass (reconcile, save if changed, sync with Jira) is the same function
// the scheduled trigger runs; the page then reads the result back so Jira keys and notes are current.
resolver.define('getDashboard', async () => {
  const now = Date.now();
  const { state, info } = await evaluateAndSync({ now, io });
  const latest = info.configured ? await load() : state;
  return {
    ...buildView(latest, now, info.configured),
    plots: buildPlotView(latest),                // which plots are corroborated right now
    fieldForm: fieldFormOptions(latest, now),    // choices for the "Report a field problem" form
    jira: info,
  };
});

// Builds fresh synthetic data relative to "now" (never at install time) and replaces the stored state.
// `epoch` separates this demo run's Jira duplicate-guard keys from any earlier run.
resolver.define('loadDemo', async () => {
  const now = Date.now();
  const seed = buildSeed(now);
  const provenance = buildProvenanceDemo(now);
  await save({
    lots: [...seed.lots, ...provenance.lots],
    reports: [...seed.reports, ...provenance.reports],
    incidents: [],
    epoch: now,
  });
  return { ok: true };
});

// Back to the empty state. The Jira project choice is kept.
resolver.define('resetDemo', async () => {
  await kvs.delete(STATE_KEY);
  return { ok: true };
});

// payload: { lotId, category, reporter }. Returns { ok: true } or { error } (shown as a notice).
resolver.define('addReport', async ({ payload }) => {
  const result = addReport(await load(), payload, Date.now());
  if (result.error) return { error: result.error };
  await save(result.state);
  return { ok: true };
});

// payload: { plotId, category, reporter, daysAgo }. Stores a stage:'field' report on a plot (validated like
// addReport). The next getDashboard re-evaluates, so a lot whose plot just became corroborated flips then.
resolver.define('addFieldReport', async ({ payload }) => {
  const result = addFieldReport(await load(), payload, Date.now());
  if (result.error) return { error: result.error };
  await save(result.state);
  return { ok: true };
});

// payload: { lotId }. The Jira comment is added right away if Jira is set up (failures are stored, not thrown).
resolver.define('acknowledge', async ({ payload }) => {
  const lotId = payload && payload.lotId;
  const state = await load();
  if (!hasOpenIncident(state, lotId)) return { error: 'There is no open incident for that lot.' };
  const now = Date.now();
  await save({ ...state, incidents: acknowledge(state.incidents, lotId, now) });
  await io.sync(now);
  return { ok: true };
});

// payload: { lotId }. Also comments and, if a safe transition exists, moves the Jira issue to Done.
resolver.define('resolve', async ({ payload }) => {
  const lotId = payload && payload.lotId;
  const state = await load();
  if (!hasOpenIncident(state, lotId)) return { error: 'There is no open incident for that lot.' };
  const now = Date.now();
  await save({ ...state, incidents: resolve(state.incidents, lotId, now) });
  await io.sync(now);
  return { ok: true };
});

// ---------- Jira setup screen ----------

// Returns { config, projects, projectsError }. The project list is read as the signed-in user.
resolver.define('getSetup', () => loadSetupView({ loadConfig, listProjects: jira.listProjects }));

// payload: { projectKey }. Checks the project is visible to the user, discovers a standard issue
// type, and stores { projectKey, issueTypeId, ... }. Returns { ok, config } or { error }.
resolver.define('saveSetup', async ({ payload }) => {
  const projectKey = payload && payload.projectKey;
  if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) return { error: 'Choose a project.' };
  try {
    const projects = await jira.listProjects();
    const project = projects.find((p) => p.key === projectKey);
    if (!project) return { error: 'That project is not visible to you. Choose another one.' };
    const found = await jira.discoverIssueType(project.key, true);
    const config = {
      projectKey: project.key,
      projectId: found.projectId,
      projectName: project.name,
      issueTypeId: found.issueTypeId,
      issueTypeName: found.issueTypeName,
      savedAt: new Date().toISOString(),
    };
    await saveConfig(config);
    return { ok: true, config };
  } catch (e) {
    return { error: explainError(e, projectKey) };
  }
});

// payload: { projectKey? } (defaults to the saved project). One harmless read as the app, plus a
// check that the duplicate guard works. Returns { ok, message } with instructions when it fails.
resolver.define('verifyJira', async ({ payload }) => {
  const saved = await loadConfig();
  const projectKey = (payload && payload.projectKey) || (saved && saved.projectKey);
  if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
    return { ok: false, message: 'Choose a project first.' };
  }
  try {
    const project = await jira.readProjectAsApp(projectKey);
    const guard = await selfTestClaim(Date.now());
    if (!guard) {
      return {
        ok: false,
        message: `The app can see project ${project.key}, but the duplicate-protection check failed, so Jira issues could be created twice. Do not rely on Jira issues yet and tell the developer.`,
      };
    }
    return { ok: true, message: `The app can see project ${project.key} (${project.name}) and duplicate protection works. Press Save setup to use it.` };
  } catch (e) {
    if (e instanceof JiraError && [401, 403, 404].includes(e.status)) {
      return {
        ok: false,
        message: `The Exception Room app cannot see project ${projectKey} (Jira answered HTTP ${e.status}). In Jira, open the project, go to Project settings and give the Exception Room app access to the project (for example through a project role that can browse and create issues), or choose another project. Then press Verify Jira access again.`,
      };
    }
    return { ok: false, message: describeJiraError({ status: e && e.status, detail: e && (e.detail || e.message), projectKey }) };
  }
});

// Turns Jira issue creation off again (incidents keep working in the dashboard).
resolver.define('clearSetup', async () => {
  await clearConfig();
  return { ok: true };
});

export const handler = resolver.getDefinitions();
