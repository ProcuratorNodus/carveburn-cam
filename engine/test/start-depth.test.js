// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');

const box = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
async function run(t, change = () => {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-start-depth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixtures = path.join(__dirname, 'fixtures');
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.blank = { shape: 'rect', widthMm: 152.4, heightMm: 152.4, thicknessMm: 19.05, material: 'maple', origin: 'center' };
  // Synthetic label strokes for Ava; no font or machine data.
  doc.layers = [
    { id: 'bowl', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 6, geometry: [box(-30, -30, 60, 60)] },
    { id: 'name', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, startDepthMm: 6, floorLayerId: 'bowl',
      geometry: [box(-10, -5, 2, 10), box(-4, -5, 2, 10), box(2, -5, 2, 10)] }
  ];
  const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } };
  const tools = [
    { id: 'flat-6.35', kind: 'flat', diameterMm: 6.35, cutLengthMm: 25, materials },
    { id: 'v-60', kind: 'v', diameterMm: 12.7, angleDeg: 60, tipDiameterMm: 0, cutLengthMm: 25, materials }
  ];
  for (const tool of tools) tool.model = { id: 'ava-' + tool.kind, version: '1', source: 'Synthetic Ava drawing' };
  change(doc, tools);
  const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
  fs.writeFileSync(designPath, JSON.stringify(doc));
  fs.writeFileSync(toolsPath, JSON.stringify(tools));
  const result = await runDesign({ designPath, toolsPath, profilePath: path.join(fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  return { result, dir, doc };
}
function refused(result, code) {
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === code && c.layer === 'name'), JSON.stringify(result.checks));
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
}

test('6 inch maple tray publishes a label starting on its 6 mm pocket floor', async t => {
  const { result, dir } = await run(t);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['flat-6.35', 'v-60']);
  assert.equal(result.layers[0].uses[0].file, 1);
  assert.equal(result.layers[1].uses[0].file, 2);
  assert.ok(fs.existsSync(path.join(dir, '2-v-60.nc')));
  const text = fs.readFileSync(path.join(dir, '2-v-60.nc'), 'utf8');
  const zs = [...text.matchAll(/^G1[^;\n]*Z(-?[\d.]+)/gm)].map(m => Number(m[1]));
  assert.ok(zs.length > 0);
  assert.ok(zs.every(z => z <= -6));
  assert.ok(Math.abs(Math.min(...zs) + 7.732) < 0.01);
});

test('label partly outside pocket is refused', async t => {
  const { result } = await run(t, d => { d.layers[1].geometry = [box(29, -5, 2, 10)]; });
  refused(result, 'floor-carve-outside-flat');
});
test('start depth must match pocket depth', async t => {
  const { result } = await run(t, d => { d.layers[1].startDepthMm = 5; });
  refused(result, 'floor-reference-invalid');
});
test('deep flat clearance floor plus start depth is capped to the stock budget', async t => {
  const { result } = await run(t, d => {
    d.blank.thicknessMm = 10;
    Object.assign(d.layers[1], { depthLimitMm: 2, floorTool: { kind: 'flat', diameterMm: 6.35 }, geometry: [box(-10, -10, 20, 20)] });
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.ok(result.checks.some(c => c.code === 'depth-limited' && c.layer === 'name'));
});
test('label over a pocket island is refused even when all vertices surround it', async t => {
  const { result } = await run(t, d => {
    d.layers[0].geometry.push({ ...box(-1, -1, 2, 2), points: box(-1, -1, 2, 2).points.reverse() });
    d.layers[1].geometry = [box(-5, -5, 10, 10)];
  });
  refused(result, 'floor-carve-outside-flat');
});
test('label in an uncleared rounded pocket corner is refused', async t => {
  const { result } = await run(t, d => { d.layers[1].geometry = [box(-29.9, -29.9, 0.2, 0.2)]; });
  refused(result, 'floor-carve-outside-flat');
});
test('flat floor and V cleanup passes are offset from the pocket floor', async t => {
  const { result, dir } = await run(t, d => {
    Object.assign(d.layers[1], { depthLimitMm: 2, floorTool: { kind: 'flat', diameterMm: 6.35 }, geometry: [box(-10, -10, 20, 20)] });
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  for (const use of result.layers[1].uses) {
    const text = fs.readFileSync(path.join(dir, result.files[use.file - 1].name), 'utf8');
    const zs = [...text.matchAll(/^G1[^;\n]*Z(-?[\d.]+)/gm)].map(m => Number(m[1]));
    // The flat tool shares the earlier pocket file, which also has surface passes.
    assert.ok(zs.some(z => z === -8));
    if (use.role === 'v') assert.ok(zs.every(z => z <= -6 && z >= -8));
  }
});
test('zero start depth is byte identical to omitted start depth', async t => {
  const a = await run(t, d => { d.layers = [d.layers[1]]; delete d.layers[0].startDepthMm; delete d.layers[0].floorLayerId; });
  const b = await run(t, d => { d.layers = [d.layers[1]]; d.layers[0].startDepthMm = 0; delete d.layers[0].floorLayerId; });
  assert.equal(a.result.ok, true, JSON.stringify(a.result.checks));
  assert.deepEqual(a.result.files, b.result.files);
  assert.deepEqual(a.result.toolpaths, b.result.toolpaths);
});

test('start-depth matching requires exact equality', async t => {
  const { result } = await run(t, d => { d.layers[0].depthMm = 6.02; });
  refused(result, 'floor-reference-invalid');
});
test('non-grid start depths never round a written V point above the requested start', async t => {
  const { result, dir } = await run(t, d => { d.layers[0].depthMm = d.layers[1].startDepthMm = 6.00001; });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const text = fs.readFileSync(path.join(dir, '2-v-60.nc'), 'utf8');
  const zs = [...text.matchAll(/^G1[^;\n]*Z(-?[\d.]+)/gm)].map(m => Number(m[1]));
  assert.ok(zs.length && zs.every(z => z <= -6.00001));
});
test('floor tool reach includes start depth', async t => {
  const { result } = await run(t, (d, tools) => {
    Object.assign(d.layers[1], { depthLimitMm: 2, floorTool: { kind: 'flat', diameterMm: 6.35 }, geometry: [box(-10, -10, 20, 20)] });
    tools[0].cutLengthMm = 7;
  });
  refused(result, 'depth-beyond-tool-reach');
});
test('whole label edges must stay in a concave pocket even when vertices are inside', async t => {
  const { result } = await run(t, d => {
    d.layers[0].geometry = [{ closed: true, points: [[-30, -30], [30, -30], [30, 30], [10, 30], [10, 0], [-10, 0], [-10, 30], [-30, 30]] }];
    d.layers[1].geometry = [box(-20, 10, 40, 2)];
  });
  refused(result, 'floor-carve-outside-flat');
});
test('a distinct floor tool is scheduled after the supporting pocket tool and before V', async t => {
  const { result } = await run(t, (d, tools) => {
    tools.push({ ...tools[0], id: 'flat-3.175', diameterMm: 3.175 });
    Object.assign(d.layers[1], { depthLimitMm: 2, floorTool: { kind: 'flat', diameterMm: 3.175 }, geometry: [box(-10, -10, 20, 20)] });
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['flat-6.35', 'flat-3.175', 'v-60']);
});
test('negative and nonnumeric start depths are refused as invalid fields', async t => {
  for (const value of [-1, '6', null]) {
    const { result } = await run(t, d => { d.layers[1].startDepthMm = value; });
    refused(result, 'field-invalid');
  }
});

test('explicit pocket cannot borrow a different pocket floor for the cutter envelope', async t => {
  const { result } = await run(t, (d, tools) => {
    d.layers[0].geometry = [box(-5, -5, 10, 10)];
    const smallPocket = { ...d.layers[0], id: 'fine-pocket', tool: { kind: 'flat', diameterMm: 0.5 } };
    d.layers.splice(1, 0, smallPocket);
    d.layers[2].floorLayerId = 'fine-pocket';
    d.layers[2].geometry = [box(-4.9, -4.9, 0.2, 0.2)];
    tools.push({ ...tools[0], id: 'flat-0.5', diameterMm: 0.5 });
  });
  refused(result, 'floor-carve-outside-flat');
});


test('nonzero actual tip is unsupported on a floor', async t => {
  const { result } = await run(t, (d, tools) => { tools[1].tipDiameterMm = 0.1; });
  refused(result, 'operation-not-supported');
});
test('a different covering pocket cannot replace the named floor', async t => {
  const { result } = await run(t, d => {
    d.layers.splice(1, 0, { ...d.layers[0], id: 'other' });
    d.layers[0].geometry = [box(-30, -30, 10, 10)];
  });
  refused(result, 'floor-carve-outside-flat');
});
test('region fits but the actual cutter swept envelope leaves the floor', async t => {
  const { result } = await run(t, d => { d.layers[1].geometry = [box(24, -5, 2, 10)]; });
  refused(result, 'floor-carve-outside-flat');
});
test('floor reference is required iff positive start depth', async t => {
  for (const change of [d => { delete d.layers[1].floorLayerId; }, d => { d.layers[1].startDepthMm = 0; }]) {
    const { result } = await run(t, change);
    refused(result, 'floor-reference-invalid');
  }
});

test('explicit after changes actual program order within a stage', async t => {
  const { result } = await run(t, (d, tools) => {
    tools.push({ ...tools[0], id: 'flat-3.175', diameterMm: 3.175 });
    d.layers.splice(1, 0, { ...d.layers[0], id: 'prep', tool: { kind: 'flat', diameterMm: 3.175 }, geometry: [box(35, -10, 20, 20)] });
    d.layers[0].after = ['prep'];
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['flat-3.175', 'flat-6.35', 'v-60']);
});
test('stage-conflicting after prevents every program from publication', async t => {
  const { result } = await run(t, d => { d.layers[0].after = ['name']; });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'sequence-invalid'));
  assert.deepEqual(result.files, []);
});

// REVIEW-ENGINE-02 R-01: removal by any other layer invalidates the proved floor.
const groove = { closed: false, points: [[-20, 0], [20, 0]] };
test('an unrelated deeper pocket under a floor label refuses layer-conflict', async t => {
  const { result } = await run(t, d => {
    d.layers.splice(1, 0, { id: 'deep', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 8, geometry: [box(-12, -8, 8, 16)] });
  });
  refused(result, 'layer-conflict');
});
test('a slightly deeper unrelated pocket under a floor label refuses layer-conflict', async t => {
  const { result } = await run(t, d => {
    d.layers.splice(1, 0, { id: 'deep', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 6.5, geometry: [box(-12, -8, 8, 16)] });
  });
  refused(result, 'layer-conflict');
});
test('a groove crossing a floor label refuses layer-conflict', async t => {
  const { result } = await run(t, d => {
    d.layers.push({ id: 'groove', operation: 'profile', side: 'on', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 7, geometry: [groove] });
  });
  refused(result, 'layer-conflict');
});
test('an engraving crossing a floor label refuses layer-conflict', async t => {
  const { result } = await run(t, d => {
    d.layers.push({ id: 'scribe', operation: 'engrave', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 7, geometry: [groove] });
  });
  refused(result, 'layer-conflict');
});
test('a second floor label overlapping the first refuses layer-conflict', async t => {
  const { result } = await run(t, d => {
    d.layers.push({ ...structuredClone(d.layers[1]), id: 'name2', geometry: [box(-9, -5, 2, 10)] });
  });
  refused(result, 'layer-conflict');
});
test('unrelated layers that do not touch the floor label still publish', async t => {
  const { result } = await run(t, d => {
    d.layers.push({ id: 'far', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 9, geometry: [box(-28, 20, 8, 8)] });
    d.layers.push({ id: 'shallow', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 3, geometry: [box(-12, -8, 8, 16)] });
    d.layers.push({ ...structuredClone(d.layers[1]), id: 'name2', geometry: [box(8, -5, 2, 10)] });
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

// N1, N3, N4, N5.
test('a floor label over its stock budget is capped with depth-limited, not refused', async t => {
  const { result } = await run(t, d => {
    d.blank.thicknessMm = 10;
    d.layers[1].floorTool = { kind: 'flat', diameterMm: 6.35 };
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.ok(result.checks.some(c => c.code === 'depth-limited' && c.layer === 'name'));
  const layer = result.layers.find(l => l.id === 'name');
  assert.equal(layer.limitedBy, 'stock');
  assert.ok(Math.abs(layer.limitMm - 1) < 1e-9, String(layer.limitMm));
});
test('a floor label reports the stock budget T - minimum floor - start', async t => {
  const { result } = await run(t);
  const layer = result.layers.find(l => l.id === 'name');
  assert.equal(layer.limitedBy, 'stock');
  assert.ok(Math.abs(layer.limitMm - 10.05) < 1e-9, String(layer.limitMm));
});
test('a floor label with no stock budget left is refused depth-beyond-stock', async t => {
  const { result } = await run(t, d => { d.blank.thicknessMm = 9; });
  refused(result, 'depth-beyond-stock');
});
test('an omitted V tip diameter is zero on a floor', async t => {
  const { result } = await run(t, (d, tools) => { delete tools[1].tipDiameterMm; });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});
test('a floor parent later in document order but earlier by stage is accepted', async t => {
  const { result } = await run(t, d => { d.layers.reverse(); });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['flat-6.35', 'v-60']);
});
test('an explicit empty fills list is the default, not a refusal', async t => {
  const { result } = await run(t, d => { d.fills = []; });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});
