import assert from 'node:assert/strict';
import { reconcile, escalationHours } from './reconcile.js';
import { buildSeed } from './seed.js';

const H = 3600e3;
const now = Date.now();
const { lots, reports } = buildSeed(now);
const iso = (h) => new Date(now + h * H).toISOString();
const types = (acts) => acts.map((a) => `${a.type}:${a.lotId}`).sort();

// 1. Fresh site: only the two real clusters open incidents
assert.deepEqual(types(reconcile(lots, reports, [], now)), ['open:L1', 'open:L4']);

// 2. Deduplication: L1 already has an open incident
const open1 = { lotId: 'L1', status: 'open', openedAt: iso(-1), escalateAt: iso(5), acknowledgedAt: null, escalatedAt: null };
assert.deepEqual(types(reconcile(lots, reports, [open1], now)), ['open:L4']);

// 3. Escalation fires when overdue and unacknowledged, not when acknowledged
const overdue = { ...open1, escalateAt: iso(-0.5) };
assert.deepEqual(types(reconcile(lots, reports, [overdue], now)), ['escalate:L1', 'open:L4']);
assert.deepEqual(types(reconcile(lots, reports, [{ ...overdue, acknowledgedAt: iso(-0.2) }], now)), ['open:L4']);

// 4. Cool-down: old reports can't reopen a closed incident, fresh ones can
const closedL1 = { lotId: 'L1', status: 'closed', openedAt: iso(-12), closedAt: iso(-1) };
assert.deepEqual(types(reconcile(lots, reports, [closedL1], now)), ['open:L4']);
const fresh = [
  { id: 'n1', lotId: 'L1', reporter: 'Amina', category: 'heat', at: iso(-0.5) },
  { id: 'n2', lotId: 'L1', reporter: 'Ibrahim', category: 'heat', at: iso(-0.4) },
  { id: 'n3', lotId: 'L1', reporter: 'Amina', category: 'heat', at: iso(-0.3) },
];
assert.deepEqual(types(reconcile(lots, [...reports, ...fresh], [closedL1], now)), ['open:L1', 'open:L4']);

// 5. Expired lot with an open incident is closed as a loss
const oldLot = { id: 'X1', crop: 'tomato', qtyKg: 10, location: 'x', harvestedAt: new Date(now - 200 * H).toISOString() };
const openX = { lotId: 'X1', status: 'open', openedAt: iso(-30), escalateAt: iso(-24), acknowledgedAt: null, escalatedAt: null };
assert.deepEqual(types(reconcile([oldLot], [], [openX], now)), ['close:X1']);

// 6. Escalation timer scales with urgency
assert.equal(escalationHours(68), 6);
assert.ok(Math.abs(escalationHours(12) - 1.2) < 1e-9);
assert.equal(escalationHours(3), 1);

console.log('Reconciliation behaves as expected.');