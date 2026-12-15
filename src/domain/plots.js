// Field (pre-harvest) reports and the plot view (spec.md 3.4 and section 5).
// This file only ADDS reports and DISPLAYS what the detector already decides: the rules for when a
// plot counts as corroborated live in plotEvidence() in detector.js and are not changed here.
// Pure and clock-free: `now` is always passed in.
//
// Wording rule for everything shown to people: field reports flag a corroborated problem on a plot.
// They never name a disease and never suggest a treatment; the app points to an agronomist.
import { amplifiedProblems, plotEvidence } from './detector.js';
import { MAX_REPORTS, isRepeatSubmission, validateReporter } from './dashboard.js';
import { pluralize } from './text.js';

const DAY = 24 * 3600e3;
export const MAX_DAYS_AGO = 7;   // matches the 7-day field window in the detector

// Stored value -> label shown in the dropdown (labels stay neutral and make no diagnosis).
export const FIELD_CATEGORY_LABELS = {
  pest_damage: 'Pest damage',
  disease_signs: 'Possible disease signs (unconfirmed)',
  wet_harvest: 'Wet harvest',
  late_harvest: 'Late harvest',
  rough_handling: 'Rough handling',
};
export const FIELD_CATEGORIES = Object.keys(FIELD_CATEGORY_LABELS);

// Plots that exist in the saved state: plots lots came from, and plots that already have field reports.
export function plotIds(state) {
  const ids = new Set();
  for (const lot of state.lots) if (lot && typeof lot.plotId === 'string' && lot.plotId) ids.add(lot.plotId);
  for (const r of state.reports) {
    if (r && r.stage === 'field' && typeof r.plotId === 'string' && r.plotId) ids.add(r.plotId);
  }
  return [...ids].sort();
}

const lotsOnPlot = (state, plotId) => state.lots.filter((l) => l && l.plotId === plotId);

// Server-side validation for a new field report. Same care as addReport: never trust the browser.
// payload: { plotId, category, reporter, daysAgo }. `daysAgo` (0..7, whole days) is when it was seen.
// Why it exists: the detector only counts field reports from the 7 days BEFORE a lot's harvest, so a
// report stamped "now" could never affect a lot harvested yesterday. Letting the person say when they
// saw it is what makes the provenance link testable (and it is true to how scouting reports work).
// Returns { state } or { error }.
export function addFieldReport(state, payload, now) {
  const p = payload && typeof payload === 'object' ? payload : {};
  if (typeof p.plotId !== 'string' || !plotIds(state).includes(p.plotId)) return { error: 'Choose a plot.' };
  if (!FIELD_CATEGORIES.includes(p.category)) return { error: 'Choose a problem type.' };
  const checked = validateReporter(p.reporter);
  if (checked.error) return { error: checked.error };
  const raw = typeof p.daysAgo === 'string' && p.daysAgo.trim() !== '' ? Number(p.daysAgo) : p.daysAgo;
  if (!Number.isInteger(raw) || raw < 0 || raw > MAX_DAYS_AGO) return { error: 'Choose when it was seen.' };

  const report = {
    id: `f${now}-${state.reports.length}`,
    plotId: p.plotId,
    stage: 'field',
    reporter: checked.reporter,
    category: p.category,
    at: new Date(now - raw * DAY).toISOString(),
  };
  if (isRepeatSubmission(state.reports, report)) return { state };   // double-click: already stored once
  return { state: { ...state, reports: [...state.reports, report].slice(-MAX_REPORTS) } };
}

// "4.2 days ago", or '' if the harvest date is unusable.
function harvestAge(lot, now) {
  const t = Date.parse(lot.harvestedAt);
  if (!Number.isFinite(t) || t > now) return '';
  return `${Math.round(((now - t) / DAY) * 10) / 10} days ago`;
}

// Choices for the "Report a field problem" form. The plot label says how long ago each lot was harvested,
// so a judge can pick a "seen" time that falls before it.
export function fieldFormOptions(state, now) {
  const plots = plotIds(state).map((plotId) => {
    const lots = lotsOnPlot(state, plotId);
    const text = lots.length
      ? lots.map((l) => `${l.id}${harvestAge(l, now) ? ` harvested ${harvestAge(l, now)}` : ''}`).join('; ')
      : 'no lot yet';
    return { value: plotId, label: `${plotId} - ${text}` };
  });
  const categories = FIELD_CATEGORIES.map((c) => ({ value: c, label: FIELD_CATEGORY_LABELS[c] }));
  // String values on purpose: "0" (Today) must not look empty to a form's `required` check.
  const seen = Array.from({ length: MAX_DAYS_AGO + 1 }, (_, d) => ({
    value: String(d),
    label: d === 0 ? 'Today' : d === 1 ? '1 day ago' : `${d} days ago`,
  }));
  return { plots, categories, seen };
}

// Which plots are corroborated right now, straight from the detector's own rule (plotEvidence):
// for each lot on the plot, evidence is measured in the 7 days before THAT lot's harvest.
// Returns [{ plotId, lots, flagged, category, count, observers, fieldReports, note }], flagged first.
export function buildPlotView(state) {
  const view = plotIds(state).map((plotId) => {
    const lots = lotsOnPlot(state, plotId);
    let best = null;
    const affected = [];
    for (const lot of lots) {
      const ev = plotEvidence(lot, state.reports);
      if (!ev) continue;
      affected.push(lot.id);
      if (!best || ev.count > best.count || (ev.count === best.count && ev.observers > best.observers)) best = ev;
    }
    const fieldReports = state.reports.filter((r) => r && r.stage === 'field' && r.plotId === plotId).length;
    const reportsText = pluralize(fieldReports, 'field report');
    let note;
    if (best) {
      // Only the storage problems this field problem is paired with (UPSTREAM_AMPLIFIES) get a lower bar.
      const paired = amplifiedProblems(best.category).map((c) => `'${c}'`).join(' or ');
      note = `${pluralize(best.count, `'${best.category}' field report`)} from ${pluralize(best.observers, 'observer')} corroborate a problem on this plot. ` +
        (paired
          ? `For ${affected.join(', ')}, it lowers the bar by one report when the storage problem is ${paired}. `
          : 'No storage problem is paired with it yet, so it does not lower the bar for any lot; it only flags the plot. ') +
        'It raises vigilance only; ask an agronomist what it means.';
    } else if (lots.length === 0) {
      note = `${reportsText}. No lot has been harvested from this plot yet, so there is nothing for ${fieldReports === 1 ? 'it' : 'them'} to attach to.`;
    } else {
      note = `${reportsText}, not corroborated yet. It takes 2 reports of the same problem from 2 different observers in the 7 days before a lot is harvested.`;
    }
    return {
      plotId,
      lots: lots.map((l) => l.id),
      flagged: !!best,
      category: best ? best.category : null,
      count: best ? best.count : 0,
      observers: best ? best.observers : 0,
      fieldReports,
      note,
    };
  });
  view.sort((a, b) => Number(b.flagged) - Number(a.flagged) || (a.plotId < b.plotId ? -1 : 1));
  return view;
}
