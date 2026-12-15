// Pure, framework-free logic behind the resolver (spec.md section 5).
// Nothing here reads the clock or touches storage: `now` is always passed in, and every
// function returns new objects instead of changing its input. That keeps it testable with node.
import { evaluateLot, normalizeText } from './detector.js';
import { reconcile } from './reconcile.js';
import { applyActions, CATEGORIES, ESCALATE_TO } from './apply.js';
import { issueNote } from './jira.js';
import { stepsFor } from './steps.js';
import { pluralize } from './text.js';

export const MAX_REPORTS = 300;          // stored reports are capped; the oldest are dropped
export const MAX_REPORTER_LENGTH = 40;   // "Observed by" limit, after trimming

export const emptyState = () => ({ lots: [], reports: [], incidents: [] });

// Whatever came out of storage (undefined on a fresh install) becomes a usable state.
// `epoch` (set when demo data is loaded) is kept when present; it keeps Jira duplicate-guard keys
// from one demo run apart from the next.
export function normalizeState(raw) {
  if (!raw || typeof raw !== 'object') return emptyState();
  return {
    lots: Array.isArray(raw.lots) ? raw.lots : [],
    reports: Array.isArray(raw.reports) ? raw.reports : [],
    incidents: Array.isArray(raw.incidents) ? raw.incidents : [],
    ...(typeof raw.epoch === 'number' ? { epoch: raw.epoch } : {}),
  };
}

// Runs reconcile + applyActions. `changed` tells the caller whether it must save.
// New incidents get a claimId (epoch + deterministic incident id) used by the Jira duplicate guard.
export function refreshState(state, now) {
  const actions = reconcile(state.lots, state.reports, state.incidents, now);
  if (actions.length === 0) return { state, changed: false };
  const known = new Set(state.incidents.map((i) => i.id));
  const incidents = applyActions(state.incidents, actions, now).map((i) =>
    known.has(i.id) || i.claimId ? i : { ...i, claimId: `${state.epoch || 0}:${i.id}` }
  );
  return { state: { ...state, incidents }, changed: true };
}

// "in 2 min" / "in 3.5 h" / "now"; empty if the time is unreadable.
function inText(ms) {
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return 'now';
  const minutes = Math.round(ms / 60000);
  return minutes < 90 ? `in ${minutes} min` : `in ${Math.round(minutes / 6) / 10} h`;
}

const openIncidentFor = (state, lotId) =>
  state.incidents.find((i) => i.lotId === lotId && i.status === 'open');

export const hasOpenIncident = (state, lotId) =>
  typeof lotId === 'string' && !!openIncidentFor(state, lotId);

// ---------- Display wording (no rules here: these only describe what the detector already decided) ----------

// The stored incident text says "reporters"; people read "observers". (Older stored incidents may also say
// "24h" or "reporter(s)", so those forms are still tidied.)
export function plainWording(text) {
  return String(text == null ? '' : text)
    .replace(/reporter\(s\)/g, 'observer(s)')
    .replace(/\breporters\b/g, 'observers')
    .replace(/\breporter\b/g, 'observer')
    .replace(/(\d)h\b/g, '$1 h');
}

// One plain sentence saying why a lot with NO open incident is quiet. This is the product's selling point:
// silence is explained, not just shown. `ev` is the evaluateLot() result; `wasResolved` says the lot has a
// closed incident (its older reports no longer count).
export function quietReason(ev, wasResolved = false) {
  if (typeof ev.remainingHours !== 'number') return plainWording(ev.why);          // unknown crop, bad harvest date
  if (ev.remainingHours === 0) return 'Estimated shelf life has run out, so this is recorded as a loss, not an alert.';
  if (ev.fire) {
    return wasResolved
      ? 'Resolved. Reports from before it was closed no longer count; fresh reports can open a new incident.'
      : 'Enough matching reports have arrived. An incident opens on the next check.';
  }
  if (!ev.reportCount) return 'Nothing reported in the last 24 hours.';
  const same = pluralize(ev.reportCount, `'${ev.category}' report`);
  if (ev.reportCount >= ev.need) {
    return `${same}, but all from the same observer. At least 2 different observers must agree.`;
  }
  if (ev.categoryCount > 1) {
    return `${pluralize(ev.recentCount, 'report')} in the last 24 hours, but spread across ${ev.categoryCount} different problems. Only reports of the same problem add up.`;
  }
  return `${same} so far; ${ev.need} are needed with this much estimated shelf life left, from at least 2 observers.`;
}

// The view model the page renders:
// { rows: [{ id, crop, location, qtyKg, hoursLeft|null, alert, why, reason, note, acknowledged, upstreamPair,
//            steps, issueKey, issueNote }],
//   open: [{ lotId, note, acknowledged, qtyKg, steps, issueKey, issueNote }], atRiskKg }
// Rows are sorted alerts first (stable: lots keep their order inside each group).
// `atRiskKg` is only an internal name: the page shows "X kg under active incidents", the total size of the
// lots covered by open incidents. It is not a measurement of exposure or loss.
// `jiraConfigured` only decides whether "waiting for Jira" notes are shown.
export function buildView(state, now, jiraConfigured = false) {
  const rows = state.lots.map((lot) => {
    const ev = evaluateLot(lot, state.reports, now);
    const inc = openIncidentFor(state, lot.id);
    let note = '';
    if (inc) {
      if (inc.escalatedAt) note = `Escalated to ${inc.escalatedTo}`;
      else if (inc.acknowledgedAt) note = `Acknowledged by ${inc.owner}`;
      else {
        const when = inText(Date.parse(inc.escalateAt) - now);
        note = `${inc.owner}; escalates to ${ESCALATE_TO}${when ? ` ${when}` : ''}`;
      }
    }
    return {
      id: lot.id,
      crop: lot.crop,
      location: lot.location,
      qtyKg: lot.qtyKg,
      hoursLeft: typeof ev.remainingHours === 'number' ? Math.round(ev.remainingHours) : null,
      alert: !!inc,
      why: inc ? inc.why : ev.why,
      // `reason` is `why` in plain words for the page: why it is flagged, or why it is quiet.
      reason: inc
        ? plainWording(inc.why)
        : quietReason(ev, state.incidents.some((i) => i.lotId === lot.id && i.status === 'closed')),
      note,
      acknowledged: !!(inc && inc.acknowledgedAt),
      // The field problem / storage problem pair that lowered this alert's bar (null when none did).
      upstreamPair: inc ? inc.upstreamPair || null : null,
      // General handling checklist for the incident's problem (empty for quiet lots).
      steps: inc ? stepsFor(inc.category) : [],
      issueKey: (inc && inc.issueKey) || '',
      issueNote: inc ? issueNote(inc, jiraConfigured) : '',
    };
  });
  rows.sort((x, y) => Number(y.alert) - Number(x.alert));
  const open = rows
    .filter((r) => r.alert)
    .map((r) => ({
      lotId: r.id, note: r.note, acknowledged: r.acknowledged, qtyKg: r.qtyKg, steps: r.steps,
      issueKey: r.issueKey, issueNote: r.issueNote,
    }));
  return { rows, open, atRiskKg: open.reduce((sum, o) => sum + (Number(o.qtyKg) || 0), 0) };
}

// A double-click, or the same form sent from two tabs, must not count as two reports: the rule counts
// reports, so a repeat would make an alert fire one report early. A submission is a repeat when the same
// person reports the same problem on the same lot (or plot) within this many milliseconds of an earlier one.
export const REPEAT_WINDOW_MS = 5000;

export function isRepeatSubmission(reports, candidate) {
  const keyOf = (r) =>
    `${r.stage === 'field' ? `field:${r.plotId}` : `post:${r.lotId}`}|${normalizeText(r.category)}|${normalizeText(r.reporter)}`;
  const key = keyOf(candidate);
  const at = Date.parse(candidate.at);
  // Only the most recent reports can be a repeat, so look at the last few.
  for (let i = reports.length - 1; i >= 0 && i >= reports.length - 25; i--) {
    const r = reports[i];
    if (r && typeof r === 'object' && keyOf(r) === key && Math.abs(Date.parse(r.at) - at) < REPEAT_WINDOW_MS) return true;
  }
  return false;
}

// The "Observed by" rule, shared by storage reports and field reports:
// trimmed, not empty, at most MAX_REPORTER_LENGTH characters. Returns { reporter } or { error }.
export function validateReporter(value) {
  const reporter = typeof value === 'string' ? value.trim() : '';
  if (!reporter) return { error: 'Enter who observed this.' };
  if (reporter.length > MAX_REPORTER_LENGTH) {
    return { error: `"Observed by" must be ${MAX_REPORTER_LENGTH} characters or fewer.` };
  }
  return { reporter };
}

// Server-side validation for a new storage report. Never trust the browser.
// Returns { state } on success or { error } with a message the page shows as a notice.
export function addReport(state, payload, now) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (typeof p.lotId !== 'string' || !state.lots.some((l) => l.id === p.lotId)) {
    return { error: 'Choose a lot.' };
  }
  if (!CATEGORIES.includes(p.category)) return { error: 'Choose a problem type.' };
  const checked = validateReporter(p.reporter);
  if (checked.error) return { error: checked.error };
  const reporter = checked.reporter;
  const report = {
    id: `r${now}-${state.reports.length}`,
    lotId: p.lotId,
    stage: 'post',
    reporter,
    category: p.category,
    at: new Date(now).toISOString(),
  };
  if (isRepeatSubmission(state.reports, report)) return { state };   // double-click: already stored once
  return { state: { ...state, reports: [...state.reports, report].slice(-MAX_REPORTS) } };
}
