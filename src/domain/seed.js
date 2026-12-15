// Timestamps are relative to "now", so the demo fires whenever you load it.
export function buildSeed(now) {
  const ago = (h) => new Date(now - h * 3600e3).toISOString();
  const lots = [
    { id: 'L1', crop: 'tomato',       qtyKg: 800, location: 'Kano Aggregation Point', harvestedAt: ago(100) },
    { id: 'L2', crop: 'tomato',       qtyKg: 500, location: 'Jos Transit',            harvestedAt: ago(100) },
    { id: 'L3', crop: 'tomato',       qtyKg: 600, location: 'Kaduna Store',           harvestedAt: ago(100) },
    { id: 'L4', crop: 'leafy_greens', qtyKg: 200, location: 'Kano Market Truck',      harvestedAt: ago(60) },
    { id: 'L5', crop: 'tomato',       qtyKg: 400, location: 'Katsina Store',          harvestedAt: ago(100) },
  ];
  const rep = (id, lotId, reporter, category, h) => ({ id, lotId, reporter, category, at: ago(h) });
  const reports = [
    // L1: should fire (3 heat reports, 2 reporters)
    rep('r1', 'L1', 'Amina', 'heat', 9), rep('r2', 'L1', 'Musa', 'heat', 5), rep('r3', 'L1', 'Amina', 'heat', 2),
    // L2: must stay quiet (3 reports, one reporter)
    rep('r4', 'L2', 'Musa', 'delay', 8), rep('r5', 'L2', 'Musa', 'delay', 5), rep('r6', 'L2', 'Musa', 'delay', 1),
    // L3: must stay quiet (3 reports, 3 different problems)
    rep('r7', 'L3', 'Amina', 'heat', 7), rep('r8', 'L3', 'Musa', 'rejection', 4), rep('r9', 'L3', 'Ibrahim', 'delay', 2),
    // L4: should fire (little shelf life left, so 2 reports are enough)
    rep('r10', 'L4', 'Ibrahim', 'delay', 6), rep('r11', 'L4', 'Amina', 'delay', 3),
    // L5: must stay quiet (reports are older than the 24h window)
    rep('r12', 'L5', 'Amina', 'heat', 40), rep('r13', 'L5', 'Musa', 'heat', 36), rep('r14', 'L5', 'Ibrahim', 'heat', 30),
  ];
  return { lots, reports };
}


// Two identical lots with identical storage reports (physical damage). Only the plot's history differs:
// P1 has corroborated pest damage, which UPSTREAM_AMPLIFIES pairs with 'damage', so L7's bar is one report lower.
export function buildProvenanceDemo(now) {
  const ago = (h) => new Date(now - h * 3600e3).toISOString();
  const field = (id, plotId, reporter, category, h) => ({ id, plotId, stage: 'field', reporter, category, at: ago(h) });
  const post = (id, lotId, reporter, category, h) => ({ id, lotId, stage: 'post', reporter, category, at: ago(h) });

  const lots = [
    { id: 'L6', crop: 'tomato', plotId: 'P2', qtyKg: 700, location: 'Kano Aggregation Point', harvestedAt: ago(100) },
    { id: 'L7', crop: 'tomato', plotId: 'P1', qtyKg: 700, location: 'Kano Aggregation Point', harvestedAt: ago(100) },
  ];
  const reports = [
    // P1: corroborated pest damage before harvest (flagged)
    field('f1', 'P1', 'Amina', 'pest_damage', 140), field('f2', 'P1', 'Ibrahim', 'pest_damage', 125), field('f3', 'P1', 'Amina', 'pest_damage', 110),
    // P2: a single observation (not enough)
    field('f4', 'P2', 'Musa', 'pest_damage', 120),
    // identical storage reports on both lots
    post('p1', 'L6', 'Musa', 'damage', 6), post('p2', 'L6', 'Ibrahim', 'damage', 2),
    post('p3', 'L7', 'Musa', 'damage', 6), post('p4', 'L7', 'Ibrahim', 'damage', 2),
  ];
  return { lots, reports };
}