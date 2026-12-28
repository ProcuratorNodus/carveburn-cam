// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// A job has no fixed place on the bed: it fits when its footprint, in the
// program frame, fits the travel, and the result gives the start spots.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { runDesign } = require('../src/job');
const { validateProfile } = require('../src/profile');

const fixtures = path.join(__dirname, 'fixtures');
const read = name => JSON.parse(fs.readFileSync(path.join(fixtures, name), 'utf8'));
const cli = path.join(__dirname, '../bin/cb-engine.js');

// Two tools with different radii, so the union shows which file set each edge.
const tool = (id, diameterMm) => ({ id, kind: 'flat', diameterMm, cutLengthMm: 12,
  materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } } });
const tools = [tool('ava-2', 2), tool('ava-4', 4)];
const line = (id, diameterMm, from, to) => ({ id, operation: 'engrave', depthMm: 1,
  tool: { kind: 'flat', diameterMm }, geometry: [{ closed: false, points: [from, to] }] });
// An 80 x 40 line cut with a radius 1 bit: x -41..41, y -21..21.
const oneLine = [line('name', 2, [-40, -20], [40, 20])];
// Two files: x -41..42, y -21..22; neither file alone spans that much.
const twoLines = [line('left', 2, [-40, -20], [0, 0]), line('right', 4, [0, 0], [40, 20])];

function inputs(t, { layers = oneLine, bits = tools, work = {}, change = () => {} } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-area-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const design = read('accept-0.1.json');
  design.blank = { shape: 'rect', widthMm: 100, heightMm: 60, thicknessMm: 19.05, material: 'maple', origin: 'center' };
  design.layers = structuredClone(layers);
  const profile = read('profile-test.json');
  profile.workMm = { x: 200, y: 150, z: 80, ...work };
  change(profile);
  const files = { designPath: 'design.json', profilePath: 'profile.json', toolsPath: 'tools.json' };
  for (const [name, value] of Object.entries({ design, profile, tools: bits })) {
    fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(value));
  }
  for (const [key, name] of Object.entries(files)) files[key] = path.join(root, name);
  return { root, dir: path.join(root, 'out', design.id.slice(0, 8)), ...files, outDir: path.join(root, 'out') };
}

async function run(t, options) {
  const job = inputs(t, options);
  return { ...job, result: await runDesign({ ...job, stamp: '2000-01-01T00:00:00Z' }) };
}

function fits({ result, dir }) {
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))).placement, result.placement);
  return result.placement;
}

function outside({ result, dir }, ...expected) {
  assert.equal(result.ok, false);
  assert.deepEqual(result.checks.filter(c => c.severity === 'error').map(c => [c.code, c.message]),
    expected.map(message => ['outside-work-area', message]));
  assert.equal(Object.hasOwn(result, 'placement'), false);
  assert.deepEqual(result.files, []);
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
}

const footprintMm = { minX: -41, maxX: 41, minY: -21, maxY: 21 };
const startRangeMm = { x: [41, 159], y: [21, 129] };

test('a job that fits at the usual start spot says so, with the whole start range', async t => {
  const placement = fits(await run(t, { change: p => { p.startSpotMm = [60, 40]; } }));
  assert.deepEqual(placement, { footprintMm, startRangeMm, startSpotFits: true });
});

test('the edges of the start range are inside it, in X and in Y', async t => {
  for (const [spot, expected] of [[[41, 21], true], [[159, 129], true], [[40.9, 40], false],
    [[159.1, 40], false], [[60, 20.9], false], [[60, 129.1], false]]) {
    const placement = fits(await run(t, { change: p => { p.startSpotMm = spot; } }));
    assert.equal(placement.startSpotFits, expected, JSON.stringify(spot));
  }
});

test('a job that fits only away from the start spot publishes the range and startSpotFits false', async t => {
  const placement = fits(await run(t, { change: p => { p.startSpotMm = [0, 0]; } }));
  assert.deepEqual(placement, { footprintMm, startRangeMm, startSpotFits: false });
});

test('without startSpotMm the result has the range and no startSpotFits', async t => {
  assert.deepEqual(fits(await run(t)), { footprintMm, startRangeMm });
});

test('a job exactly as wide as the travel fits at one spot', async t => {
  assert.deepEqual(fits(await run(t, { work: { x: 82, y: 42 } })).startRangeMm, { x: [41, 41], y: [21, 21] });
});

test('a job 1 mm too wide in X is refused outside-work-area', async t => {
  outside(await run(t, { work: { x: 81 } }),
    'The job is 1 mm wider than the travel in X (footprint 82 mm, travel 81 mm)');
});

test('a job 1 mm too wide in Y is refused outside-work-area', async t => {
  outside(await run(t, { work: { y: 41 } }),
    'The job is 1 mm wider than the travel in Y (footprint 42 mm, travel 41 mm)');
});

test('the cutter radius counts: the path alone would fit', async t => {
  outside(await run(t, { work: { x: 80.5, y: 40.5 } }),
    'The job is 1.5 mm wider than the travel in X (footprint 82 mm, travel 80.5 mm)',
    'The job is 1.5 mm wider than the travel in Y (footprint 42 mm, travel 40.5 mm)');
});

test('a rapid beyond every cut counts', async t => {
  const park = p => { p.post.endGcode = 'G0 Z10\nG0 X120 Y0\nM30'; };
  assert.equal(fits(await run(t, { change: park })).footprintMm.maxX, 120);
  outside(await run(t, { work: { x: 160 }, change: park }),
    'The job is 1 mm wider than the travel in X (footprint 161 mm, travel 160 mm)');
});

test('two files with different extents give one footprint, their union', async t => {
  const job = await run(t, { layers: twoLines });
  assert.equal(job.result.files.length, 2);
  assert.deepEqual(fits(job).footprintMm, { minX: -41, maxX: 42, minY: -21, maxY: 22 });
  outside(await run(t, { layers: twoLines, work: { x: 82 } }),
    'The job is 1 mm wider than the travel in X (footprint 83 mm, travel 82 mm)');
});

test('the CLI prints the placement', t => {
  const job = inputs(t, { change: p => { p.startSpotMm = [60, 40]; } });
  const out = execFileSync(process.execPath, [cli, 'run', '--design', job.designPath, '--profile', job.profilePath,
    '--tools', job.toolsPath, '--out', job.outDir], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(out).placement, { footprintMm, startRangeMm, startSpotFits: true });
});

test('a profile with jig is refused by name, by the loader and by a run', async t => {
  const jig = { originMm: [100, 100], xyWindowMm: { minX: -60, maxX: 60, minY: -60, maxY: 60 } };
  for (const value of [jig, null, 'TODO-from-gSender']) {
    assert.throws(() => validateProfile({ ...read('profile-test.json'), jig: value }),
      { message: 'jig was replaced by startSpotMm' });
  }
  const { result } = await run(t, { change: p => { p.jig = jig; } });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'field-invalid' && c.message === 'jig was replaced by startSpotMm'),
    JSON.stringify(result.checks));
});

test('startSpotMm is a finite pair inside the travel, ends included', () => {
  const profile = extra => ({ ...read('profile-test.json'), workMm: { x: 200, y: 150, z: 80 }, ...extra });
  for (const startSpotMm of [[0, 0], [200, 150]]) assert.ok(validateProfile(profile({ startSpotMm })));
  for (const startSpotMm of [null, 'here', [], [1], [1, 2, 3], ['1', 2], [1, NaN], [Infinity, 1],
    [-0.1, 0], [0, -0.1], [200.1, 0], [0, 150.1]]) {
    assert.throws(() => validateProfile(profile({ startSpotMm })), /startSpotMm/, JSON.stringify(startSpotMm));
  }
});

test('travel in X and Y must be positive', () => {
  for (const axis of ['x', 'y']) for (const value of [0, -1]) {
    const profile = read('profile-test.json');
    profile.workMm[axis] = value;
    assert.throws(() => validateProfile(profile), new RegExp(`workMm\\.${axis} must be positive`));
  }
});

// Bounds off the 4-decimal grid: a fractional bit, travel or post coordinate.
const bit = (diameterMm, to = [40, 20]) => ({
  layers: [line('name', diameterMm, [-40, -20], to)], bits: [tool('ava-2', diameterMm)] });
const park = gcode => p => { p.post.endGcode = `G0 Z10\n${gcode}\nM30`; };

// An independent containment check, in fixed-point BigInt: every move and every
// widened cut in the written programs, with zero at `start`, is inside travel.
const fixed = value => {
  const [, sign, whole, fraction = ''] = String(value).match(/^([+-]?)(\d*)(?:\.(\d+))?$/);
  return (sign === '-' ? -1n : 1n) * BigInt(whole + fraction.padEnd(30, '0'));
};
function moves({ result, dir }, diameterMm) {
  const found = [];
  for (const file of result.files) {
    let at = { X: '0', Y: '0', Z: '0' };
    for (const block of fs.readFileSync(path.join(dir, file.name), 'utf8').split('\n')) {
      const words = [...block.replace(/\(.*?\)|;.*/g, '').matchAll(/([XYZ])\s*([+-]?[\d.]+)/g)];
      if (!words.length) continue;
      const next = { ...at, ...Object.fromEntries(words.map(([, axis, value]) => [axis, value])) };
      const radius = Math.min(Number(at.Z), Number(next.Z)) < 0 ? fixed(diameterMm) / 2n : 0n;
      for (const point of [at, next]) found.push({ x: fixed(point.X), y: fixed(point.Y), radius });
      at = next;
    }
  }
  assert.ok(found.length);
  return found;
}
const inside = (found, axis, start, travel) => found.every(move =>
  start + move[axis] - move.radius >= 0n && start + move[axis] + move.radius <= fixed(travel));

function contained(job, diameterMm, work) {
  const placement = fits(job);
  const found = moves(job, diameterMm);
  const travel = { x: 200, y: 150, ...work };
  for (const axis of ['x', 'y']) {
    const [low, high] = placement.startRangeMm[axis];
    assert.ok(low <= high, `${axis} range [${low}, ${high}]`);
    for (const start of [low, high]) assert.ok(inside(found, axis, fixed(start), travel[axis]), `${axis} start ${start}`);
    // Nor is the range needlessly short: 0.0001 further out leaves the travel.
    assert.ok(!inside(found, axis, fixed(low) - fixed('0.0001'), travel[axis]), `${axis} below ${low}`);
    assert.ok(!inside(found, axis, fixed(high) + fixed('0.0001'), travel[axis]), `${axis} above ${high}`);
  }
  const { minX, maxX, minY, maxY } = placement.footprintMm;
  assert.ok(found.every(m => m.x - m.radius >= fixed(minX) && m.x + m.radius <= fixed(maxX) &&
    m.y - m.radius >= fixed(minY) && m.y + m.radius <= fixed(maxY)), 'footprint covers every move');
  return placement;
}

test('a fractional cutter radius rounds the range inward, never outward', async t => {
  const job = await run(t, { ...bit(2.00008), change: p => { p.startSpotMm = [41, 21]; } });
  assert.deepEqual(contained(job, 2.00008), {
    footprintMm: { minX: -41.0001, maxX: 41.0001, minY: -21.0001, maxY: 21.0001 },
    startRangeMm: { x: [41.0001, 158.9999], y: [21.0001, 128.9999] },
    startSpotFits: false });
});

test('startSpotFits is judged on the true bounds, in X and in Y', async t => {
  for (const [spot, expected] of [[[41.00004, 40], true], [[41.00003, 40], false],
    [[158.99996, 40], true], [[158.99997, 40], false], [[60, 21.00004], true], [[60, 21.00003], false],
    [[60, 128.99996], true], [[60, 128.99997], false]]) {
    const placement = fits(await run(t, { ...bit(2.00008), change: p => { p.startSpotMm = spot; } }));
    assert.equal(placement.startSpotFits, expected, JSON.stringify(spot));
  }
});

test('a travel a hair under the footprint is refused, the overshoot rounded up', async t => {
  outside(await run(t, { ...bit(2), work: { x: 81.99998 } }),
    'The job is 0.0001 mm wider than the travel in X (footprint 82 mm, travel 81.99998 mm)');
  outside(await run(t, { ...bit(2), work: { y: 41.99998 } }),
    'The job is 0.0001 mm wider than the travel in Y (footprint 42 mm, travel 41.99998 mm)');
});

test('a fractional post coordinate keeps the final park inside travel at both ends', async t => {
  const x = contained(await run(t, { ...bit(2), change: park('G0 X120.00004 Y0') }), 2);
  assert.deepEqual(x.startRangeMm.x, [41, 79.9999]);
  const y = contained(await run(t, { ...bit(2), change: park('G0 X0 Y-30.00004') }), 2);
  assert.deepEqual(y.startRangeMm.y, [30.0001, 129]);
});

test('an exact fit between grid points publishes, with the exact one-point range', async t => {
  const work = { x: 82.00012, y: 42.00012 };
  const at = spot => run(t, { ...bit(2.00012), work, change: p => { p.startSpotMm = spot; } });
  const placement = contained(await at([41.00006, 21.00006]), 2.00012, work);
  assert.deepEqual(placement.startRangeMm, { x: [41.00006, 41.00006], y: [21.00006, 21.00006] });
  assert.equal(placement.startSpotFits, true);
  for (const spot of [[41.0001, 21.00006], [41, 21.00006], [41.00006, 21.0001], [41.00006, 21]]) {
    assert.equal(fits(await at(spot)).startSpotFits, false, JSON.stringify(spot));
  }
});

test('an exact fit that binary sums would miss by one ulp publishes', async t => {
  // In doubles, (40.1 + 1.1) - (-40 - 1.1) is 82.30000000000001.
  const work = { x: 82.3, y: 42.2 };
  const placement = contained(await run(t, { ...bit(2.2, [40.1, 20]), work }), 2.2, work);
  assert.deepEqual(placement.startRangeMm, { x: [41.1, 41.1], y: [21.1, 21.1] });
});

// Tails of 1e-15 mm: a sum turned back into a Number on the way loses them.
test('a radius tail too wide for the travel is refused', async t => {
  // Radius 1.0000000000000004: the cut is 82.0000000000000008 wide.
  outside(await run(t, { ...bit(2.000000000000001), work: { x: 82 } }),
    'The job is 0.0001 mm wider than the travel in X (footprint 82.0001 mm, travel 82 mm)');
});

test('a radius tail moves both published grid ends inward', async t => {
  // Radius 1.0001000000000004: the true x range is [41.0001000000000004, 158.9998999999999996].
  const placement = contained(await run(t, bit(2.000200000000001)), 2.000200000000001);
  assert.deepEqual(placement.startRangeMm, { x: [41.0002, 158.9998], y: [21.0002, 128.9998] });
  const at = fits(await run(t, { ...bit(2.000200000000001), change: p => { p.startSpotMm = [41.0001, 40]; } }));
  assert.equal(at.startSpotFits, false);
});

test('a true fit narrower than the spacing of Numbers publishes, each end on its safe side', async t => {
  // Radius 1.000000000000004 in 82.00000000000001: the true x range is
  // [41.000000000000004, 41.000000000000006], and no Number lies inside it.
  const work = { x: 82.00000000000001 };
  const job = await run(t, { ...bit(2.000000000000008), work, change: p => { p.startSpotMm = [41, 40]; } });
  const placement = fits(job);
  const [low, high] = placement.startRangeMm.x;
  assert.ok(fixed(low) >= fixed('41.000000000000004'), `low ${low}`);
  assert.ok(fixed(high) <= fixed('41.000000000000006'), `high ${high}`);
  assert.deepEqual(placement, {
    footprintMm: { minX: -41.0001, maxX: 41.0001, minY: -21.0001, maxY: 21.0001 },
    startRangeMm: { x: [41.00000000000001, 41], y: [21.0001, 128.9999] },
    startSpotFits: false });
});

test('a range with no grid value is published as the nearest Numbers inside it', async t => {
  // The true x range is [41.000000000000004, 41.000029999999996].
  const work = { x: 82.00003 };
  const job = await run(t, { ...bit(2.000000000000008), work });
  const [low, high] = fits(job).startRangeMm.x;
  assert.deepEqual([low, high], [41.00000000000001, 41.000029999999995]);
  const found = moves(job, 2.000000000000008);
  for (const start of [low, high]) assert.ok(inside(found, 'x', fixed(start), work.x), `x start ${start}`);
});

test('travel that 0.1 cuts no longer fit is refused: 82 mm in 81 mm', async t => {
  // A design 0.1 cut is widened by the bit radius, as every cut is.
  assert.equal(read('accept-0.1.json').version, '0.1');
  outside(await run(t, { ...bit(2), work: { x: 81 } }),
    'The job is 1 mm wider than the travel in X (footprint 82 mm, travel 81 mm)');
});
