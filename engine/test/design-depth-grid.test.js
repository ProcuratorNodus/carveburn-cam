// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { readDesign } = require('../src/design');
const { runDesign } = require('../src/job');
const fixtures = path.join(__dirname, 'fixtures');
const box = size => ({ closed: true, points: [[-size, -size], [size, -size], [size, size], [-size, size]] });
function document(stock, floor, depth, operation = 'pocket', v = false) {
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.blank.thicknessMm = stock;
  doc.limits = { minFloorMm: floor };
  const layer = { id: 'p', operation, tool: { kind: operation === 'drill' ? 'drill' : 'flat', diameterMm: 6.35 }, depthMm: depth,
    geometry: operation === 'drill' ? [[0, 0]] : [box(10)] };
  if (operation === 'profile') layer.side = 'inside';
  if (operation === 'bowl-pocket') layer.tool = { kind: 'bowl', diameterMm: 6.35, cornerRadiusMm: 1 };
  doc.layers = [layer];
  if (v) doc.layers.push({ id: 'v', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 },
    geometry: [box(2)], floorTool: { kind: 'flat', diameterMm: 3.175 }, depthLimitMm: 1, startDepthMm: depth, floorLayerId: 'p' });
  return doc;
}
function read(doc) { return readDesign(JSON.stringify(doc)); }
for (const operation of ['pocket', 'engrave', 'profile', 'drill', 'bowl-pocket']) {
  test(`grid refuses raw seven-eighth stock over-budget ${operation}`, () => {
    const result = read(document(7 / 8 * 25.4, 6.35001, 15.8749, operation));
    assert.equal(result.doc, null);
    assert.ok(result.checks.some(c => c.code === 'depth-beyond-stock'));
  });
  test(`grid admits exact seven-eighth ${operation} fit`, () => {
    assert.deepEqual(read(document(7 / 8 * 25.4, 6.35001, 15.8748, operation)).checks, []);
  });
}
test('grid refuses V start with no writable room on raw seven-eighth stock', () => {
  const result = read(document(7 / 8 * 25.4, 6.35001, 15.8748, 'pocket', true));
  assert.equal(result.doc, null);
  assert.ok(result.checks.some(c => c.code === 'depth-beyond-stock' && c.layer === 'v' && /at least 0\.0001 mm/.test(c.message)));
});
test('V admission accepts the minimum room and refuses one grid unit below', () => {
  assert.deepEqual(read(document(10, 3, 6.9999, 'pocket', true)).checks, []);
  const result = read(document(10, 3, 7, 'pocket', true));
  assert.ok(result.checks.some(c => c.layer === 'v' && /at least 0\.0001 mm/.test(c.message)));
});
test('sub-grid stock and floor cannot create a blind allowance', () => {
  assert.equal(read(document(3.00009, 3.00001, 0.00001)).doc, null);
});
async function run(t, doc) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-depth-grid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 3, stepover: 0.4 } };
  const synthetic = [
    { id: 'ava-flat', kind: 'flat', diameterMm: 6.35, cutLengthMm: 25, materials },
    { id: 'ava-floor', kind: 'flat', diameterMm: 3.175, cutLengthMm: 25, materials },
    { id: 'ava-v', kind: 'v', angleDeg: 60, diameterMm: 12.7, tipDiameterMm: 0, cutLengthMm: 25, materials }
  ];
  for (const tool of synthetic) tool.model = { id: tool.id, version: '1', source: 'Synthetic Ava drawing' };
  fs.writeFileSync(path.join(root, 'design.json'), JSON.stringify(doc));
  fs.writeFileSync(path.join(root, 'tools.json'), JSON.stringify(synthetic));
  return runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
}
for (const [label, stock, floor, start] of [
  ['three-quarter', 3 / 4 * 25.4, 3.175, 15.8748],
  ['quarter', 1 / 4 * 25.4, 3.175, 3.1749],
  ['seven-eighth', 7 / 8 * 25.4, 6.35001, 15.8747]
]) test(`generated V exact fit on raw ${label} stock`, async t => {
  const result = await run(t, document(stock, floor, start, 'pocket', true));
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const summary = result.layers.find(l => l.id === 'v');
  assert.equal(summary.limitMm, 0.0001);
});

for (const version of ['0.1', '0.2']) {
  for (const operation of ['pocket', 'engrave', 'profile', 'drill']) {
    test(`${version} ${operation}: requested floor cannot lower the physical minimum`, () => {
      for (const requested of [0.1, 0.9999, 1]) {
        const doc = document(2, requested, 1.00001, operation);
        doc.version = version;
        const result = read(doc);
        assert.equal(result.doc, null);
        assert.ok(result.checks.some(c => c.code === 'depth-beyond-stock'), JSON.stringify(result.checks));
        doc.layers[0].depthMm = 1;
        assert.deepEqual(read(doc).checks, []);
      }
    });
  }
  test(`${version} surface V: physical minimum refuses zero room and publishes one unit`, async t => {
    const doc = document(1, 0.9999, 1);
    doc.version = version;
    doc.layers = [{ id: 'v', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 },
      geometry: [box(2)], floorTool: { kind: 'flat', diameterMm: 3.175 }, depthLimitMm: 0.0001 }];
    const refused = await run(t, doc);
    assert.equal(refused.ok, false);
    assert.ok(refused.checks.some(c => c.code === 'depth-beyond-stock'), JSON.stringify(refused.checks));
    assert.deepEqual(refused.files, []);
    assert.deepEqual(refused.toolpaths, []);
    doc.blank.thicknessMm = 1.0001;
    doc.limits.minFloorMm = 1;
    const accepted = await run(t, doc);
    assert.equal(accepted.ok, true, JSON.stringify(accepted.checks));
    assert.equal(accepted.layers.find(l => l.id === 'v').limitMm, 0.0001);
    assert.ok(accepted.files.length > 0);
  });
}
