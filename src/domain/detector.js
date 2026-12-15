import { pluralize } from './text.js';

const HOUR = 3600e3;

// Illustrative defaults, not field-calibrated. Replace with cited post-harvest figures before submitting.
export const CROPS = {
  tomato:       { shelfLifeHours: 168 },
  leafy_greens: { shelfLifeHours: 72 },
  maize_dry:    { shelfLifeHours: 4320 },
};
export const WINDOW_HOURS = 24;        // post-harvest corroboration window
export const PLOT_WINDOW_HOURS = 168;  // field evidence: the week before harvest
export const MIN_REPORTERS = 2;

// Which STORAGE problems a corroborated FIELD problem on the plot is a plausible amplifier of (spec.md 3.4).
// Key = field problem (FIELD_CATEGORIES in plots.js). Value = the storage problems (CATEGORIES in apply.js)
// whose report bar drops by one (never below 2) while that field problem is corroborated on the lot's plot.
//
// This table is a HYPOTHESIS for a small set of pairs. The product owner defined it; it has not been
// validated against real outcomes. late_harvest is intentionally absent: it amplifies nothing.
export const UPSTREAM_AMPLIFIES = Object.freeze({
  pest_damage: Object.freeze(['damage', 'rejection']),
  rough_handling: Object.freeze(['damage', 'rejection']),
  wet_harvest: Object.freeze(['moisture']),
  disease_signs: Object.freeze(['damage', 'moisture', 'rejection']),
});

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Is this storage problem listed for this field problem? Names that are not in the table (including
// built-in property names such as 'constructor') are never paired.
export function amplifies(fieldCategory, storageCategory) {
  if (typeof fieldCategory !== 'string' || typeof storageCategory !== 'string') return false;
  return hasOwn(UPSTREAM_AMPLIFIES, fieldCategory) && UPSTREAM_AMPLIFIES[fieldCategory].includes(storageCategory);
}

// The storage problems a field problem is paired with (a fresh list; empty if none or unknown).
export function amplifiedProblems(fieldCategory) {
  return typeof fieldCategory === 'string' && hasOwn(UPSTREAM_AMPLIFIES, fieldCategory)
    ? [...UPSTREAM_AMPLIFIES[fieldCategory]]
    : [];
}

// THE one place that decides when two typed names are "the same". Used for observers
// (reporter) and for problem categories: Unicode NFKC, trim, collapse inner whitespace,
// lower-case. Anything that is not a string becomes '' and is treated as missing.
export function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
export const normalizeReporter = normalizeText;

// Timestamps must be ISO-style strings. Anything else is NaN, which never matches a window.
const toMs = (value) => (typeof value === 'string' ? Date.parse(value) : NaN);

// Turns raw report records into clean { reporter, category, t } entries.
// Dropped: non-objects, reports rejected by `matches`, reports with no readable observer,
// category or time, and exact duplicates (same id AND same content count once; the same id
// with different content is kept, so evidence is never lost to an id collision).
// `matches` runs first and is cheap, so unrelated reports are never parsed.
function cleanReports(reports, matches) {
  const out = [];
  if (!Array.isArray(reports)) return out;
  const seen = new Set();
  for (const r of reports) {
    if (!r || typeof r !== 'object' || !matches(r)) continue;
    const reporter = normalizeText(r.reporter);
    const category = normalizeText(r.category);
    const t = toMs(r.at);
    if (!reporter || !category || Number.isNaN(t)) continue;
    if (r.id !== undefined && r.id !== null) {
      const key = JSON.stringify([r.id, r.lotId, r.plotId, r.stage, reporter, category, t]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push({ reporter, category, t });
  }
  return out;
}

// Groups clean reports by category. `better` orders groups that do NOT qualify (most reports, then most
// distinct observers, then alphabetical) and is also used by plotEvidence. Input order never matters.
// A Map is used so category names like 'constructor' or '__proto__' are plain labels.
function groupByCategory(clean) {
  const groups = new Map();
  for (const r of clean) {
    let g = groups.get(r.category);
    if (!g) groups.set(r.category, (g = { category: r.category, count: 0, reporterSet: new Set() }));
    g.count += 1;
    g.reporterSet.add(r.reporter);
  }
  return [...groups.values()].map((g) => ({ category: g.category, count: g.count, reporters: g.reporterSet.size }));
}
const better = (a, b) =>
  a.count !== b.count ? a.count > b.count
  : a.reporters !== b.reporters ? a.reporters > b.reporters
  : a.category < b.category;

// Which of two categories that BOTH qualify is the one reported: the most distinct observers, then the
// most reports, then the alphabetically first name (so the answer never depends on the order of the reports).
const betterQualified = (a, b) =>
  a.reporters !== b.reporters ? a.reporters > b.reporters
  : a.count !== b.count ? a.count > b.count
  : a.category < b.category;

// Less shelf life left means fewer reports are needed to act.
export function requiredReports(fractionLeft) {
  if (fractionLeft > 0.6) return 4;
  if (fractionLeft > 0.25) return 3;
  return 2;
}

// ALL corroborated field (pre-harvest) problems on the lot's plot in the week before harvest, strongest first
// (most reports, then most observers, then alphabetical). Each is { plotId, category, count, observers }.
// Field reports look like: { stage: 'field', plotId, reporter, category, at }
export function plotEvidenceAll(lot, reports) {
  if (!lot || !lot.plotId) return [];
  const end = toMs(lot.harvestedAt);
  if (Number.isNaN(end)) return [];
  const start = end - PLOT_WINDOW_HOURS * HOUR;

  const clean = cleanReports(reports, (r) => r.stage === 'field' && r.plotId === lot.plotId)
    .filter((r) => r.t >= start && r.t <= end);

  return groupByCategory(clean)
    .filter((g) => g.count >= 2 && g.reporters >= MIN_REPORTERS)
    .sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0))
    .map((g) => ({ plotId: lot.plotId, category: g.category, count: g.count, observers: g.reporters }));
}

// The strongest corroborated field problem, or null. (Used to decide whether the plot is "flagged".)
export function plotEvidence(lot, reports) {
  return plotEvidenceAll(lot, reports)[0] || null;
}

export function evaluateLot(lot, reports, now) {
  const crop = lot && typeof lot.crop === 'string' && hasOwn(CROPS, lot.crop) ? CROPS[lot.crop] : null;
  if (!crop) {
    return { lotId: lot && lot.id, fire: false, why: `No shelf-life data for '${lot && lot.crop}'.` };
  }
  const harvested = toMs(lot.harvestedAt);
  if (Number.isNaN(harvested)) {
    return { lotId: lot.id, fire: false, why: 'Missing or unreadable harvest date; cannot work out shelf life.' };
  }
  const shelf = crop.shelfLifeHours;
  const ageH = (now - harvested) / HOUR;
  const remainingHours = Math.max(0, shelf - ageH);
  if (remainingHours === 0) {
    return { lotId: lot.id, fire: false, remainingHours, why: 'Estimated shelf life exhausted; record as a loss, not an alert.' };
  }
  const fractionLeft = remainingHours / shelf;

  const baseNeed = requiredReports(fractionLeft);

  // The bar is decided PER storage problem. It drops by one (never below MIN_REPORTERS) only when the plot has a
  // corroborated field problem whose UPSTREAM_AMPLIFIES list contains THAT storage problem. If several do, the
  // strongest field problem (the first in `evidence`) is the one named.
  const evidence = plotEvidenceAll(lot, reports);
  const barFor = (category) => {
    const amplifier = evidence.find((ev) => amplifies(ev.category, category)) || null;
    return { amplifier, need: amplifier ? Math.max(MIN_REPORTERS, baseNeed - 1) : baseNeed };
  };

  // Storage-side reports for this lot only. Field-stage reports never count here.
  const recent = cleanReports(reports, (r) => r.lotId === lot.id && r.stage !== 'field')
    .filter((r) => r.t <= now && now - r.t <= WINDOW_HOURS * HOUR);

  // Every category is judged on its own: the lot fires if ANY of them has enough reports (its own bar) AND at
  // least MIN_REPORTERS distinct observers. A busy category that does not qualify (for example four reports all
  // from one person) can therefore never hide one that does.
  const groups = groupByCategory(recent).map((g) => ({ ...g, ...barFor(g.category) }));
  const qualifies = (g) => g.count >= g.need && g.reporters >= MIN_REPORTERS;
  let top = null;
  for (const g of groups) if (qualifies(g) && (!top || betterQualified(g, top))) top = g;
  const fire = !!top;
  // Nothing qualifies: describe the category that is closest (the one with the most reports).
  if (!top) for (const g of groups) if (!top || better(g, top)) top = g;

  const need = top ? top.need : baseNeed;
  // The field problem that actually moved the bar for the reported category (null when it did not), and the
  // pair it forms with that storage problem, for the alert text, the page and the Jira issue.
  const upstream = top && top.amplifier && top.need < baseNeed ? top.amplifier : null;
  const upstreamPair = upstream
    ? { field: upstream.category, storage: top.category, plotId: upstream.plotId, count: upstream.count, observers: upstream.observers }
    : null;
  const upstreamNote = upstreamPair
    ? ` Upstream: ${pluralize(upstream.count, `'${upstream.category}' field report`)} from ${pluralize(upstream.observers, 'observer')} ` +
      `on plot ${upstream.plotId} in the week before harvest are a plausible amplifier of '${top.category}' problems, ` +
      'so one fewer report was needed. This is a hypothesis, not a prediction.'
    : '';

  let why;
  if (!top) why = `No reports in the last ${WINDOW_HOURS} h.`;
  else if (fire)
    why = `${pluralize(top.count, `'${top.category}' report`)} from ${pluralize(top.reporters, 'reporter')} in ${WINDOW_HOURS} h; ` +
          `est. ${Math.round(remainingHours)} h of shelf life left, so ${need} are enough to act.` + upstreamNote;
  else
    why = `Held: ${pluralize(top.count, `'${top.category}' report`)} from ${pluralize(top.reporters, 'reporter')}; ` +
          `need ${need} reports and ${MIN_REPORTERS} reporters.` + upstreamNote;

  return {
    lotId: lot.id, fire, remainingHours, fractionLeft, need, baseNeed, upstream, upstreamPair, category: top?.category, why,
    reportCount: top ? top.count : 0, reporterCount: top ? top.reporters : 0,
    // Extra facts for the display only (they take no part in any decision):
    recentCount: recent.length, categoryCount: groups.length,
  };
}
