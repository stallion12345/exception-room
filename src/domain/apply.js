export const CATEGORIES = ['heat', 'delay', 'rejection', 'moisture', 'damage'];
export const OWNER = 'Regional agronomist';        // configurable default
export const ESCALATE_TO = 'Program manager';      // configurable default

// Pure: returns a new incident list. Actions can arrive twice (two page loads at once), so
// every action is idempotent: it only changes an incident that is still in the right state.
export function applyActions(incidents, actions, now) {
  const out = incidents.map((i) => ({ ...i }));
  const iso = new Date(now).toISOString();
  for (const a of actions) {
    if (!a) continue;
    if (a.type === 'open') {
      // One open incident per lot, even if the same "open" action is replayed.
      if (out.some((i) => i.lotId === a.lotId && i.status === 'open')) continue;
      // The id is deterministic (lot + how many incidents the lot already had), NOT time-based:
      // two page loads that open the same incident at the same moment must agree on its id,
      // because the Jira duplicate guard is keyed on it.
      const seq = out.filter((i) => i.lotId === a.lotId).length + 1;
      out.push({
        id: `${a.lotId}-i${seq}`, lotId: a.lotId, status: 'open', category: a.category,
        reportCount: a.reportCount ?? null, reporterCount: a.reporterCount ?? null, upstreamPair: a.upstreamPair ?? null,
        why: a.why, qtyKg: a.qtyKg, owner: OWNER, openedAt: iso, escalateAt: a.escalateAt,
        acknowledgedAt: null, escalatedAt: null, escalatedTo: null, closedAt: null, closeReason: null,
        // Jira bookkeeping (see src/domain/jira.js). 'none' means no issue has been requested yet.
        issueState: 'none', issueKey: null, issueId: null, issueAttempt: 0, issueClaimedAt: null,
        issueError: null, issueErrorAt: null, jiraComments: {}, jiraTransition: null,
      });
      continue;
    }
    const inc = out.find((i) => i.lotId === a.lotId && i.status === 'open');
    if (!inc) continue;
    // Escalate once, and never after a person has acknowledged.
    if (a.type === 'escalate' && !inc.escalatedAt && !inc.acknowledgedAt) {
      inc.escalatedAt = iso;
      inc.escalatedTo = ESCALATE_TO;
    }
    if (a.type === 'close') { inc.status = 'closed'; inc.closedAt = iso; inc.closeReason = a.reason; }
  }
  return out;
}

export function acknowledge(incidents, lotId, now) {
  return incidents.map((i) =>
    i.lotId === lotId && i.status === 'open' && !i.acknowledgedAt
      ? { ...i, acknowledgedAt: new Date(now).toISOString() }
      : i
  );
}

export function resolve(incidents, lotId, now) {
  return incidents.map((i) =>
    i.lotId === lotId && i.status === 'open'
      ? { ...i, status: 'closed', closedAt: new Date(now).toISOString(), closeReason: 'Resolved by a person' }
      : i
  );
}
