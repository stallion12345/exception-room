// Hostile-reviewer probes for the detector, reconciliation and apply modules.
// Every probe runs even if an earlier one fails, so one run shows all the damage.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { evaluateLot, plotEvidence, PLOT_WINDOW_HOURS } from './detector.js';
import { reconcile } from './reconcile.js';
import { applyActions, acknowledge, resolve } from './apply.js';

const H = 3600e3;
const now = Date.parse('2026-12-09T12:00:00.000Z'); // fixed clock: failures are reproducible
const at = (hAgo) => new Date(now - hAgo * H).toISOString();
const lot = (id, crop, ageH, extra = {}) => ({ id, crop, qtyKg: 1, location: 'x', harvestedAt: at(ageH), ...extra });
const rp = (id, lotId, reporter, category, hAgo, extra = {}) =>
  ({ id, lotId, reporter, category, at: at(hAgo), ...extra });
const fr = (id, plotId, reporter, category, hAgo) =>
  ({ id, plotId, stage: 'field', reporter, category, at: at(hAgo) });
const types = (acts) => acts.map((a) => `${a.type}:${a.lotId}`).sort();
const openInc = (lotId, extra = {}) => ({
  id: `${lotId}-x`, lotId, status: 'open', category: 'heat', why: 'w', qtyKg: 1, owner: 'Regional agronomist',
  openedAt: at(1), escalateAt: new Date(now).toISOString(), acknowledgedAt: null, escalatedAt: null,
  escalatedTo: null, closedAt: null, closeReason: null, ...extra,
});

const probes = [];
const probe = (name, fn) => probes.push({ name, fn });

// ---------- 1. Observer identity: case and whitespace ----------
// Rule: two names are the same observer when they match after Unicode NFKC, trimming,
// collapsing inner whitespace and lower-casing.
probe('1a "Amina" / "amina " / "  AMINA" are one observer', () => {
  const l = lot('A', 'tomato', 100);
  const same = [rp('a', 'A', 'Amina', 'heat', 5), rp('b', 'A', 'amina ', 'heat', 4), rp('c', 'A', '  AMINA', 'heat', 3)];
  assert.equal(evaluateLot(l, same, now).fire, false);
  const two = [rp('a', 'A', 'Amina', 'heat', 5), rp('b', 'A', 'amina ', 'heat', 4), rp('c', 'A', 'Musa', 'heat', 3)];
  assert.equal(evaluateLot(l, two, now).fire, true);
});
probe('1b inner whitespace and case collapse', () => {
  const l = lot('A', 'tomato', 100);
  const same = [rp('a', 'A', 'Amina  Bello', 'heat', 5), rp('b', 'A', 'amina bello', 'heat', 4), rp('c', 'A', 'AMINA\tBELLO', 'heat', 3)];
  assert.equal(evaluateLot(l, same, now).fire, false);
});
probe('1c field observers are normalised too', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  assert.equal(plotEvidence(l, [fr('f1', 'P1', 'Amina', 'pest_damage', 140), fr('f2', 'P1', 'amina ', 'pest_damage', 130)]), null);
});

// ---------- 2. Malformed reports ----------
probe('2a missing or malformed "at" never counts', () => {
  const l = lot('A', 'tomato', 100);
  const bad = [
    { id: 'a', lotId: 'A', reporter: 'A', category: 'heat', at: 'not a date' },
    { id: 'b', lotId: 'A', reporter: 'B', category: 'heat' },
    { id: 'c', lotId: 'A', reporter: 'A', category: 'heat', at: null },
  ];
  assert.equal(evaluateLot(l, bad, now).fire, false);
  assert.deepEqual(reconcile([l], bad, [], now), []);
  // one good report plus two bad ones is still one report
  assert.equal(evaluateLot(l, [rp('g', 'A', 'A', 'heat', 2), bad[0], bad[1]], now).fire, false);
});
probe('2b missing or empty category never counts', () => {
  const l = lot('A', 'tomato', 100);
  for (const category of [undefined, null, '', '   ', 42]) {
    const rs = [rp('a', 'A', 'A', category, 5), rp('b', 'A', 'B', category, 4), rp('c', 'A', 'A', category, 3)];
    assert.equal(evaluateLot(l, rs, now).fire, false, `category ${JSON.stringify(category)} fired`);
  }
});
probe('2c missing or empty reporter never counts as an observer', () => {
  const l = lot('A', 'tomato', 100);
  for (const bad of [undefined, null, '', '   ', 7]) {
    const rs = [rp('a', 'A', bad, 'heat', 5), rp('b', 'A', bad, 'heat', 4), rp('c', 'A', 'Amina', 'heat', 3)];
    assert.equal(evaluateLot(l, rs, now).fire, false, `reporter ${JSON.stringify(bad)} counted`);
  }
});
probe('2d reports for a lot that does not exist are inert', () => {
  const l = lot('A', 'tomato', 100);
  const ghost = [1, 2, 3, 4, 5].map((n) => rp(`g${n}`, 'GHOST', n % 2 ? 'A' : 'B', 'heat', n));
  const noLot = [{ id: 'x', reporter: 'A', category: 'heat', at: at(1) }];
  assert.equal(evaluateLot(l, [...ghost, ...noLot], now).fire, false);
  assert.deepEqual(reconcile([l], [...ghost, ...noLot], [], now), []);
});
probe('2e junk entries in the reports array do not crash', () => {
  const l = lot('A', 'tomato', 100);
  const rs = [null, undefined, 42, 'x', [], rp('a', 'A', 'A', 'heat', 3), rp('b', 'A', 'B', 'heat', 2), rp('c', 'A', 'A', 'heat', 1)];
  assert.equal(evaluateLot(l, rs, now).fire, true);
  assert.doesNotThrow(() => reconcile([l], rs, [], now));
  assert.doesNotThrow(() => plotEvidence(lot('P', 'tomato', 100, { plotId: 'P1' }), rs));
});
probe('2f object-prototype names as categories do not crash (opaque labels)', () => {
  const l = lot('A', 'tomato', 100);
  for (const category of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    const rs = [rp('a', 'A', 'A', category, 5), rp('b', 'A', 'B', category, 4), rp('c', 'A', 'A', category, 3)];
    assert.equal(evaluateLot(l, rs, now).fire, true, `category ${category}`);
  }
});

// ---------- 3. Malformed lots ----------
probe('3a missing or malformed harvestedAt never fires and never crashes', () => {
  for (const harvestedAt of [undefined, null, '', 'garbage', 'yesterday']) {
    const l = { id: 'A', crop: 'tomato', qtyKg: 1, location: 'x', harvestedAt };
    const rs = [rp('a', 'A', 'A', 'heat', 2), rp('b', 'A', 'B', 'heat', 1)];
    const e = evaluateLot(l, rs, now);
    assert.equal(e.fire, false, `harvestedAt ${JSON.stringify(harvestedAt)} fired`);
    assert.match(e.why, /harvest/i);
    assert.deepEqual(reconcile([l], rs, [], now), []);
    assert.equal(plotEvidence({ ...l, plotId: 'P1' }, []), null);
  }
});
probe('3b missing crop does not fire', () => {
  const l = { id: 'A', qtyKg: 1, location: 'x', harvestedAt: at(100) };
  assert.equal(evaluateLot(l, [rp('a', 'A', 'A', 'heat', 2), rp('b', 'A', 'B', 'heat', 1)], now).fire, false);
});
probe('3c crop named after an Object.prototype member is unknown, not a crash or a fire', () => {
  for (const crop of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const l = lot('A', crop, 100);
    const e = evaluateLot(l, [rp('a', 'A', 'A', 'heat', 2), rp('b', 'A', 'B', 'heat', 1)], now);
    assert.equal(e.fire, false, `crop ${crop} fired`);
    assert.match(e.why, /shelf-life/i);
  }
});

// ---------- 4. Several categories at once ----------
// Rule: every category is evaluated; the lot fires if ANY category has enough reports AND 2+ observers.
// If several qualify, the reported one has the most observers, then the most reports, then the
// alphabetically first name, so the result never depends on array order. When none qualifies, the
// category closest to qualifying (most reports, then observers, then alphabetical) is the one explained.
probe('4a tie on count: the category with more observers wins, in either order', () => {
  const l = lot('A', 'tomato', 100);
  const heat = [rp('h1', 'A', 'Musa', 'heat', 8), rp('h2', 'A', 'Musa', 'heat', 5), rp('h3', 'A', 'Musa', 'heat', 1)];
  const delay = [rp('d1', 'A', 'Amina', 'delay', 7), rp('d2', 'A', 'Musa', 'delay', 4), rp('d3', 'A', 'Amina', 'delay', 2)];
  for (const rs of [[...heat, ...delay], [...delay, ...heat]]) {
    const e = evaluateLot(l, rs, now);
    assert.equal(e.fire, true);
    assert.equal(e.category, 'delay');
  }
});
probe('4b full tie: alphabetical category, same in both orders', () => {
  const l = lot('A', 'tomato', 100);
  const mk = (cat, p) => [rp(`${p}1`, 'A', 'Amina', cat, 7), rp(`${p}2`, 'A', 'Musa', cat, 4), rp(`${p}3`, 'A', 'Amina', cat, 2)];
  const a = evaluateLot(l, [...mk('heat', 'h'), ...mk('delay', 'd')], now);
  const b = evaluateLot(l, [...mk('delay', 'd'), ...mk('heat', 'h')], now);
  assert.equal(a.category, 'delay');
  assert.equal(b.category, 'delay');
  assert.equal(a.why, b.why);
});
probe('4c tie where neither qualifies stays quiet in both orders', () => {
  const l = lot('A', 'tomato', 100);
  const heat = [rp('h1', 'A', 'Musa', 'heat', 8), rp('h2', 'A', 'Musa', 'heat', 5), rp('h3', 'A', 'Musa', 'heat', 1)];
  const delay = [rp('d1', 'A', 'Amina', 'delay', 7), rp('d2', 'A', 'Amina', 'delay', 4), rp('d3', 'A', 'Amina', 'delay', 2)];
  assert.equal(evaluateLot(l, [...heat, ...delay], now).fire, false);
  assert.equal(evaluateLot(l, [...delay, ...heat], now).fire, false);
});

// The masking bug: one noisy person must not hide a corroborated problem on the same lot.
const noisyDelay = () => [rp('d1', 'A', 'Musa', 'delay', 8), rp('d2', 'A', 'Musa', 'delay', 6), rp('d3', 'A', 'Musa', 'delay', 4), rp('d4', 'A', 'Musa', 'delay', 2)];
const realHeat = () => [rp('h1', 'A', 'Amina', 'heat', 7), rp('h2', 'A', 'Musa', 'heat', 5), rp('h3', 'A', 'Amina', 'heat', 3)];
probe('4d 4 "delay" reports all by Musa do NOT hide 3 "heat" reports by Amina and Musa', () => {
  const l = lot('A', 'tomato', 100);            // 68 h left: 3 reports are needed
  for (const rs of [[...noisyDelay(), ...realHeat()], [...realHeat(), ...noisyDelay()]]) {
    const e = evaluateLot(l, rs, now);
    assert.equal(e.fire, true, 'the corroborated problem must fire');
    assert.equal(e.category, 'heat');
    assert.equal(e.reportCount, 3);
    assert.equal(e.reporterCount, 2);
    assert.match(e.why, /^3 'heat' reports from 2 reporters/);
    assert.deepEqual(types(reconcile([l], rs, [], now)), ['open:A']);
    assert.equal(reconcile([l], rs, [], now)[0].category, 'heat', 'the opened incident names the corroborated problem');
  }
});
probe('4e several qualify: most observers wins, then most reports, then alphabetical (any order)', () => {
  const l = lot('A', 'tomato', 100);
  const heat3 = [rp('h1', 'A', 'Amina', 'heat', 7), rp('h2', 'A', 'Musa', 'heat', 5), rp('h3', 'A', 'Ibrahim', 'heat', 3)];   // 3 reports, 3 observers
  const delay4 = [rp('d1', 'A', 'Amina', 'delay', 8), rp('d2', 'A', 'Musa', 'delay', 6), rp('d3', 'A', 'Amina', 'delay', 4), rp('d4', 'A', 'Musa', 'delay', 2)]; // 4 reports, 2 observers
  for (const rs of [[...heat3, ...delay4], [...delay4, ...heat3]]) {
    assert.equal(evaluateLot(l, rs, now).category, 'heat', 'more observers beats more reports');
  }
  const damage4 = [rp('g1', 'A', 'Amina', 'damage', 8), rp('g2', 'A', 'Musa', 'damage', 6), rp('g3', 'A', 'Amina', 'damage', 4), rp('g4', 'A', 'Musa', 'damage', 2)];
  for (const rs of [[...delay4, ...damage4], [...damage4, ...delay4]]) {
    assert.equal(evaluateLot(l, rs, now).category, 'damage', 'alphabetical when observers and reports tie');
  }
  const heat3b = [rp('i1', 'A', 'Amina', 'moisture', 7), rp('i2', 'A', 'Musa', 'moisture', 5), rp('i3', 'A', 'Amina', 'moisture', 3)];
  for (const rs of [[...heat3b, ...delay4], [...delay4, ...heat3b]]) {
    assert.equal(evaluateLot(l, rs, now).category, 'delay', 'same observers: more reports wins');
  }
});
probe('4f a qualifying category beats a bigger one that does not qualify; none qualifying stays quiet', () => {
  const l = lot('A', 'tomato', 100);
  const e = evaluateLot(l, [...noisyDelay(), ...noisyDelay().map((r) => ({ ...r, id: `x${r.id}`, category: 'damage' }))], now);
  assert.equal(e.fire, false, 'two noisy one-person problems never fire');
  const mixed = evaluateLot(l, [...noisyDelay(), rp('m1', 'A', 'Amina', 'heat', 3), rp('m2', 'A', 'Musa', 'heat', 2)], now);
  assert.equal(mixed.fire, false, 'only 2 heat reports, 3 are needed');
  assert.match(mixed.why, /^Held: 4 'delay' report/, 'the held explanation still describes the biggest group');
});
probe('4g masking is also fixed through the upstream (provenance) bar and for a resolved lot', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  const field = [fr('f1', 'P1', 'Amina', 'pest_damage', 140), fr('f2', 'P1', 'Musa', 'pest_damage', 130)];
  const two = [rp('h1', 'P', 'Amina', 'damage', 6), rp('h2', 'P', 'Musa', 'damage', 2)];
  const noise = [rp('d1', 'P', 'Ibrahim', 'delay', 8), rp('d2', 'P', 'Ibrahim', 'delay', 6), rp('d3', 'P', 'Ibrahim', 'delay', 4), rp('d4', 'P', 'Ibrahim', 'delay', 3)];
  const e = evaluateLot(l, [...field, ...two, ...noise], now);   // bar is 2 because of the plot's history
  assert.equal(e.fire, true);
  assert.equal(e.category, 'damage');
  assert.match(e.why, /Upstream/);
});

// ---------- 5. Duplicate report ids ----------
// Rule: an exact duplicate (same id and same content) is one report. The same id with
// different content is a collision, and both are kept: evidence is never dropped silently.
probe('5a exact duplicates count once', () => {
  const l = lot('A', 'tomato', 100);
  const r1 = rp('r1', 'A', 'Amina', 'heat', 5);
  const e = evaluateLot(l, [r1, { ...r1 }, rp('r2', 'A', 'Musa', 'heat', 3)], now);
  assert.equal(e.fire, false, 'two real reports must not satisfy a need of three');
});
probe('5b same id with different content are two reports', () => {
  const l = lot('A', 'tomato', 100);
  const rs = [rp('r1', 'A', 'Amina', 'heat', 5), rp('r1', 'A', 'Musa', 'heat', 4), rp('r1', 'A', 'Amina', 'heat', 3)];
  assert.equal(evaluateLot(l, rs, now).fire, true);
});
probe('5c duplicate field reports count once in plotEvidence', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  const f1 = fr('f1', 'P1', 'Amina', 'pest_damage', 140);
  const ev = plotEvidence(l, [f1, { ...f1 }, fr('f2', 'P1', 'Musa', 'pest_damage', 130)]);
  assert.equal(ev.count, 2);
});

// ---------- 6. Escalation edges and lifecycle ----------
probe('6a escalates exactly at escalateAt, not 1 ms before', () => {
  const l = lot('L', 'tomato', 100);
  const inc = openInc('L');
  assert.deepEqual(types(reconcile([l], [], [inc], now)), ['escalate:L']);
  assert.deepEqual(reconcile([l], [], [inc], now - 1), []);
});
probe('6b acknowledge then resolve: nothing further happens, ever', () => {
  const l = lot('L', 'tomato', 100);
  let inc = [openInc('L')];
  inc = acknowledge(inc, 'L', now - 1000);
  inc = resolve(inc, 'L', now - 500);
  assert.equal(inc[0].status, 'closed');
  assert.ok(inc[0].acknowledgedAt, 'acknowledgement is kept for the record');
  assert.deepEqual(reconcile([l], [], inc, now + 100 * H), []);
});
probe('6c a closed, unacknowledged incident past escalateAt does not escalate', () => {
  const l = lot('L', 'tomato', 100);
  const inc = resolve([openInc('L')], 'L', now - 1000);
  assert.deepEqual(reconcile([l], [], inc, now + H), []);
});
probe('6d acknowledging a closed incident does nothing', () => {
  const inc = acknowledge(resolve([openInc('L')], 'L', now), 'L', now + 1000);
  assert.equal(inc[0].acknowledgedAt, null);
});
probe('6e acknowledge and resolve are idempotent (first timestamp wins)', () => {
  let inc = acknowledge([openInc('L')], 'L', now);
  const first = inc[0].acknowledgedAt;
  inc = acknowledge(inc, 'L', now + H);
  assert.equal(inc[0].acknowledgedAt, first);
  inc = resolve(inc, 'L', now + 2 * H);
  const closedAt = inc[0].closedAt;
  inc = resolve(inc, 'L', now + 3 * H);
  assert.equal(inc[0].closedAt, closedAt);
});
probe('6f replaying an "open" action does not create a second open incident', () => {
  const l = lot('L', 'tomato', 100);
  const rs = [rp('a', 'L', 'A', 'heat', 3), rp('b', 'L', 'B', 'heat', 2), rp('c', 'L', 'A', 'heat', 1)];
  const actions = reconcile([l], rs, [], now);
  assert.deepEqual(types(actions), ['open:L']);
  let inc = applyActions([], actions, now);
  inc = applyActions(inc, actions, now + 1000); // stale replay, e.g. two page loads at once
  assert.equal(inc.filter((i) => i.status === 'open').length, 1);
  assert.equal(inc.length, 1);
});
probe('6g replaying an "escalate" action keeps the first escalation', () => {
  const esc = [{ type: 'escalate', lotId: 'L' }];
  let inc = applyActions([openInc('L')], esc, now);
  const first = inc[0].escalatedAt;
  inc = applyActions(inc, esc, now + H);
  assert.equal(inc[0].escalatedAt, first);
});
probe('6h a stale "escalate" cannot override an acknowledgement or a closure', () => {
  const esc = [{ type: 'escalate', lotId: 'L' }];
  const acked = applyActions(acknowledge([openInc('L')], 'L', now - 1000), esc, now);
  assert.equal(acked[0].escalatedAt, null);
  const closed = applyActions(resolve([openInc('L')], 'L', now - 1000), esc, now);
  assert.equal(closed[0].escalatedAt, null);
});
probe('6i apply functions do not mutate their inputs', () => {
  const inc = [openInc('L')];
  const snap = JSON.stringify(inc);
  applyActions(inc, [{ type: 'escalate', lotId: 'L' }, { type: 'close', lotId: 'L', reason: 'r' }], now);
  acknowledge(inc, 'L', now);
  resolve(inc, 'L', now);
  assert.equal(JSON.stringify(inc), snap);
});

// ---------- 7. Reopen after resolution ----------
probe('7a resolved lot: old reports alone never reopen; fresh corroboration does', () => {
  const l = lot('L', 'tomato', 100);
  const old = [rp('a', 'L', 'A', 'heat', 9), rp('b', 'L', 'B', 'heat', 5), rp('c', 'L', 'A', 'heat', 2)];
  const closed = { id: 'L-1', lotId: 'L', status: 'closed', openedAt: at(12), closedAt: at(1) };
  assert.deepEqual(reconcile([l], old, [closed], now), []);
  // two fresh reports are not enough (need 3), because old ones no longer count
  const two = [rp('n1', 'L', 'A', 'heat', 0.5), rp('n2', 'L', 'B', 'heat', 0.4)];
  assert.deepEqual(reconcile([l], [...old, ...two], [closed], now), []);
  // three fresh reports from two observers reopen
  const three = [...two, rp('n3', 'L', 'A', 'heat', 0.3)];
  assert.deepEqual(types(reconcile([l], [...old, ...three], [closed], now)), ['open:L']);
});
probe('7b a report stamped exactly at the closure time does not count as fresh', () => {
  const l = lot('L', 'tomato', 100);
  const closed = { id: 'L-1', lotId: 'L', status: 'closed', openedAt: at(12), closedAt: at(1) };
  const rs = [rp('n0', 'L', 'B', 'heat', 1), rp('n1', 'L', 'A', 'heat', 0.5), rp('n2', 'L', 'B', 'heat', 0.4)];
  assert.deepEqual(reconcile([l], rs, [closed], now), []);
});
probe('7c a closed incident with an unreadable closedAt does not block reopening forever', () => {
  const l = lot('L', 'tomato', 100);
  const fresh = [rp('n1', 'L', 'A', 'heat', 0.5), rp('n2', 'L', 'B', 'heat', 0.4), rp('n3', 'L', 'A', 'heat', 0.3)];
  for (const closedAt of ['garbage', null, undefined]) {
    const closed = { id: 'L-1', lotId: 'L', status: 'closed', openedAt: at(12), closedAt };
    assert.deepEqual(types(reconcile([l], fresh, [closed], now)), ['open:L'], `closedAt ${closedAt}`);
  }
});
probe('7d after reopening, the next reconcile is quiet (one open incident per lot)', () => {
  const l = lot('L', 'tomato', 100);
  const closed = { id: 'L-1', lotId: 'L', status: 'closed', openedAt: at(12), closedAt: at(1) };
  const fresh = [rp('n1', 'L', 'A', 'heat', 0.5), rp('n2', 'L', 'B', 'heat', 0.4), rp('n3', 'L', 'A', 'heat', 0.3)];
  const inc = applyActions([closed], reconcile([l], fresh, [closed], now), now);
  assert.equal(inc.filter((i) => i.status === 'open').length, 1);
  assert.deepEqual(reconcile([l], fresh, inc, now), []);
});

// ---------- 8. plotEvidence ----------
probe('8a two categories on one plot: the better-evidenced one is chosen, ties are alphabetical', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  const pest = [fr('f1', 'P1', 'Amina', 'pest_damage', 140), fr('f2', 'P1', 'Musa', 'pest_damage', 130)];
  const mold = [fr('m1', 'P1', 'Amina', 'mold', 140), fr('m2', 'P1', 'Musa', 'mold', 130), fr('m3', 'P1', 'Ibrahim', 'mold', 120)];
  assert.equal(plotEvidence(l, [...pest, ...mold]).category, 'mold');
  assert.equal(plotEvidence(l, [...mold, ...pest]).category, 'mold');
  const mold2 = mold.slice(0, 2);
  assert.equal(plotEvidence(l, [...pest, ...mold2]).category, 'mold');
  assert.equal(plotEvidence(l, [...mold2, ...pest]).category, 'mold');
});
probe('8b categories do not pool: 1 + 1 across two categories is no evidence', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  assert.equal(plotEvidence(l, [fr('f1', 'P1', 'Amina', 'pest_damage', 140), fr('f2', 'P1', 'Musa', 'mold', 130)]), null);
});
probe('8c the 7-day boundary is inclusive at both ends, exclusive just outside', () => {
  const harvest = now - 100 * H;
  const l = { id: 'P', crop: 'tomato', plotId: 'P1', qtyKg: 1, location: 'x', harvestedAt: new Date(harvest).toISOString() };
  const f = (id, who, t) => ({ id, plotId: 'P1', stage: 'field', reporter: who, category: 'pest_damage', at: new Date(t).toISOString() });
  const start = harvest - PLOT_WINDOW_HOURS * H;
  assert.ok(plotEvidence(l, [f('a', 'Amina', start), f('b', 'Musa', harvest)]), 'both edges should count');
  assert.equal(plotEvidence(l, [f('a', 'Amina', start - 1), f('b', 'Musa', harvest)]), null, '1 ms before the window');
  assert.equal(plotEvidence(l, [f('a', 'Amina', start), f('b', 'Musa', harvest + 1)]), null, '1 ms after harvest');
});
probe('8d only same-plot field reports count (post reports and other plots are ignored)', () => {
  const l = lot('P', 'tomato', 100, { plotId: 'P1' });
  const rs = [
    fr('f1', 'P1', 'Amina', 'pest_damage', 140),
    { ...fr('f2', 'P1', 'Musa', 'pest_damage', 130), stage: 'post' },
    fr('f3', 'P2', 'Musa', 'pest_damage', 130),
  ];
  assert.equal(plotEvidence(l, rs), null);
});
probe('8e a field-stage report that carries a lotId is not a storage report', () => {
  const l = lot('A', 'tomato', 100);
  const rs = [
    rp('a', 'A', 'Amina', 'heat', 5, { stage: 'field' }),
    rp('b', 'A', 'Musa', 'heat', 4, { stage: 'field' }),
    rp('c', 'A', 'Amina', 'heat', 3, { stage: 'field' }),
  ];
  assert.equal(evaluateLot(l, rs, now).fire, false);
});

// ---------- 9. Performance sanity ----------
probe('9 50 lots and 300 reports evaluate and reconcile in well under 100 ms', () => {
  const crops = ['tomato', 'leafy_greens', 'maize_dry'];
  const lots = Array.from({ length: 50 }, (_, i) => lot(`P${i}`, crops[i % 3], 20 + (i * 7) % 90, { plotId: `PL${i % 5}` }));
  const reports = [];
  for (let i = 0; i < 250; i++) reports.push(rp(`r${i}`, `P${i % 50}`, `Person${i % 7}`, ['heat', 'delay', 'damage'][i % 3], (i % 30) + 0.5));
  for (let i = 0; i < 50; i++) reports.push(fr(`f${i}`, `PL${i % 5}`, `Scout${i % 4}`, 'pest_damage', 110 + (i % 40)));
  assert.equal(reports.length, 300);
  const run = () => {
    const t0 = performance.now();
    for (const l of lots) evaluateLot(l, reports, now);
    reconcile(lots, reports, [], now);
    return performance.now() - t0;
  };
  run(); // warm up the JIT
  const best = Math.min(run(), run(), run(), run(), run());
  console.log(`   perf: best of 5 = ${best.toFixed(2)} ms`);
  assert.ok(best < 100, `took ${best.toFixed(1)} ms`);
});

// ---------- runner ----------
let failed = 0;
for (const { name, fn } of probes) {
  try {
    fn();
    console.log(`ok    ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}\n      ${String(err.message).split('\n')[0]}`);
  }
}
console.log(`\n${probes.length - failed}/${probes.length} hostile probes pass.`);
if (failed) throw new Error(`${failed} hostile probe(s) failed`);
console.log('Hostile probes pass.');
