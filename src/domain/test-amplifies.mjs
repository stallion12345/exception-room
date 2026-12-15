// Tests for UPSTREAM_AMPLIFIES: a plot's corroborated FIELD problem lowers the bar by one report (never below 2)
// only for the STORAGE problems it is a plausible amplifier of, the alert names the pair, and the pair is returned.
// The table below is the product owner's own definition. It is a HYPOTHESIS for a small set of pairs, not validated.
// Every probe runs even if an earlier one fails, so one run shows all the damage.
import assert from 'node:assert/strict';
import * as detector from './detector.js';
import { CATEGORIES } from './apply.js';
import { FIELD_CATEGORIES, addFieldReport, buildPlotView } from './plots.js';
import { reconcile } from './reconcile.js';
import { buildSeed, buildProvenanceDemo } from './seed.js';
import { addReport, buildView, refreshState } from './dashboard.js';

const { evaluateLot } = detector;
const H = 3600e3;
const now = Date.parse('2026-12-09T12:00:00.000Z');
const ago = (h) => new Date(now - h * H).toISOString();

// The agreed table. late_harvest is intentionally absent: it amplifies nothing.
const TABLE = {
  pest_damage: ['damage', 'rejection'],
  rough_handling: ['damage', 'rejection'],
  wet_harvest: ['moisture'],
  disease_signs: ['damage', 'moisture', 'rejection'],
};
const listed = (f, s) => Object.prototype.hasOwnProperty.call(TABLE, f) && TABLE[f].includes(s);

// The exact sentence the alert must carry (spec 3.4).
const sentence = (count, field, plot, storage) =>
  `Upstream: ${count} '${field}' field reports from 2 observers on plot ${plot} in the week before harvest are a plausible ` +
  `amplifier of '${storage}' problems, so one fewer report was needed. This is a hypothesis, not a prediction.`;

// A tomato lot harvested 100 h ago (68 h left, so 3 reports are normally needed) on plot P1.
const plotLot = (extra = {}) => ({ id: 'A', crop: 'tomato', plotId: 'P1', qtyKg: 100, location: 'x', harvestedAt: ago(100), ...extra });
const field = (id, who, cat, h) => ({ id, plotId: 'P1', stage: 'field', reporter: who, category: cat, at: ago(h) });
const fieldPair = (cat) => [field(`${cat}-1`, 'Amina', cat, 140), field(`${cat}-2`, 'Ibrahim', cat, 125)];   // before harvest
const post = (id, who, cat, h) => ({ id, lotId: 'A', stage: 'post', reporter: who, category: cat, at: ago(h) });
const two = (cat) => [post(`${cat}-a`, 'Amina', cat, 6), post(`${cat}-b`, 'Musa', cat, 2)];

const seedA = buildSeed(now);
const seedB = buildProvenanceDemo(now);
const demo = () => ({ lots: [...seedA.lots, ...seedB.lots], reports: [...seedA.reports, ...seedB.reports], incidents: [], epoch: 1 });
const view = (state, t = now) => buildView(refreshState(state, t).state, t);
const alerting = (state, id, t = now) => view(state, t).rows.find((r) => r.id === id).alert;

const probes = [];
const probe = (name, fn) => probes.push({ name, fn });

// ---------- The table ----------
probe('1 the table is exactly the agreed one, and late_harvest is absent', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(detector.UPSTREAM_AMPLIFIES)), TABLE);
  assert.equal(Object.prototype.hasOwnProperty.call(detector.UPSTREAM_AMPLIFIES, 'late_harvest'), false);
  for (const [f, list] of Object.entries(detector.UPSTREAM_AMPLIFIES)) {
    assert.ok(FIELD_CATEGORIES.includes(f), `${f} is a real field problem`);
    for (const s of list) assert.ok(CATEGORIES.includes(s), `${f} -> ${s} is a real storage problem`);
  }
});
probe('2 amplifies() matches the table for every pair, and hostile names are never paired', () => {
  for (const f of FIELD_CATEGORIES) for (const s of CATEGORIES) {
    assert.equal(detector.amplifies(f, s), listed(f, s), `${f} / ${s}`);
  }
  assert.equal(detector.amplifies('pest_damage', 'heat'), false, 'heat after pest_damage is unlisted');
  for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '', undefined, null, 7]) {
    assert.equal(detector.amplifies(bad, 'damage'), false, `field name ${String(bad)}`);
    assert.equal(detector.amplifies('pest_damage', bad), false, `storage name ${String(bad)}`);
  }
});

// ---------- The bar ----------
probe('3 a LISTED pair lowers the bar by one, the alert names the pair, and the pair is returned', () => {
  const e = evaluateLot(plotLot(), [...fieldPair('pest_damage'), ...two('damage')], now);
  assert.equal(e.fire, true, '2 damage reports are enough when pest_damage is corroborated');
  assert.equal(e.baseNeed, 3);
  assert.equal(e.need, 2);
  assert.equal(e.category, 'damage');
  assert.equal(e.upstream.category, 'pest_damage');
  assert.ok(e.why.includes(sentence(2, 'pest_damage', 'P1', 'damage')), e.why);
  assert.deepEqual(e.upstreamPair, { field: 'pest_damage', storage: 'damage', plotId: 'P1', count: 2, observers: 2 });
});
probe('4 every pair in the table lowers the bar, and every other pair does not (heat after pest_damage included)', () => {
  for (const f of FIELD_CATEGORIES) for (const s of CATEGORIES) {
    const e = evaluateLot(plotLot(), [...fieldPair(f), ...two(s)], now);
    assert.equal(e.fire, listed(f, s), `${f} + 2 '${s}' reports should ${listed(f, s) ? '' : 'not '}fire`);
    if (listed(f, s)) {
      assert.equal(e.need, 2);
      assert.deepEqual(e.upstreamPair, { field: f, storage: s, plotId: 'P1', count: 2, observers: 2 });
    } else {
      assert.equal(e.need, 3, `${f} / ${s}: the bar stays at 3`);
      assert.equal(e.upstreamPair, null);
      assert.equal(e.upstream, null);
      assert.doesNotMatch(e.why, /Upstream/);
      assert.match(e.why, new RegExp(`^Held: 2 '${s}' report`));
    }
  }
});
probe('5 the bar never drops below 2: with little shelf life left nothing changes and no sentence is added', () => {
  const lot = plotLot({ crop: 'leafy_greens', harvestedAt: ago(60) });   // 12 h left: base need is already 2
  const e = evaluateLot(lot, [...fieldPair('pest_damage'), ...two('damage')], now);
  assert.equal(e.fire, true);
  assert.equal(e.baseNeed, 2);
  assert.equal(e.need, 2);
  assert.doesNotMatch(e.why, /Upstream/, 'the bar did not move, so there is nothing to say');
  assert.equal(e.upstreamPair, null);
  // and one report is never enough, however strong the upstream evidence is
  assert.equal(evaluateLot(lot, [...fieldPair('pest_damage'), post('solo', 'Amina', 'damage', 2)], now).fire, false);
});
probe('6 each category gets its own bar: a lowered category fires while an unlowered one on the same lot does not', () => {
  const e = evaluateLot(plotLot(), [...fieldPair('pest_damage'), ...two('damage'), ...two('heat')], now);
  assert.equal(e.fire, true);
  assert.equal(e.category, 'damage', 'only damage qualifies (heat has 2 reports, needs 3)');
  assert.equal(evaluateLot(plotLot(), [...fieldPair('pest_damage'), ...two('heat')], now).fire, false, 'heat alone stays quiet');
});
probe('7 when several categories qualify the most observers wins, using each category\'s own bar', () => {
  const heat3 = [post('h1', 'Amina', 'heat', 7), post('h2', 'Musa', 'heat', 5), post('h3', 'Ibrahim', 'heat', 3)];   // 3 observers, base bar 3
  for (const rs of [[...fieldPair('pest_damage'), ...two('damage'), ...heat3], [...heat3, ...two('damage'), ...fieldPair('pest_damage')]]) {
    const e = evaluateLot(plotLot(), rs, now);
    assert.equal(e.fire, true);
    assert.equal(e.category, 'heat', 'more observers beats the amplified category, in either order');
    assert.equal(e.need, 3);
    assert.equal(e.upstream, null);
    assert.equal(e.upstreamPair, null);
    assert.doesNotMatch(e.why, /Upstream/);
  }
});
probe('8 with several corroborated field problems, a storage problem is lowered if ANY of them is paired with it', () => {
  const evidence = [...fieldPair('pest_damage'), ...fieldPair('wet_harvest')];
  for (const s of CATEGORIES) {
    const expected = listed('pest_damage', s) || listed('wet_harvest', s);
    const e = evaluateLot(plotLot(), [...evidence, ...two(s)], now);
    assert.equal(e.fire, expected, `storage problem '${s}' should ${expected ? '' : 'not '}be lowered`);
    if (expected) {
      const winner = listed('pest_damage', s) ? 'pest_damage' : 'wet_harvest';   // equal strength: alphabetical
      assert.equal(e.upstreamPair.field, winner);
      assert.equal(e.upstreamPair.storage, s);
      assert.ok(e.why.includes(sentence(2, winner, 'P1', s)), e.why);
    }
  }
});
probe('9 field evidence recorded after harvest, from one observer, or in the wrong week lowers nothing', () => {
  const after = [field('x1', 'Amina', 'pest_damage', 50), field('x2', 'Ibrahim', 'pest_damage', 40)];   // after the 100 h-old harvest
  assert.equal(evaluateLot(plotLot(), [...after, ...two('damage')], now).fire, false);
  const oneObserver = [field('y1', 'Amina', 'pest_damage', 140), field('y2', 'amina ', 'pest_damage', 130)];
  assert.equal(evaluateLot(plotLot(), [...oneObserver, ...two('damage')], now).fire, false);
  const tooEarly = [field('z1', 'Amina', 'pest_damage', 400), field('z2', 'Ibrahim', 'pest_damage', 390)];
  assert.equal(evaluateLot(plotLot(), [...tooEarly, ...two('damage')], now).fire, false);
  // exactly at the harvest moment still counts (the window is inclusive)
  const atHarvest = [field('w1', 'Amina', 'pest_damage', 100), field('w2', 'Ibrahim', 'pest_damage', 120)];
  assert.equal(evaluateLot(plotLot(), [...atHarvest, ...two('damage')], now).fire, true);
});
probe('10 hostile category names do not crash and pair with nothing', () => {
  for (const bad of ['constructor', '__proto__', 'toString']) {
    const e = evaluateLot(plotLot(), [...fieldPair(bad), ...two('damage')], now);
    assert.equal(e.fire, false, `field category ${bad}`);
    assert.equal(e.need, 3);
    assert.equal(e.upstreamPair, null);
  }
});

// ---------- The demo ----------
probe('11 the seeded pair L6 / L7 uses identical DAMAGE reports and only the plot history differs', () => {
  const posts = seedB.reports.filter((r) => r.stage === 'post');
  assert.equal(posts.length, 4);
  assert.ok(posts.every((r) => r.category === 'damage'), 'storage reports are damage');
  const key = (r) => `${r.reporter}|${r.category}`;
  const of = (id) => posts.filter((r) => r.lotId === id).map(key).sort();
  assert.deepEqual(of('L6'), of('L7'));
  const e7 = evaluateLot(seedB.lots.find((l) => l.id === 'L7'), seedB.reports, now);
  assert.equal(e7.fire, true);
  assert.equal(e7.need, 2);
  assert.ok(e7.why.includes(sentence(3, 'pest_damage', 'P1', 'damage')), e7.why);
  assert.deepEqual(e7.upstreamPair, { field: 'pest_damage', storage: 'damage', plotId: 'P1', count: 3, observers: 2 });
  const e6 = evaluateLot(seedB.lots.find((l) => l.id === 'L6'), seedB.reports, now);
  assert.equal(e6.fire, false);
  assert.equal(e6.need, 3);
  assert.equal(e6.upstream, null);
  assert.equal(e6.upstreamPair, null);
});
probe('12 L7 with 2 HEAT reports from 2 observers stays quiet (pest_damage is not paired with heat)', () => {
  const l7 = seedB.lots.find((l) => l.id === 'L7');
  const fields = seedB.reports.filter((r) => r.stage === 'field');
  const heat = [
    { id: 'hh1', lotId: 'L7', stage: 'post', reporter: 'Musa', category: 'heat', at: ago(6) },
    { id: 'hh2', lotId: 'L7', stage: 'post', reporter: 'Ibrahim', category: 'heat', at: ago(2) },
  ];
  const e = evaluateLot(l7, [...fields, ...heat], now);
  assert.equal(e.fire, false);
  assert.equal(e.need, 3);
  assert.equal(e.upstreamPair, null);
  assert.deepEqual(reconcile([l7], [...fields, ...heat], [], now), []);
});
probe('13 the opened incident and the dashboard row carry the pair', () => {
  const act = reconcile(seedB.lots, seedB.reports, [], now).find((a) => a.lotId === 'L7');
  assert.equal(act.category, 'damage');
  assert.deepEqual(act.upstreamPair, { field: 'pest_damage', storage: 'damage', plotId: 'P1', count: 3, observers: 2 });
  const state = refreshState(demo(), now).state;
  assert.deepEqual(state.incidents.find((i) => i.lotId === 'L7').upstreamPair, act.upstreamPair);
  const v = view(demo());
  assert.deepEqual(v.rows.find((r) => r.id === 'L7').upstreamPair, act.upstreamPair);
  assert.equal(v.rows.find((r) => r.id === 'L1').upstreamPair, null, 'L1 has no plot evidence');
  assert.equal(v.rows.find((r) => r.id === 'L6').upstreamPair, null);
});
probe('14 live flips: a damage report flips L6, a heat report does not, and the P2 field report flips it with the pair named', () => {
  assert.equal(alerting(demo(), 'L6'), false);
  assert.equal(alerting(addReport(demo(), { lotId: 'L6', category: 'damage', reporter: 'Amina' }, now + 1000).state, 'L6', now + 1000), true, '3 damage reports from 3 observers');
  assert.equal(alerting(addReport(demo(), { lotId: 'L6', category: 'heat', reporter: 'Amina' }, now + 1000).state, 'L6', now + 1000), false, 'heat is a different problem');
  const flagged = addFieldReport(demo(), { plotId: 'P2', category: 'pest_damage', reporter: 'Amina', daysAgo: 5 }, now).state;
  assert.equal(alerting(flagged, 'L6'), true, 'P2 then has 2 pest_damage reports from 2 observers before L6 was harvested');
  const incident = refreshState(flagged, now).state.incidents.find((i) => i.lotId === 'L6');
  assert.ok(incident.why.includes(sentence(2, 'pest_damage', 'P2', 'damage')), incident.why);
  assert.deepEqual(incident.upstreamPair, { field: 'pest_damage', storage: 'damage', plotId: 'P2', count: 2, observers: 2 });
});
probe('15 flagging P2 for wet_harvest flags the plot but does not move L6 (wet_harvest is not paired with damage)', () => {
  let s = demo();
  s = addFieldReport(s, { plotId: 'P2', category: 'wet_harvest', reporter: 'Amina', daysAgo: 5 }, now).state;
  s = addFieldReport(s, { plotId: 'P2', category: 'wet_harvest', reporter: 'Ibrahim', daysAgo: 6 }, now + 60000).state;
  assert.equal(buildPlotView(s).find((p) => p.plotId === 'P2').flagged, true, 'the plot IS flagged: it is corroborated');
  assert.equal(alerting(s, 'L6', now + 60000), false);
});
probe('16 the plot note says which storage problems the flag lowers the bar for, or that it lowers none', () => {
  const p1 = buildPlotView(demo()).find((p) => p.plotId === 'P1');
  assert.match(p1.note, /For L7, it lowers the bar by one report when the storage problem is 'damage' or 'rejection'/);
  assert.doesNotMatch(p1.note, /disease|treat|spray|dose|chemical/i);
  const lateHarvest = {
    lots: [{ id: 'U1', crop: 'tomato', plotId: 'PU', qtyKg: 1, location: 'x', harvestedAt: ago(100) }],
    reports: [
      { id: 'u1', stage: 'field', plotId: 'PU', reporter: 'A', category: 'late_harvest', at: ago(140) },
      { id: 'u2', stage: 'field', plotId: 'PU', reporter: 'B', category: 'late_harvest', at: ago(130) },
    ],
    incidents: [],
  };
  const note = buildPlotView(lateHarvest)[0].note;
  assert.equal(buildPlotView(lateHarvest)[0].flagged, true, 'still flagged');
  assert.match(note, /No storage problem is paired with it yet/);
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
console.log(`\n${probes.length - failed}/${probes.length} amplification probes pass.`);
if (failed) throw new Error(`${failed} amplification probe(s) failed`);
console.log('Upstream amplification behaves as expected.');
