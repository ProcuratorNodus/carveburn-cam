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

function inputs(t, { layers = oneLine, work = {}, change = () => {} } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-area-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const design = read('accept-0.1.json');
  design.blank = { shape: 'rect', widthMm: 100, heightMm: 60, thicknessMm: 19.05, material: 'maple', origin: 'center' };
  design.layers = structuredClone(layers);
  const profile = read('profile-test.json');
  profile.workMm = { x: 200, y: 150, z: 80, ...work };
  change(profile);
  const files = { designPath: 'design.json', profilePath: 'profile.json', toolsPath: 'tools.json' };
  for (const [name, value] of Object.entries({ design, profile, tools })) {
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
