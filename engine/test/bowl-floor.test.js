// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./support/bowl-data');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { cutterGeometry } = require('../src/cutters');
const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } };
const vTool = () => ({ id: 'ava-v-90', kind: 'v', diameterMm: 12.7, angleDeg: 90, tipDiameterMm: 0, cutLengthMm: 25, materials, model: { id: 'ava-v-90', version: '1', source: 'Synthetic Ava drawing' } });
const trayBowl = () => h.bowlTool(tool => { Object.assign(tool, { diameterMm: 19.05, cornerRadiusMm: 6.35 }); tool.materials.maple.stepover = 0.3; });
function tray() {
  const doc = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'accept-key-tray-0.2.json')));
  doc.layers = doc.layers.filter(l => ['bowl-1', 'label-1'].includes(l.id));
  delete doc.holding; delete doc.fills; delete doc.finish;
  return doc;
}
test('reduced key tray publishes its bowl and floor label', async t => {
  const { result } = await run(t, tray(), [trayBowl(), vTool()]);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['ava-bowl-12.7', 'ava-v-90']);
});

// A synthetic window large enough for the unscaled 12 inch tray fixture.
async function run(t, doc, tools = [h.bowlTool(), vTool()]) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-bowl-floor-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'profile-test.json')));
  profile.workMm.x = profile.workMm.y = 500;
  profile.jig.originMm = [250, 250];
  profile.jig.xyWindowMm = { minX: -200, maxX: 200, minY: -200, maxY: 200 };
  for (const [name, value] of Object.entries({ design: doc, tools, profile })) fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(value));
  const result = await runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(root, 'profile.json'), outDir: path.join(root, 'out') });
  require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  return { result, dir: path.join(root, 'out', doc.id.slice(0, 8)) };
}
const box = (x, y, w, height) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + height], [x, y + height]] });
function design() {
  const doc = h.designFor(h.rounded(100, 60, 10), { depthMm: 6 });
  doc.layers.push({ id: 'label', operation: 'v-carve', tool: { kind: 'v', angleDeg: 90 }, startDepthMm: 6,
    floorLayerId: 'bowl', geometry: [box(-10, -5, 2, 10)] });
  return doc;
}
function refused(result, code) {
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === code), JSON.stringify(result.checks));
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
}
for (const [name, change, code] of [
  ['just across the flat boundary into the fillet', d => { d.layers[1].geometry = [box(-1, 26.7, 2, 0.2)]; }, 'floor-carve-outside-flat'],
  ['well across the wall', d => { d.layers[1].geometry = [box(-1, 29, 2, 5)]; }, 'floor-carve-outside-flat'],
  ['region fits but full V envelope leaves the flat', d => { d.layers[1].geometry = [box(-1, 23, 2, 1)]; }, 'floor-carve-outside-flat'],
  ['different depth', d => { d.layers[1].startDepthMm = 6.00001; }, 'floor-reference-invalid'],
  ['no remaining floor budget', d => { d.blank.thicknessMm = 9; }, 'depth-beyond-stock'],
  ['unrelated deep engraving through the label', d => { d.layers.push({ id: 'groove', operation: 'engrave', tool: { kind: 'v', angleDeg: 90 }, depthMm: 8, geometry: [{ closed: false, points: [[-15, 0], [0, 0]] }] }); }, 'layer-conflict'],
  ['overlapping floor labels', d => { d.layers.push({ ...structuredClone(d.layers[1]), id: 'other' }); }, 'layer-conflict'],
  ['child before parent by explicit dependency', d => { d.layers[0].after = ['label']; }, 'sequence-invalid'],
  ['label enclosing a bowl island', d => { d.layers[0].geometry.push(h.island(-3, -3, 3, 3)); d.layers[1].geometry = [box(-5, -5, 10, 10)]; }, 'floor-carve-outside-flat']
]) test('bowl floor refuses ' + name, async t => {
  const doc = design(); change(doc);
  refused((await run(t, doc)).result, code);
});

const flatTool = () => ({ id: 'ava-flat-3.175', kind: 'flat', diameterMm: 3.175, cutLengthMm: 25, materials, model: { id: 'ava-flat-3.175', version: '1', source: 'Synthetic Ava drawing' } });
for (const stockCap of [false, true]) test('bowl, distinct flat floor tool, V order and ' + (stockCap ? 'stock cap' : 'look cap'), async t => {
  const doc = design();
  Object.assign(doc.layers[1], { floorTool: { kind: 'flat', diameterMm: 3.175 }, geometry: [box(-10, -10, 20, 20)] });
  if (stockCap) doc.blank.thicknessMm = 10;
  else doc.layers[1].depthLimitMm = 2;
  const { result } = await run(t, doc, [h.bowlTool(), vTool(), flatTool()]);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['ava-bowl-12.7', 'ava-flat-3.175', 'ava-v-90']);
  const limit = stockCap ? 1 : 2;
  const summary = result.layers.find(l => l.id === 'label');
  assert.equal(summary.limitMm, limit);
  assert.equal(summary.limitedBy, stockCap ? 'stock' : 'look');
  for (const tp of result.toolpaths.slice(1)) {
    const zs = tp.moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2]));
    assert.ok(zs.length && zs.every(z => z <= -6 && z >= -6 - limit));
    assert.ok(zs.includes(-6 - limit));
  }
});

test('bowl floor tool reach includes the bowl depth', async t => {
  const doc = design(); Object.assign(doc.layers[1], { depthLimitMm: 2, floorTool: { kind: 'flat', diameterMm: 3.175 }, geometry: [box(-10, -10, 20, 20)] });
  const flat = flatTool(); flat.cutLengthMm = 7;
  refused((await run(t, doc, [h.bowlTool(), vTool(), flat])).result, 'depth-beyond-tool-reach');
});

test('bowl parent follows execution order even when later in document order', async t => {
  const doc = design(); doc.layers.reverse();
  const { result } = await run(t, doc);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['ava-bowl-12.7', 'ava-v-90']);
});

// Toolpaths are parsed from final emitted G-code (job.js parseFinal).
// Independently sample the entire emitted V segments against the published
// flat-floor polygon, using the actual pointed V radius at each depth.
function vOracle(result, start) {
  const floor = result.layers.find(l => l.flatFloor).flatFloor;
  let count = 0;
  for (const tp of result.toolpaths.filter(tp => result.files[tp.file - 1].tool.kind === 'v')) {
    let prev;
    for (const move of tp.moves) for (const p of move.points) {
      if (move.kind === 'cut') {
        assert.ok(p[2] <= -start, JSON.stringify(p));
        const a = prev ?? p;
        const n = Math.max(1, Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]) / 0.1));
        for (let i = 0; i <= n; i++) {
          const q = a.map((v, k) => v + (p[k] - v) * i / n);
          if (q[2] > -start) continue; // plunge above the starting floor
          const radius = (-q[2] - start) * Math.tan(Math.PI / 4);
          assert.ok(h.wallDistance(floor, q[0], q[1]) >= radius + 0.02, JSON.stringify(q));
          count++;
        }
      }
      prev = p;
    }
  }
  assert.ok(count > 50);
}

test('emitted V stays below and inside bowl flat; bowl floor and fillet programs unchanged', async t => {
  for (const doc of [design(), tray()]) {
    const tools = [doc.layers[0].id === 'bowl' ? h.bowlTool() : trayBowl(), vTool()];
    const labelled = await run(t, doc, tools);
    assert.equal(labelled.result.ok, true, JSON.stringify(labelled.result.checks));
    vOracle(labelled.result, doc.layers[1].startDepthMm);
    const bareDoc = structuredClone(doc); bareDoc.layers.pop();
    const bare = await run(t, bareDoc, tools);
    assert.equal(bare.result.ok, true, JSON.stringify(bare.result.checks));
    assert.equal(fs.readFileSync(path.join(labelled.dir, labelled.result.files[0].name), 'utf8'),
      fs.readFileSync(path.join(bare.dir, bare.result.files[0].name), 'utf8'));
    assert.deepEqual(labelled.result.layers[0].flatFloor, bare.result.layers[0].flatFloor);
    // Probe the fillet and unchanged flat floor away from the lettering.
    const bowl = { toolpaths: [labelled.result.toolpaths[0]] };
    const points = doc.layers[0].id === 'bowl' ? [[0, 29], [0, 28], [0, 26], [0, 20]] : [[-70, 101], [-70, 99], [-70, 95], [-70, 90]];
    const bowlZ = h.probe(bowl, cutterGeometry(tools[0]), points);
    assert.ok(bowlZ.every(z => z < 0), JSON.stringify(bowlZ));
    const vZ = h.probe({ toolpaths: labelled.result.toolpaths.slice(1) }, { maxRadiusMm: 6.35, cuttingHeightAtRadius: r => r }, points);
    assert.deepEqual(bowlZ.map((z, i) => Math.min(z, vZ[i])), bowlZ);
  }
});
