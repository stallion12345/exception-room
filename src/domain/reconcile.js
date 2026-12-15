import { evaluateLot } from './detector.js';

const H = 3600e3;

export function escalationHours(remainingHours) {
  return Math.min(6, Math.max(1, remainingHours * 0.1));
}

// Latest readable closure time for a lot, or 0 if it was never closed. A closed incident whose
// closedAt is missing or unreadable is skipped (an unreadable time must never block the lot
// from ever reopening).
function lastClosureMs(incidents) {
  let last = 0;
  for (const i of incidents) {
    if (i.status !== 'closed' || typeof i.closedAt !== 'string') continue;
    const t = Date.parse(i.closedAt);
    if (Number.isFinite(t) && t > last) last = t;
  }
  return last;
}

// incident shape: { lotId, status: 'open'|'closed', openedAt, closedAt,
//                   escalateAt, acknowledgedAt, escalatedAt }
export function reconcile(lots, reports, incidents, now) {
  const actions = [];
  const allReports = Array.isArray(reports) ? reports : [];
  for (const lot of lots) {
    const mine = incidents.filter((i) => i && i.lotId === lot.id);
    const open = mine.find((i) => i.status === 'open');
    const lastClosedAt = lastClosureMs(mine);

    // Only reports that can concern this lot are looked at (cheap checks before any date parsing).
    // Cool-down: storage reports at or before the last closure never count; field reports are exempt.
    const usable = allReports.filter((r) => {
      if (!r || typeof r !== 'object') return false;
      if (r.stage === 'field') return !!lot.plotId && r.plotId === lot.plotId;
      return r.lotId === lot.id && Date.parse(r.at) > lastClosedAt;
    });
    const ev = evaluateLot(lot, usable, now);

    if (open) {
      if (ev.remainingHours === 0) {
        actions.push({ type: 'close', lotId: lot.id, reason: ev.why });
      } else if (!open.acknowledgedAt && !open.escalatedAt && now >= Date.parse(open.escalateAt)) {
        actions.push({ type: 'escalate', lotId: lot.id, reason: 'Not acknowledged before the escalation deadline.' });
      }
      continue;
    }

    if (ev.fire) {
      actions.push({
        type: 'open',
        lotId: lot.id,
        category: ev.category,
        reportCount: ev.reportCount,
        reporterCount: ev.reporterCount,
        // The field problem / storage problem pair that lowered the bar (null when none did).
        upstreamPair: ev.upstreamPair || null,
        why: ev.why,
        qtyKg: lot.qtyKg,
        escalateAt: new Date(now + escalationHours(ev.remainingHours) * H).toISOString(),
      });
    }
  }
  return actions;
}
