// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const h = require('./support/bowl-data');
const box = (x, y, w, h) => ({ closed: true, points: [[x,y],[x+w,y],[x+w,y+h],[x,y+h]] });
async function run(t, parent, change) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'ava-floor-sweep-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = h.designFor(h.circle(30));
  doc.blank.thicknessMm = 19.05;
  const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } };
  const tools = [
    { id: 'ava-flat', kind: 'flat', diameterMm: 6.35, cutLengthMm: 25, materials },
    { id: 'ava-v', kind: 'v', angleDeg: 60, diameterMm: 12.7, tipDiameterMm: 0, cutLengthMm: 25, materials }
  ];
  for (const tool of tools) tool.model = { id: tool.id, version: '1', source: 'Synthetic Ava drawing' };
  tools.push(h.bowlTool());
  doc.layers = [
    { id: 'parent', operation: parent === 'bowl' ? 'bowl-pocket' : 'pocket',
      tool: parent === 'bowl' ? { kind: 'bowl', diameterMm: 12.7, cornerRadiusMm: tools[2].cornerRadiusMm } : { kind: 'flat', diameterMm: 6.35 },
      depthMm: 6, geometry: [parent === 'bowl' ? h.rounded(60,60,10) : box(-30,-30,60,60)] },
    { id: 'name', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, startDepthMm: 6, floorLayerId: 'parent',
      geometry: [box(-10,-5,2,10),box(-4,-5,2,10),box(2,-5,2,10)] }
  ];
  change(doc, tools);
  for (const [name, value] of Object.entries({ design: doc, tools })) fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(value));
  const result = await runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(h.fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
  require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  return result;
}
const pocket = (depth, geometry) => ({ id: 'other', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: depth, geometry });
for (const parent of ['pocket', 'bowl']) {
  for (const [name, change, ok] of [
    ['F1a nearby pocket crosses swept V', d => d.layers.push(pocket(8, [box(4.4,-7,12,14)])), false],
    ['F1b offset outside profile has air', (d, tools) => { tools[1].diameterMm = 3.175; d.layers.push({ id: 'frame', operation: 'profile', side: 'outside', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 7, geometry: [box(-30,-20,39,40)] }); }, true],
    ['F1c surface V only overlaps above floor', d => d.layers.push({ id: 'surface', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, geometry: [box(-10,-5,2,10),box(10,10,12,14)] }), true],
    ['F2 exact parent surface', d => { d.layers[0].depthMm = d.layers[1].startDepthMm = 6.00001; d.layers.push(pocket(6.0001, [box(-12,-8,8,16)])); }, false],
    ['crossing exactly at the emitted floor preserves support', d => d.layers.push(pocket(6, [box(-12,-8,8,16)])), true],
    ['F2 declared stock budget', d => { d.layers[0].depthMm = d.layers[1].startDepthMm = 6.00001; }, true]
  ]) test(parent + ' ' + name, async t => {
    const result = await run(t, parent, change);
    // Design 0.2 section 4: any unrelated removal overlapping a bowl is a layer conflict (CB-ENG03-FF1 B2), so with a bowl
    // parent every case that adds another actor over the bowl refuses, attributed to that actor (d3 merge adaptation).
    const overBowl = parent === 'bowl' && name !== 'F2 declared stock budget';
    const fractionalFlat = parent === 'pocket' && name === 'F2 declared stock budget';
    assert.equal(result.ok, overBowl || fractionalFlat ? false : ok, JSON.stringify(result.checks));
    if (fractionalFlat) {
      assert.ok(result.checks.some(c => c.code === 'floor-reference-invalid'));
      assert.deepEqual(result.files, []);
      assert.deepEqual(result.toolpaths, []);
    }
    if (overBowl) {
      assert.ok(result.checks.some(c => c.code === 'layer-conflict' && c.layer !== 'name' && /cuts across bowl parent/.test(c.message)), JSON.stringify(result.checks));
      assert.deepEqual(result.files, []);
      assert.deepEqual(result.toolpaths, []);
    } else if (!ok) {
      assert.ok(result.checks.some(c => c.code === 'layer-conflict' && c.layer === 'name'), JSON.stringify(result.checks));
      assert.deepEqual(result.files, []);
      assert.deepEqual(result.toolpaths, []);
    }
    // CB-DEPTH-PARITY-E: stock allowance is whole 0.0001 mm units, rounded down (10.04999 -> 10.0499).
    if (name === 'F2 declared stock budget') {
      assert.equal(result.layers.find(l => l.id === 'name').limitMm, 10.0499);
      const zs = result.toolpaths.flatMap(tp => tp.moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2])));
      // The declared layer is not budget-limited here (deepest cut 7.732), so only the upper bound is meaningful.
      assert.ok(zs.every(z => -z <= 10.0499 + 1e-9));
    }
  });
}

for (const parent of ['pocket', 'bowl']) test(parent + ' fractional cap keeps emitted cuts within the exact stock budget', async t => {
  const result = await run(t, parent, d => {
    d.blank.thicknessMm = 10.123456;
    d.layers[0].depthMm = d.layers[1].startDepthMm = 6.00001;
    d.layers[1].geometry = [box(-10,-10,20,20)];
    d.layers[1].floorTool = { kind: 'flat', diameterMm: 6.35 };
  });
  // CB-DEPTH-PARITY-E: stock allowance is whole 0.0001 mm units, rounded down (1.123446 -> 1.1233, after the grid floor rule).
  assert.equal(result.layers.find(l => l.id === 'name').limitMm, 1.1233);
  if (parent === 'pocket') {
    assert.equal(result.ok, false);
    assert.ok(result.checks.some(c => c.code === 'floor-reference-invalid'));
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
  } else {
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    const zs = result.toolpaths.flatMap(tp => tp.moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2])));
    assert.ok(zs.every(z => z >= -(10.123456 - 3)));
    // Cuts stay within the grid budget (parent floor 6 + 1.1233) and within one 0.0001 grid unit of it.
    const deepest = -Math.min(...zs);
    assert.ok(deepest <= 7.1233 + 1e-9 && deepest >= 7.1233 - 0.0001 - 1e-9, String(deepest));
  }
});
