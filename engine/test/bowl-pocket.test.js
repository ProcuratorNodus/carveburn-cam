// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { cutterGeometry } = require('../src/cutters');
const h = require('./support/bowl-data');
const { D, R, bowlTool, designFor, runBowl } = h;
const r = D / 2, a = r - R, F = D - 2 * R;

const shapes = {
  rectangle: [h.rounded(100, 60, 10)],
  circle: [h.circle(30)],
  oval: [h.ellipse(40, 22)],
  island: [h.circle(40), h.island(-8, -8, 8, 8)]
};
const used = [];
for (const [name, geometry] of Object.entries(shapes)) {
  test(`bowl pocket on a ${name}: wall, fillet and flat floor match the geometry`, async t => {
    const doc = designFor(geometry);
    const { result } = await runBowl(t, doc);
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.equal(result.files.length, 1);
    const tool = bowlTool();
    const grid = h.cutGrid(result, tool, h.boundsOf(geometry), 0.5);
    const cmp = h.compare(grid, geometry, { depth: 12.7 });
    assert.ok(cmp.floorCells > 100 && cmp.wallCells > 20, JSON.stringify(cmp));
    assert.ok(cmp.overcut <= 0, 'wall overcut ' + JSON.stringify(cmp.worst));
    assert.ok(cmp.undercut <= 0, 'material left ' + JSON.stringify(cmp.worst));
    used.push(name);
  });
}

test('the fillet follows the bit radius R, not a flat or rounded-only floor', async t => {
  const doc = designFor([h.rounded(100, 60, 10)]);
  const { result } = await runBowl(t, doc);
  const geom = cutterGeometry(bowlTool());
  const ss = [0.3, R / 2, R, R + 1, 8];
  // Points along the middle of the long wall (y = 30 is the wall).
  const z = h.probe(result, geom, ss.map(s => [0, 30 - s]));
  ss.forEach((s, i) => {
    assert.ok(Math.abs(z[i] - h.idealZ(s, 12.7, R)) <= 0.01, `s=${s} got ${z[i]} want ${h.idealZ(s, 12.7, R)}`);
  });
  assert.ok(Math.abs(z[1] - h.idealZ(R / 2, 12.7, 1.2 * R)) > 0.05, 'a different radius would also pass');
  assert.ok(Math.abs(z[3] - -12.7) <= 1e-6 && Math.abs(z[4] - -12.7) <= 1e-6, 'floor is flat at depth');
});

test('tool centres stay D/2 inside every wall and island', async t => {
  for (const geometry of Object.values(shapes)) {
    const { result } = await runBowl(t, designFor(geometry));
    let cuts = 0;
    for (const { moves } of result.toolpaths) for (const { kind, points } of moves) {
      if (kind !== 'cut') continue;
      for (const [x, y] of points) { cuts++; assert.ok(h.wallDistance(geometry, x, y) >= r - 0.02, `centre ${x},${y}`); }
    }
    assert.ok(cuts > 100, 'a program was cut');
  }
});

test('multi-depth passes follow the recipe stepdown and end at the full depth', async t => {
  const { result } = await runBowl(t, designFor(shapes.circle));
  const zs = [...new Set(result.toolpaths[0].moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2])))]
    .filter(z => z < 0).sort((x, y) => y - x);
  assert.deepEqual(zs, [-3, -6, -9, -12, -12.7]);
});

test('floor pitch never exceeds the flat width D - 2R and the last pass is the wall contour', async t => {
  const geometry = shapes.rectangle;
  const { result } = await runBowl(t, designFor(geometry));
  const deep = result.toolpaths[0].moves.filter(m => m.kind === 'cut').map(m => m.points.filter(p => p[2] === -12.7)).filter(p => p.length > 2);
  const offsets = [...new Set(deep.flat().map(([x, y]) => Math.round((h.wallDistance(geometry, x, y) - r) * 100) / 100))].sort((x, y) => x - y);
  assert.ok(offsets.length >= 4, String(offsets));
  for (let i = 1; i < offsets.length; i++) assert.ok(offsets[i] - offsets[i - 1] <= F + 0.011, `gap ${offsets[i - 1]} to ${offsets[i]}`);
  const last = deep.at(-1);
  for (const [x, y] of last) assert.ok(Math.abs(h.wallDistance(geometry, x, y) - r) <= 0.02, 'final pass is the contour');
});

for (const [label, change, expect] of [
  ['a region the bit cannot enter', d => { d.layers[0].geometry = [{ closed: true, points: [[-50, -5], [50, -5], [50, 5], [-50, 5]] }]; }, 'feature-narrower-than-tool'],
  ['an inside corner tighter than the bit radius', d => { d.layers[0].geometry = [{ closed: true, points: [[-30, -20], [30, -20], [30, 20], [-30, 20]] }]; }, 'feature-narrower-than-tool'],
  ['a neck narrower than the bit between two lobes', d => {
    d.layers[0].geometry = [{ closed: true, points: [[-45, -15], [-10, -15], [-10, -4], [10, -4], [10, -15], [45, -15], [45, 15], [10, 15], [10, 4], [-10, 4], [-10, 15], [-45, 15]] }]; }, 'feature-narrower-than-tool'],
  ['a depth below the corner radius', d => { d.layers[0].depthMm = 2; }, 'bowl-depth-below-radius']
]) {
  test(`refuses ${label} with ${expect} and publishes no program`, async t => {
    const doc = designFor(shapes.circle); change(doc);
    const { result, dir } = await runBowl(t, doc);
    assert.equal(result.ok, false);
    assert.ok(result.checks.some(c => c.code === expect && c.severity === 'error'), JSON.stringify(result.checks));
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
    assert.ok(!fs.existsSync(dir) || !fs.readdirSync(dir).some(f => f.endsWith('.nc')));
  });
}

for (const [label, change, expect] of [
  ['a depth beyond the usable reach', t => { t.cutLengthMm = 12; t.usableReachMm = 14; t.envelope.shank = { diameterMm: 6.35, bottomMm: 12, topMm: 24 };
    t.envelope.holder = { diameterMm: 30, bottomMm: 24, topMm: 40 }; }, 'tool-reach-insufficient'],
  ['a shank wider than the bit entering the bowl', t => {
    t.cutLengthMm = 8; t.usableReachMm = 14; t.shankDiameterMm = 18; t.spindle.colletDiameterMm = 18;
    t.envelope.shank = { diameterMm: 18, bottomMm: 8, topMm: 20 }; t.envelope.holder = { diameterMm: 30, bottomMm: 20, topMm: 40 };
    t.materials.maple.stepdownMm = 3; }, 'tool-envelope-collision'],
  ['a cleared-space entry with no cleared space', t => { t.plungeCapable = false; t.materials.maple.entry = 'cleared-space'; }, 'operation-not-supported']
]) {
  test(`refuses ${label} with ${expect}`, async t => {
    const doc = designFor(shapes.circle, { depthMm: expect === 'tool-reach-insufficient' ? 15 : 12.7 });
    const { result } = await runBowl(t, doc, [bowlTool(change)]);
    assert.equal(result.ok, false);
    assert.ok(result.checks.some(c => c.code === expect && c.layer === 'bowl' && (expect !== 'operation-not-supported' || /cleared-space/.test(c.message))),
      JSON.stringify(result.checks));
    assert.deepEqual(result.files, []);
  });
}

test('a shank no wider than the bit may enter the bowl below its cutting length', async t => {
  const { result } = await runBowl(t, designFor(shapes.circle), [bowlTool(tool => {
    tool.cutLengthMm = 8; tool.usableReachMm = 14; tool.envelope.shank = { diameterMm: 6.35, bottomMm: 8, topMm: 20 };
    tool.envelope.holder = { diameterMm: 30, bottomMm: 20, topMm: 40 }; })]);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

test('two bowls whose walls overlap are a layer-conflict', async t => {
  const doc = designFor(shapes.circle);
  doc.layers.push({ ...structuredClone(doc.layers[0]), id: 'bowl-2', geometry: [h.circle(20)] });
  const { result } = await runBowl(t, doc);
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'layer-conflict'), JSON.stringify(result.checks));
});

test('two disjoint bowls with one bit publish one program', async t => {
  const moved = dx => ({ closed: true, points: h.circle(18).points.map(([x, y]) => [+(x + dx).toFixed(4), y]) });
  const doc = designFor([moved(-38)]);
  doc.layers.push({ ...structuredClone(doc.layers[0]), id: 'bowl-2', geometry: [moved(38)] });
  const { result } = await runBowl(t, doc);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.files.length, 1);
  assert.deepEqual(result.layers.map(l => l.uses.length), [1, 1]);
});

test('coverage proof: tracks at pitch F leave the middle, closing them covers the floor, a missing ring does not', () => {
  const { coverageRemainder, bowlRings, coverFloor } = require('../src/bowl');
  const region = [h.circle(30).points];
  const opts = { radiusMm: r, flatRadiusMm: a, toleranceMm: 0.02 };
  const nested = bowlRings(region, { radiusMm: r, pitchMm: F });
  assert.ok(coverageRemainder(region, nested, opts).length > 0, 'nested tracks alone leave the centre');
  assert.equal(coverageRemainder(region, coverFloor(region, nested, opts), opts).length, 0);
  assert.ok(coverageRemainder(region, nested.slice(0, 1), opts).length > 0, 'the outer ring alone leaves the middle');
  assert.ok(coverageRemainder(region, bowlRings(region, { radiusMm: r, pitchMm: 2 * F }), opts).length > 0, 'pitch 2F leaves a gap');
  assert.throws(() => coverFloor(region, nested, { ...opts, flatRadiusMm: 0.001, maxPasses: 3 }), { code: 'floor-coverage-insufficient' });
});

test('0.2 result is wire version 0.2 in the shop shape, with a flat floor inside the walls', async t => {
  const { result, dir } = await runBowl(t, designFor(shapes.circle));
  assert.equal(result.version, '0.2');
  assert.deepEqual(h.resultV02Problems(result), []);
  const published = JSON.parse(fs.readFileSync(path.join(dir, 'result.json')));
  assert.deepEqual(h.resultV02Problems(published), []);
  assert.deepEqual(published, result);
  const [file] = result.files;
  assert.equal(file.stage, 'clear');
  assert.deepEqual(file.dependsOn, []);
  assert.deepEqual(file.tool, { id: 'ava-bowl-12.7', kind: 'bowl', diameterMm: D, model: { id: 'ava-bowl', version: '1' }, cornerRadiusMm: R });
  const [floor] = result.layers[0].flatFloor;
  const radii = floor.points.map(([x, y]) => Math.hypot(x, y));
  assert.ok(Math.max(...radii) <= 30 - R + 0.001 && Math.min(...radii) >= 30 - R - 0.05, `${Math.min(...radii)}..${Math.max(...radii)}`);
  assert.deepEqual(result.production, { fills: [] });
});

// Characterisation of the old route: a plain flat pocket plan of the same region.
async function flatPlan(t, stepover) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-flatplan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'accept-0.1.json')));
  doc.blank = { shape: 'rect', widthMm: 119, heightMm: 119, thicknessMm: 25.4, material: 'maple', origin: 'center' };
  doc.layers = [{ id: 'bowl', operation: 'pocket', tool: { kind: 'flat', diameterMm: D }, depthMm: 12.7, geometry: shapes.rectangle }];
  const tools = [{ id: 'flat-12.7', kind: 'flat', diameterMm: D, cutLengthMm: 25, materials: { maple: { feed: 900, plunge: 250, stepdownMm: 3, stepover } } }];
  const designPath = path.join(root, 'd.json'), toolsPath = path.join(root, 't.json');
  fs.writeFileSync(designPath, JSON.stringify(doc)); fs.writeFileSync(toolsPath, JSON.stringify(tools));
  const result = await runDesign({ designPath, toolsPath, profilePath: path.join(h.fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  return result;
}
test('a flat pocket plan of the region overcuts the fillet by about R at the wall (flat cutter)', async t => {
  const result = await flatPlan(t, 0.45);
  const grid = h.cutGrid(result, null, h.boundsOf(shapes.rectangle), 0.5, h.flatProfile(r));
  const cmp = h.compare(grid, shapes.rectangle, { depth: 12.7 });
  assert.ok(cmp.overcut > 2.0 && cmp.overcut < R + 0.01, JSON.stringify(cmp));
});
test('the same flat plan at a full-D pitch leaves ridges when cut with the bowl bit', async t => {
  const result = await flatPlan(t, 0.9);
  const grid = h.cutGrid(result, bowlTool(), h.boundsOf(shapes.rectangle), 0.5);
  const cmp = h.compare(grid, shapes.rectangle, { depth: 12.7 });
  assert.ok(cmp.undercut > 0.2, JSON.stringify(cmp)); // measured 0.33 mm of material left at the centre
});
