// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { vCarveJob } = require('../src/vcarve');
const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');
const { cutSegments, minDistanceToPolygonEdge, uncoveredGridPoints } = require('./helpers');
const options = { angleDeg: 60, bitDiameterMm: 12.7, tipDiameterMm: 0, cutLengthMm: 12,
  depthLimitMm: 3, stockThicknessMm: 19.05, minFloorMm: 3, passDepthMm: 1, flatToolDiameterMm: 3.175 };

test('Ava disjoint glyph outlines produce finite nonpositive V paths', () => {
  const paths = require('./fixtures/ava-disjoint-v.json');
  const result = vCarveJob(paths, options);
  assert.ok(result.vPaths.length);
  for (const p of result.vPaths.flat()) {
    assert.ok([p.x, p.y, p.z].every(Number.isFinite));
    assert.ok(p.z <= 0 && p.z >= -3);
    assert.ok(paths.some(path => p.x >= Math.min(...path.points.map(q => q[0])) - .01 &&
      p.x <= Math.max(...path.points.map(q => q[0])) + .01 &&
      p.y >= Math.min(...path.points.map(q => q[1])) - .01 &&
      p.y <= Math.max(...path.points.map(q => q[1])) + .01));
  }
});

async function pocketJob(t, geometry, diameterMm = 3.175) {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cb-sign-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const doc = structuredClone(require('./fixtures/accept-0.1.json'));
  doc.blank = { ...doc.blank, diameterMm: 200 };
  doc.layers = [{ id: 'Ava', operation: 'pocket', depthMm: 1.5,
    tool: { kind: 'flat', diameterMm }, geometry }];
  const profile = structuredClone(require('./fixtures/profile-test.json'));
  profile.jig.xyWindowMm = { minX: -100, maxX: 100, minY: -100, maxY: 100 };
  const tools = [{ id: 'synthetic-flat', kind: 'flat', diameterMm, cutLengthMm: 12,
    materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: .4 } } }];
  for (const [name, data] of Object.entries({ design: doc, profile, tools }))
    fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(data));
  return require('../src/job').runDesign({ designPath: path.join(dir, 'design.json'),
    profilePath: path.join(dir, 'profile.json'), toolsPath: path.join(dir, 'tools.json'), outDir: path.join(dir, 'out') });
}

test('Ava curved pocket retains its last ring and clears collapsed centres', async t => {
  const result = await pocketJob(t, require('./fixtures/ava-pocket-center.json'));
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.files.length, 1);
  assert.ok(result.toolpaths[0].moves.some(m => m.kind === 'cut'));
});

test('collapsed pocket paths cover reachable centres and preserve the hole along whole segments', () => {
  const paths = require('./fixtures/ava-pocket-center.json');
  const { THREE } = loadLegacy();
  const group = require('../src/pocket').collapsedPocket(paths, 1.5875, .4, 1.5, 1, THREE);
  const segs = cutSegments({ userData: { inflated: group } }).filter(([a, b]) => a.z === -1.5 && b.z === -1.5);
  for (const path of paths) assert.ok(minDistanceToPolygonEdge(segs, path.points) >= 1.5875 - .003);
  assert.equal(uncoveredGridPoints(segs, paths[0], paths[1], 1.5875, .5), 0);
});

test('exact-fit pocket arm gets a centre cleanup pass and no reachable grid point is left', async t => {
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 4], [12, 4], [12, 8], [0, 8]] };
  const result = await pocketJob(t, [outer], 4);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const { THREE } = loadLegacy();
  const group = require('../src/pocket').collapsedPocket([outer], 2, .4, 1.5, 1, THREE);
  const segs = cutSegments({ userData: { inflated: group } }).filter(([a, b]) => a.z === -1.5 && b.z === -1.5);
  assert.equal(uncoveredGridPoints(segs, outer, { points: [] }, 2, .5), 0);
  assert.ok(minDistanceToPolygonEdge(segs, outer.points) >= 2 - .003);
  assert.ok(segs.some(([a,b]) => a.x > 8 && b.x > 8));
});

test('real positive or nonfinite bundle Z still refuses with the decoded value', t => {
  const vm = require('node:vm');
  const original = vm.runInContext;
  let badZ;
  t.mock.method(vm, 'runInContext', function(source, context, ...args) {
    const result = original.call(this, source, context, ...args);
    const M = context.Module, call = M.ccall;
    M.ccall = function(...args) {
      const result = call.apply(this, args);
      const refs = args[3].slice(-3);
      const table = M.HEAPU32[refs[0] >> 2], ptr = M.HEAPU32[table >> 2];
      const aligned = ptr + ((ptr & 4) ? 4 : 0);
      new Float64Array(M.HEAPU32.buffer, aligned, 3)[2] = badZ * 390625;
      return result;
    };
    return result;
  });
  for (badZ of [1, NaN, Infinity]) {
    assert.throws(() => vCarveJob([{ closed: true, points: [[0,0],[2,0],[2,20],[0,20]] }], options),
      error => error.code === 'program-unsafe' && error.message.includes(`z=${badZ} mm`));
  }
});


for (const [name, width] of [['slot', 20], ['square', 4], ['undersized', 20]]) {
  test(`fully collapsed ${name} pocket respects cutter clearance and depth`, async t => {
    const height = name === 'undersized' ? 3.8 : 4;
    const outer = { closed: true, points: [[-width/2,-height/2],[width/2,-height/2],
      [width/2,height/2],[-width/2,height/2]] };
    const result = await pocketJob(t, [outer], 4);
    if (name === 'undersized') {
      assert.equal(result.ok, false);
      assert.ok(result.checks.some(c => c.code === 'feature-narrower-than-tool'));
      assert.deepEqual(result.files, []);
      return;
    }
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.equal(result.files.length, 1);
    // Every written cutting endpoint stays within the eroded rectangle;
    // convexity proves the same bound between endpoints (0.01 mm rule).
    const points = result.toolpaths[0].moves.filter(m => m.kind === 'cut').flatMap(m => m.points);
    for (const [x,y,z] of points) {
      assert.ok(Math.abs(x) <= width/2-2+.01);
      assert.ok(Math.abs(y) <= .01);
      assert.ok(z >= -1.5);
    }
    const floor = points.filter(p => p[2] === -1.5);
    assert.ok(floor.length);
    assert.ok(Math.min(...floor.map(p=>p[0])) <= -(width/2-2)+.01);
    assert.ok(Math.max(...floor.map(p=>p[0])) >= width/2-2-.01);
  });
}
