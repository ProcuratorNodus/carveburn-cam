// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { checkProgram, loadProfile } = require('../src/profile');
const { uncoveredGridPoints, minDistanceToPolygon, minDistanceToPolygonEdge } = require('./helpers');
const accept = require('./fixtures/accept-0.1.json');
const tools = require('./fixtures/tools-test.json');
const toolsWithTwo = require('./fixtures/tools-accept-test.json');
const profilePath = join(__dirname, 'fixtures/profile-test.json');
const cli = resolve(__dirname, '../bin/cb-engine.js');

const square = (x, y, size) => ({ closed: true, points: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]] });
function ring(holeSize = 10) {
  const hole = square(-holeSize / 2, -holeSize / 2, holeSize);
  hole.points.reverse();
  return [square(-15, -15, 30), hole];
}
function profile(geometry, extra = {}) {
  return { id: 'profile', operation: 'profile', side: 'outside', through: true,
    tool: { kind: 'flat', diameterMm: 2 }, geometry, ...extra };
}
function run(t, layer, library = toolsWithTwo) {
  const root = fs.mkdtempSync(join(tmpdir(), 'cb-geom-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = structuredClone(accept);
  doc.layers = [layer];
  doc.blank.thicknessMm = 6;
  delete doc.render;
  const design = join(root, 'design.json');
  const toolPath = join(root, 'tools.json');
  const out = join(root, 'out');
  fs.writeFileSync(design, JSON.stringify(doc));
  fs.writeFileSync(toolPath, JSON.stringify(library));
  let exit = 0;
  try {
    execFileSync(process.execPath, [cli, 'run', '--design', design, '--profile', profilePath,
      '--tools', toolPath, '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    exit = error.status;
    assert.equal(exit, 1, error.stderr?.toString());
  }
  const dir = join(out, doc.id.slice(0, 8));
  const result = JSON.parse(fs.readFileSync(join(dir, 'result.json'), 'utf8'));
  assert.equal(exit, result.ok ? 0 : 1);
  if (result.ok) {
    const machine = loadProfile(profilePath);
    const minZ = -(layer.through ? doc.blank.thicknessMm + machine.breakthroughMm : layer.depthMm);
    for (const { name } of result.files) {
      const checked = checkProgram(fs.readFileSync(join(dir, name), 'utf8'), machine, { clearance: { min: 3, max: 15 }, minZ });
      assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    }
  }
  return { result, files: fs.readdirSync(dir).sort() };
}
function cutSegmentsAt(result, z) {
  return result.toolpaths.flatMap(file => file.moves.filter(move => move.kind === 'cut').flatMap(move =>
    move.points.slice(1).flatMap((point, i) => {
      const previous = move.points[i];
      return point[2] === z && previous[2] === z ? [[previous, point].map(([x, y]) => ({ x, y }))] : [];
    })));
}
function refusal(output, code) {
  assert.equal(output.result.ok, false, JSON.stringify(output.result.checks));
  assert.ok(output.result.checks.some(check => check.code === code), JSON.stringify(output.result.checks));
  assert.deepEqual(output.files, ['result.json']);
  assert.deepEqual(output.result.files, []);
  assert.deepEqual(output.result.toolpaths, []);
  assert.ok(output.result.layers.every(layer => layer.uses.length === 0));
}

test('R-04: CLI maximum stepover covers all reachable points at depth 2', t => {
  const library = structuredClone(tools);
  library[1].materials.maple.stepover = 1;
  const [outer, hole] = ring();
  const { result } = run(t, { id: 'pocket', operation: 'pocket', depthMm: 2,
    tool: { kind: 'flat', diameterMm: 3.175 }, geometry: [outer, hole] }, library);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const segs = cutSegmentsAt(result, -2);
  const uncovered = uncoveredGridPoints(segs, outer, hole, 1.5875, 0.5);
  t.diagnostic(`${uncovered} uncovered reachable grid points from emitted G-code`);
  assert.equal(uncovered, 0);
  assert.ok(minDistanceToPolygon(segs, hole.points) >= 1.5875 - 0.01);
  assert.ok(minDistanceToPolygonEdge(segs, outer.points) >= 1.5875 - 0.01);
});

test('R-04: CLI clears the exact-fit arm previously lost by polygon offset', t => {
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 4], [12, 4], [12, 8], [0, 8]] };
  const library = structuredClone(tools);
  library[1].diameterMm = 4;
  library[1].materials.maple.stepover = 1;
  const output = run(t, { id: 'pocket', operation: 'pocket', depthMm: 2,
    tool: { kind: 'flat', diameterMm: 4 }, geometry: [outer] }, library);
  assert.equal(output.result.ok, true, JSON.stringify(output.result.checks));
  const segments = cutSegmentsAt(output.result, -2);
  assert.equal(uncoveredGridPoints(segments, outer, { points: [] }, 2, .5), 0);
  assert.ok(minDistanceToPolygonEdge(segments, outer.points) >= 2 - .003);
  assert.ok(segments.some(([a, b]) => a.x > 8 && b.x > 8));
});

test('R-04: CLI refuses stepover below the worker coordinate resolution', t => {
  const library = structuredClone(tools);
  library[1].materials.maple.stepover = 0.000001;
  const output = run(t, { id: 'pocket', operation: 'pocket', depthMm: 2,
    tool: { kind: 'flat', diameterMm: 3.175 }, geometry: ring() }, library);
  refusal(output, 'program-unsafe');
  assert.ok(output.result.checks.some(check => /stepover.*0.0001 mm/.test(check.message)));
});

test('R-05: an impossible 50 mm tab on a 5 mm square refuses publication', t => {
  refusal(run(t, profile([square(0, 0, 5)], { tabs: { spacingMm: 40, widthMm: 50, heightMm: 2 } })), 'field-invalid');
});

test('R-05: 0.25 mm tab is above the stock bottom despite 0.5 mm breakthrough', t => {
  const { result } = run(t, profile([square(-15, -15, 30)], { tabs: { spacingMm: 40, widthMm: 6, heightMm: 0.25 } }));
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.ok(cutSegmentsAt(result, -6.5).length > 0);
  const raised = cutSegmentsAt(result, -5.75);
  assert.ok(raised.length > 0, `cut Z levels: ${[...new Set(result.toolpaths[0].moves.filter(m => m.kind === 'cut').flatMap(m => m.points.map(p => p[2])))]}`);
});

test('R-05: 50 mm on-line square raises 9.175 mm of travel for each 6 mm tab', t => {
  const { result } = run(t, profile([square(-25, -25, 50)], { side: 'on', tool: { kind: 'flat', diameterMm: 3.175 },
    tabs: { spacingMm: 40, widthMm: 6, heightMm: 2 } }), tools);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const levels = result.toolpaths[0].moves.filter(move => move.kind === 'cut' && move.points.some(p => p[2] === -6.5));
  const widths = [];
  for (const move of levels) {
    const points = move.points.slice(move.points.findIndex(p => p[2] === -6.5));
    let width = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (a[2] === -4 && b[2] === -4) width += Math.hypot(b[0] - a[0], b[1] - a[1]);
      else if (width > 0) { widths.push(width); width = 0; }
    }
    if (width > 0) widths.push(width);
  }
  assert.ok(widths.length > 0, 'no raised travel at stock-bottom tab height');
  assert.equal(widths.length, 4);
  for (const width of widths) assert.ok(Math.abs(width - 9.175) < 0.0002, `raised travel ${width} mm`);
});

for (const heightMm of [0, 6.1]) {
  test(`R-05: invalid tab height ${heightMm} mm refuses publication`, t => {
    refusal(run(t, profile([square(0, 0, 15)], { tabs: { spacingMm: 40, widthMm: 6, heightMm } })), 'field-invalid');
  });
}

test('R-05: a part smaller than a requested tab refuses even if its offset contour is longer', t => {
  refusal(run(t, profile([square(0, 0, 1)], { tabs: { spacingMm: 40, widthMm: 6, heightMm: 2 } })), 'field-invalid');
});

test('R-05: shrinking contour with insufficient room for a tab refuses publication', t => {
  refusal(run(t, profile([square(0, 0, 5)], { side: 'inside', tabs: { spacingMm: 40, widthMm: 12, heightMm: 2 } })), 'field-invalid');
});

test('R-05: a tab that rounds to only cutter diameter in G-code refuses publication', t => {
  refusal(run(t, profile([square(-10, -10, 20)], { side: 'on',
    tabs: { spacingMm: 40, widthMm: 0.000001, heightMm: 2 } })), 'field-invalid');
});

for (const side of ['on', 'outside']) {
  test(`R-05: ${side} 1 mm part cannot retain a holding tab with a 3.175 mm bit`, t => {
    const output = run(t, profile([square(0, 0, 1)], { side,
      tool: { kind: 'flat', diameterMm: 3.175 }, tabs: { spacingMm: 40, widthMm: 0.5, heightMm: 2 } }), tools);
    refusal(output, 'feature-narrower-than-tool');
  });
}

test('R-05: 20 mm outside square with the same tab and bit publishes', t => {
  const { result } = run(t, profile([square(0, 0, 20)], {
    tool: { kind: 'flat', diameterMm: 3.175 }, tabs: { spacingMm: 40, widthMm: 0.5, heightMm: 2 } }), tools);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.ok(cutSegmentsAt(result, -6.5).length > 0);
  assert.ok(cutSegmentsAt(result, -4).length > 0);
  const pass = result.toolpaths.flatMap(file => file.moves.filter(move => move.kind === 'cut').map(move => move.points))
    .find(points => points.some(point => point[2] === -6.5));
  const start = pass.findIndex(point => point[2] === -6.5);
  let raisedStart;
  const bridges = [];
  for (let i = start + 1; i < pass.length; i++) {
    const a = pass[i - 1], b = pass[i];
    if (a[2] === -6.5 && b[2] === -4) raisedStart = b;
    if (a[2] === -4 && b[2] === -6.5 && raisedStart) {
      bridges.push(Math.hypot(a[0] - raisedStart[0], a[1] - raisedStart[1]) - 3.175);
      raisedStart = undefined;
    }
  }
  assert.ok(bridges.some(width => width >= 0.5 - 0.0002), JSON.stringify(bridges));
});

test('R-05: on-line square with tabs around corners retains no bridge to the surrounding stock', t => {
  refusal(run(t, profile([square(0, 0, 20)], { side: 'on',
    tool: { kind: 'flat', diameterMm: 3.175 }, tabs: { spacingMm: 40, widthMm: 0.5, heightMm: 2 } }), tools),
    'feature-narrower-than-tool');
});

for (const [side, holeLimit, outerLimit] of [['outside', 3.4125, 16.5875], ['inside', 6.5875, 13.4125]]) {
  test(`R-06: CLI ${side} profile offsets the outer and hole with opposite polarity`, t => {
    const { result } = run(t, profile(ring(), { side, tool: { kind: 'flat', diameterMm: 3.175 } }), tools);
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    const points = cutSegmentsAt(result, -6.5).flat();
    const inner = points.filter(p => Math.abs(p.x) < 10 && Math.abs(p.y) < 10);
    assert.ok(inner.length > 0);
    assert.equal(Math.max(...inner.map(p => Math.abs(p.x))), holeLimit);
    assert.equal(Math.max(...inner.map(p => Math.abs(p.y))), holeLimit);
    assert.equal(Math.max(...points.map(p => Math.abs(p.x))), outerLimit);
    assert.equal(Math.max(...points.map(p => Math.abs(p.y))), outerLimit);
    if (side === 'inside') {
      // Exact NC digest of the round-2 review's inside-normal-ring at ba0b3f0.
      assert.equal(result.files[0].sha256, 'e8da031356b50b6191d25d9df71fc633b77b0763bc5f382252a0cffec4b903c7');
    }
  });
}

test('R-06: an outside profile with a vanished hole refuses the entire job', t => {
  refusal(run(t, profile(ring(2), { tool: { kind: 'flat', diameterMm: 3.175 } }), tools), 'feature-narrower-than-tool');
});

test('R-10: inside offset of a 2 mm wall refuses instead of cutting through the outer edge', t => {
  refusal(run(t, profile(ring(26), { side: 'inside', tool: { kind: 'flat', diameterMm: 3.175 } }), tools),
    'feature-narrower-than-tool');
});

test('R-10: inside offset refuses a locally collapsed ring even when some wall remains reachable', t => {
  const hole = square(-13, -10, 20);
  hole.points.reverse();
  refusal(run(t, profile([square(-15, -15, 30), hole], { side: 'inside',
    tool: { kind: 'flat', diameterMm: 3.175 } }), tools), 'feature-narrower-than-tool');
});

test('R-10: outside offset refuses when an island and its surrounding hole interfere', t => {
  refusal(run(t, profile([...ring(20), square(-8, -8, 16)], {
    tool: { kind: 'flat', diameterMm: 3.175 } }), tools), 'feature-narrower-than-tool');
});

test('R-10: exact-fit inside ring has no complete distinct offset boundaries', t => {
  refusal(run(t, profile(ring(23.65), { side: 'inside', tool: { kind: 'flat', diameterMm: 3.175 } }), tools),
    'feature-narrower-than-tool');
});

test('R-10: a just-wide-enough inside ring and a thin outside ring are cuttable', t => {
  for (const [side, holeSize] of [['inside', 23.6], ['outside', 26]]) {
    const { result } = run(t, profile(ring(holeSize), { side, tool: { kind: 'flat', diameterMm: 3.175 } }), tools);
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.ok(cutSegmentsAt(result, -6.5).length > 0);
  }
});
