// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./support/bowl-data');
const { labelled, box, run, vTool } = require('./support/floor-label');
const big = h.rounded(100, 60, 10);
async function refused(t, depth, angle, configure = () => {}) {
  const bowl = h.bowlTool(), v = vTool(angle);
  configure(bowl, v);
  const right = angle === 60 ? 45.9 : angle === 90 ? 41 : 40.55;
  const result = await run(t, labelled(big, box(right - 12, -1, 12, 2), { depthMm: depth, angleDeg: angle }), [bowl, v]);
  assert.equal(result.ok, false, 'unsafe input must refuse publication');
  assert.ok(result.checks.some(c => c.severity === 'error' && ['floor-carve-outside-flat', 'tool-envelope-collision'].includes(c.code)), JSON.stringify(result.checks));
  assert.deepEqual(result.files, []);
}
test('finite flute shoulder refuses', t => refused(t, 6.35, 60, bowl => {
  bowl.cutLengthMm = bowl.envelope.shank.bottomMm = 3.175;
  bowl.materials.maple.stepdownMm = 3.175;
}));
for (const fractional of [false, true]) {
  test('shank on rim refuses: ' + (fractional ? 'fractional' : 'grid'), t => refused(t, fractional ? 6.00004 : 6, 90, (bowl, v) => {
    v.cutLengthMm = fractional ? 7.0001 : 7;
    v.envelope = { pilot: false, bearing: false, shank: { bottomMm: v.cutLengthMm, topMm: 30, diameterMm: 30 }, holder: { bottomMm: 30, topMm: 50, diameterMm: 40 } };
  }));
  test('wide cone boundary refuses: ' + (fractional ? 'fractional' : 'grid'), t => refused(t, fractional ? 6.00004 : 6, 179.5));
}
test('long flute shoulder control publishes against emitted-pass oracle', async t => {
  const bowl = h.bowlTool(); bowl.materials.maple.stepdownMm = 3.175;
  const result = await run(t, labelled(big, box(33.9, -1, 12, 2), { depthMm: 6.35, angleDeg: 60 }), [bowl, vTool(60)]);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const short = structuredClone(bowl); short.cutLengthMm = 3.175;
  assert.throws(() => require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, labelled(big, box(33.9, -1, 12, 2), { depthMm: 6.35, angleDeg: 60 }), [short, vTool(60)]), /uncleared/, 'oracle detects the ridge independently');
});
test('contact inside the curved fillet: cone cap at half the corner radius', async t => {
  const capHeight = h.R / 2, angle = 2 * Math.atan(6.35 / capHeight) * 180 / Math.PI;
  const rb = 3.175 + Math.sqrt(2 * h.R * capHeight - capHeight ** 2);
  const bound = 43.6498 + rb - 6.35;
  const { contactMargin } = require('../src/floorClearance');
  assert.ok(Math.abs(contactMargin(vTool(angle), h.bowlTool(), 0, 6, [3, 6]).heightMm - capHeight) < 1e-9);
  for (const delta of [-0.15, 0.15]) {
    const result = await run(t, labelled(big, box(bound + delta - 12, -0.1, 12, 0.2), { angleDeg: angle }), [h.bowlTool(), vTool(angle)]);
    assert.equal(result.ok, delta < 0, JSON.stringify(result.checks));
    if (delta > 0) assert.deepEqual(result.files, []);
  }
});
test('fractional parent gives V and flat floor tool the emitted grid datum, even in reverse document order', async t => {
  const { materials } = require('./support/floor-label');
  for (const depth of [6, 6.00004]) {
    const doc = labelled(big, box(-10, -6, 20, 12), { depthMm: depth, depthLimitMm: 1.2 });
    doc.layers[1].floorTool = { kind: 'flat', diameterMm: 3.175 };
    doc.layers.reverse();
    const flat = { id: 'ava-flat', kind: 'flat', diameterMm: 3.175, cutLengthMm: 25, materials, model: { id: 'ava-flat', version: '1', source: 'Synthetic Ava' } };
    const result = await run(t, doc, [h.bowlTool(), vTool(), flat]);
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    for (const tp of result.toolpaths.slice(1)) {
      const zs = tp.moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2]));
      assert.equal(Math.min(...zs), -7.2);
    }
  }
});
