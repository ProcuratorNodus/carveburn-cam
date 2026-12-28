// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const h = require('./support/bowl-data');
const { cutter } = require('./support/cutter-data');
const { runDesign } = require('../src/job');
const { validateCutter } = require('../src/cutters');
const { matchTool, checkProgram } = require('../src/profile');
async function run(t, doc, tools = [h.bowlTool()], change = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-review03-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'profile-test.json')));
  change(profile);
  const put = (name, value) => { const p = path.join(root, name + '.json'); fs.writeFileSync(p, JSON.stringify(value)); return p; };
  const result = await runDesign({ designPath: put('design', doc), toolsPath: put('tools', tools), profilePath: put('profile', profile), outDir: path.join(root, 'out') });
  require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'result.json')));
  const nc = fs.readdirSync(dir).filter(f => f.endsWith('.nc')).map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
  return { result, saved, nc };
}
function refused(r, code) {
  assert.equal(r.result.ok, false);
  assert.ok(r.result.checks.some(c => c.code === code), JSON.stringify(r.result.checks));
  assert.deepEqual(r.nc, []);
}
// Independent parser of the emitted linear NC, including plunge segments.
function segments(nc) {
  let p = [0, 0, 0], mode;
  const out = [];
  for (const line of nc.split('\n')) {
    const words = [...line.split(';')[0].replace(/\([^)]*\)/g, '').matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)];
    for (const [, k, v] of words) if (k === 'G' && [0, 1].includes(+v)) mode = +v;
    const q = [...p]; let moved = false;
    for (const [, k, v] of words) if ('XYZ'.includes(k)) { q['XYZ'.indexOf(k)] = +v; moved = true; }
    if (moved) { out.push({ p, q, mode }); p = q; }
  }
  return out;
}
function distance(p, q) {
  const dx = q[0] - p[0], dy = q[1] - p[1];
  const u = Math.max(0, Math.min(1, -(p[0] * dx + p[1] * dy) / (dx * dx + dy * dy) || 0));
  return Math.hypot(p[0] + u * dx, p[1] + u * dy);
}
test('B1 central-stock is reached by a real flat disc at final depth or refused', async t => {
  const tool = h.bowlTool(x => { x.cornerRadiusMm = 0.01; x.materials.maple.stepover = 0.99; });
  const d = h.designFor(h.circle(25.278, 360), { tool: { kind: 'bowl', diameterMm: 12.7, cornerRadiusMm: 0.01 } });
  const r = await run(t, d, [tool]);
  if (!r.result.ok) return refused(r, 'floor-coverage-insufficient');
  const cuts = r.nc.flatMap(segments).filter(s => s.mode === 1 && s.p[2] === -12.7 && s.q[2] === -12.7);
  assert.ok(Math.min(...cuts.map(s => distance(s.p, s.q))) <= 6.34);
});
const flat = { id: 'ava-flat', kind: 'flat', diameterMm: 6.35, cutLengthMm: 25,
  model: { id: 'ava-flat', version: '1', source: 'Synthetic Ava model' },
  materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } } };
test('B2 engraving crossing bowl conflicts; y36 thin web refuses; y36.7 publishes', async t => {
  for (const [y, ok] of [[0, false], [32, false], [36, false], [36.7, true]]) {
    const d = h.designFor(h.circle(30));
    d.layers.push({ id: 'engrave', operation: 'engrave', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 14,
      geometry: [{ closed: false, points: [[-35, y], [35, y]] }] });
    const r = await run(t, d, [h.bowlTool(), flat]);
    if (ok) assert.equal(r.result.ok, true, JSON.stringify(r.result.checks)); else refused(r, y === 36 ? 'edge-web-too-thin' : 'layer-conflict');
  }
});
test('B3 work-area footprint includes the bowl cutting radius', async t => {
  const shape = h.circle(30); shape.points = shape.points.map(([x, y]) => [+(x + 34).toFixed(4), y]);
  const d = h.designFor(shape); d.blank.widthMm = 140;
  // The bowl wall is at x 64: the bit's centre stays inside 63 mm of travel, its cutting edge does not.
  const fits = await run(t, d, undefined, p => { p.workMm.x = 64; });
  assert.equal(fits.result.ok, true, JSON.stringify(fits.result.checks));
  assert.ok(Math.max(...fits.result.toolpaths.flatMap(f => f.moves.flatMap(m => m.points.map(q => q[0])))) < 63);
  refused(await run(t, d, undefined, p => { p.workMm.x = 63; }), 'outside-work-area');
});
test('B4 recipe 9mm clearance and 12000rpm are honored or incompatibility named', async t => {
  const tool = h.bowlTool(x => { x.materials.maple.clearanceMm = 9; });
  const d = h.designFor(h.circle(30));
  const r = await run(t, d, [tool], p => { p.spindle = { mode: 'program', rpm: 18000 }; });
  if (!r.result.ok) refused(r, 'tool-recipe-incomplete');
  else { assert.match(r.nc[0], /M3 S12000/); }
  const good = await run(t, d, [tool], p => { p.spindle = { mode: 'program', rpm: 12000 }; });
  assert.equal(good.result.ok, true, JSON.stringify(good.result.checks));
  assert.match(good.nc[0], /M3 S12000/);
  const rapids = good.nc.flatMap(segments).filter(s => s.mode === 0 && (s.p[0] !== s.q[0] || s.p[1] !== s.q[1]));
  assert.ok(rapids.length && rapids.every(s => s.p[2] >= 9 && s.q[2] >= 9));
});
test('B7 refused recognized 0.2 document persists a schema-valid 0.2 result', async t => {
  const d = h.designFor(h.circle(30), { depthMm: 2 });
  const r = await run(t, d);
  refused(r, 'bowl-depth-below-radius');
  assert.equal(r.saved.version, '0.2');
  assert.deepEqual(h.resultV02Problems(r.saved), []);
});
test('F3 numeric-string roundover diameter refuses and cannot beat valid candidate', () => {
  const bad = cutter('roundover'), good = cutter('roundover');
  bad.diameterMm = '10'; bad.id = 'ava-bad';
  assert.throws(() => validateCutter(bad), { code: 'tool-geometry-incomplete' });
  const req = { kind: 'roundover', radiusMm: 4, tipDiameterMm: 2, datum: bad.datum };
  assert.equal(matchTool(req, [bad, good], 'maple'), good);
});

test('B3 shallow V radius is depth-resolved; work bounds also include sweep; 0.1 unchanged', () => {
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'profile-test.json')));
  const tool = { ...flat, kind: 'v', angleDeg: 60, diameterMm: 12.7, tipDiameterMm: 0 };
  const nc = z => `G21\nG90 G94 G17 G54\nG0 Z3\nG0 X59 Y0\nG1 F100 Z${z}\nG1 X59 Y1\nG0 Z3\nM30`;
  const span = (z, cutter) => {
    const footprint = {};
    assert.equal(checkProgram(nc(z), profile, { clearance: { min: 3, max: 15 }, minZ: -10, tool: cutter, footprint }).ok, true);
    return Number(footprint.maxX); // edges are exact decimal strings
  };
  assert.ok(Math.abs(span(-0.1, tool) - (59 + 0.1 * Math.tan(Math.PI / 6))) < 1e-9);
  assert.ok(Math.abs(span(-5, tool) - (59 + 5 * Math.tan(Math.PI / 6))) < 1e-9);
  assert.equal(span(-5, undefined), 59);
});
test('B4 excessive recipe clearance is named; sender clearance is at least profile minimum', async t => {
  const tool = h.bowlTool(x => { x.materials.maple.clearanceMm = 16; });
  // designFor's board is 25.4 mm, so this job's ceiling is 15 over the stock top.
  const ceiling = p => { p.clearanceMm.ceilingAboveSpoilboardMm = 40.4; };
  refused(await run(t, h.designFor(h.circle(30)), [tool], ceiling), 'tool-recipe-incomplete');
  tool.materials.maple.clearanceMm = 2;
  const r = await run(t, h.designFor(h.circle(30)), [tool], ceiling);
  assert.equal(r.result.ok, true);
  assert.ok(r.nc.flatMap(segments).filter(s => s.mode === 0 && (s.p[0] !== s.q[0] || s.p[1] !== s.q[1]))
    .every(s => s.p[2] >= 3 && s.q[2] >= 3));
});
test('F3 lone malformed roundover produces named geometry refusal', async t => {
  const tool = cutter('roundover'); tool.diameterMm = '10';
  const d = h.designFor(h.circle(30));
  d.layers = [{ id: 'edge', operation: 'edge-roundover', tool: { kind: 'roundover', radiusMm: 4, tipDiameterMm: 2, datum: tool.datum }, retainedSide: 'inside', geometry: [{ closed: true, points: [[-59.5, -59.5], [59.5, -59.5], [59.5, 59.5], [-59.5, 59.5]] }] }];
  d.holding = { mode: 'precut-jig', edgeLayerId: 'edge', fixtureRequirement: 'synthetic-ava' };
  refused(await run(t, d, [tool]), 'tool-geometry-incomplete');
});
test('B5 requested reach is checked before rounding, emitted bowl depth stays within stock', async t => {
  const tool = h.bowlTool(x => { x.usableReachMm = 12.7; x.cutLengthMm = 12; x.envelope.shank.bottomMm = 12; });
  refused(await run(t, h.designFor(h.circle(30), { depthMm: 12.70004 }), [tool]), 'tool-reach-insufficient');
  const d = h.designFor(h.circle(30), { depthMm: 12.70006 }); d.blank.thicknessMm = 15.70006;
  refused(await run(t, d), 'depth-beyond-stock');
});
test('B6 tight tolerance bounds the continuous north wall cut', async t => {
  const tool = h.bowlTool(x => { x.diameterMm = 3; x.cornerRadiusMm = 0.8; });
  const d = h.designFor(h.rounded(30, 22.5, 3), { depthMm: 3, tool: { kind: 'bowl', diameterMm: 3, cornerRadiusMm: 0.8 } });
  d.geometryToleranceMm = 0.0001;
  const r = await run(t, d, [tool]);
  if (!r.result.ok) { assert.ok(r.result.checks.some(c => ['feature-narrower-than-tool', 'floor-coverage-insufficient'].includes(c.code))); return; }
  const cuts = r.nc.flatMap(segments).filter(s => s.mode === 1 && s.q[2] === -3 && s.p[2] === -3);
  assert.ok(cuts.length);
  assert.ok(cuts.every(s => Math.max(s.p[1], s.q[1]) + 1.5 <= 11.2501));
});
