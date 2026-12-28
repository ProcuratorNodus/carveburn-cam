// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { checkProgram, loadProfile } = require('../src/profile');

const fixtures = join(__dirname, 'fixtures');
const accept = join(fixtures, 'accept-0.1.json');
const curved = join(fixtures, 'accept-curved-0.1.json');
const curvedTools = join(fixtures, 'tools-curved-test.json');
const sender = join(fixtures, 'profile-test.json');
const program = join(fixtures, 'profile-program-test.json');
const originalTools = join(fixtures, 'tools-test.json');
// The frozen name's 3.175 mm erosion is empty. Keep the original library
// as a refusal regression and use a real 2 mm bit for successful ACCEPT runs.
const tools = join(fixtures, 'tools-accept-test.json');
const golden = join(__dirname, 'golden');
const cli = resolve(__dirname, '../bin/cb-engine.js');
const filenames = ['1-flat-2.nc', '2-flat-6.35.nc'];
const expectedFiles = [...filenames, 'preview.svg', 'result.json'];
const minZ = [-1.5, -19.55];
const readJson = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function sandbox(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'cb-cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function edit(root, source, name, change) {
  const value = readJson(source);
  change(value);
  const path = join(root, name);
  fs.writeFileSync(path, JSON.stringify(value));
  return path;
}

function run(out, { design = accept, profile = sender, library = tools, stamp, refused = false } = {}) {
  const args = [cli, 'run', '--design', design, '--profile', profile, '--tools', library, '--out', out];
  if (stamp !== undefined) args.push('--stamp', stamp);
  let refusal;
  try {
    execFileSync(process.execPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(refused, false, 'CLI unexpectedly succeeded');
  } catch (error) {
    if (!refused) throw error;
    assert.equal(error.status, 1, error.stderr);
    refusal = error.stdout + error.stderr;
  }
  const dir = join(out, readJson(design).id.slice(0, 8));
  return { dir, result: readJson(join(dir, 'result.json')), refusal };
}

function nc(dir, name) {
  return fs.readFileSync(join(dir, name));
}

test('CLI publishes the two files, result and top-view preview together', t => {
  const { dir } = run(join(sandbox(t), 'out'));
  assert.deepEqual(fs.readdirSync(dir).sort(), expectedFiles);
  assert.match(fs.readFileSync(join(dir, 'preview.svg'), 'utf8'), /<svg\b/);
});

test('ACCEPT passes, with checked depths, rapid targets, input and file digests', t => {
  const { dir, result } = run(join(sandbox(t), 'out'));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'carveburn.result');
  assert.equal(result.version, '0.1');
  assert.equal(result.documentId, readJson(accept).id);
  assert.equal(result.profileId, readJson(sender).id);
  assert.equal(result.engine.name, 'cb-engine');
  assert.ok(result.engine.version);
  assert.deepEqual(result.inputs, {
    documentSha256: sha(fs.readFileSync(accept)),
    profileSha256: sha(fs.readFileSync(sender)),
    toolsSha256: sha(fs.readFileSync(tools))
  });
  assert.deepEqual(result.layers, [
    { id: 'name', uses: [{ file: 1, toolId: 'flat-2', role: 'cut' }] },
    { id: 'cutout', uses: [{ file: 2, toolId: 'flat-6.35', role: 'cut' }] }
  ]);
  assert.deepEqual(result.files.map(file => file.name), filenames);
  assert.equal(result.toolpaths.length, 2);
  for (const [i, file] of result.files.entries()) {
    const bytes = nc(dir, file.name);
    assert.equal(file.sha256, sha(bytes));
    assert.ok(file.estimateMin > 0);
    assert.ok(checkProgram(bytes.toString(), loadProfile(sender), { clearance: { min: 3, max: 15 }, minZ: minZ[i] }).ok);
    const toolpath = result.toolpaths[i];
    assert.equal(toolpath.file, i + 1);
    for (const move of toolpath.moves) {
      assert.ok(move.points.length > 0);
      for (const point of move.points) {
        assert.equal(point.length, 3);
        assert.ok(point.every(Number.isFinite));
        assert.ok(point[2] >= minZ[i]);
        if (move.kind === 'rapid') assert.ok(point[2] >= 0);
      }
    }
    assert.equal(Math.min(...toolpath.moves.flatMap(move => move.points.map(point => point[2]))), minZ[i]);
  }
  assert.equal(result.estimateMin, result.files.reduce((sum, file) => sum + file.estimateMin, 0));
  assert.ok(result.checks.some(check => check.code === 'inside-corner-tighter-than-tool' && check.severity === 'warning'));
});

test('golden programs and a second publication are byte-identical', t => {
  const root = sandbox(t);
  const first = run(join(root, 'first'));
  const second = run(join(root, 'second'));
  for (const name of expectedFiles) assert.deepEqual(nc(first.dir, name), nc(second.dir, name), name);
  for (const name of filenames) {
    const bytes = nc(first.dir, name);
    if (process.env.UPDATE_GOLDEN === '1') {
      fs.mkdirSync(golden, { recursive: true });
      fs.writeFileSync(join(golden, name), bytes);
    }
    assert.deepEqual(bytes, nc(golden, name), name);
  }
});

test('render hints have no influence on program bytes', t => {
  const root = sandbox(t);
  const withRender = edit(root, accept, 'with-render.json', doc => {
    doc.render = { blank: { finish: 'natural' }, layers: { name: { paint: '#2B2B2B' } } };
  });
  const withoutRender = edit(root, withRender, 'without-render.json', doc => { delete doc.render; });
  const first = run(join(root, 'first'), { design: withRender });
  const second = run(join(root, 'second'), { design: withoutRender });
  for (const name of filenames) assert.deepEqual(nc(first.dir, name), nc(second.dir, name));
});

test('an excessive feed on the second scheduled bit refuses the entire job', t => {
  const root = sandbox(t);
  const library = edit(root, tools, 'fast.json', library => {
    library.find(tool => tool.id === 'flat-6.35').materials.maple.feed = 2501;
  });
  const { dir, result } = run(join(root, 'out'), { library, refused: true });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(check => check.code === 'program-unsafe' && check.message.includes('Feed 2501')));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
});

test('existing destination is refused and remains byte-identical', t => {
  const out = join(sandbox(t), 'out');
  const first = run(out);
  const before = expectedFiles.map(name => nc(first.dir, name));
  const second = run(out, { refused: true, stamp: 'different stamp' });
  assert.match(second.refusal, /destination-exists/);
  assert.deepEqual(fs.readdirSync(out), [readJson(accept).id.slice(0, 8)]);
  for (const [i, name] of expectedFiles.entries()) assert.deepEqual(nc(first.dir, name), before[i]);
});

function body(text) {
  return text.split(/\r?\n/).map(line => line.replace(/\([^()]*\)|;.*/g, '').trim()).filter(Boolean);
}

test('sender-mode programs use the profile snippets without spindle words or fixed dwell', t => {
  const { dir } = run(join(sandbox(t), 'out'), { stamp: 'synthetic stamp' });
  for (const [i, name] of filenames.entries()) {
    const text = nc(dir, name).toString();
    assert.match(text, /^; GCODE Generated by cb-engine \(based on OpenBuilds CAM\) synthetic stamp\n/);
    const lines = body(text);
    assert.deepEqual(lines.slice(0, 2), ['G21', 'G90 G94 G17 G54']);
    assert.equal(lines.at(-1), 'M30');
    assert.ok(lines.every(line => !/\b(?:S[\d.+-]|M[35]\b|G4\s+P8\b)/.test(line)));
    assert.ok(checkProgram(text, loadProfile(sender), { clearance: { min: 3, max: 15 }, minZ: minZ[i] }).ok);
  }
});

test('program-mode programs start the configured spindle once, dwell and stop before the end snippet', t => {
  const { dir } = run(join(sandbox(t), 'out'), { profile: program });
  for (const [i, name] of filenames.entries()) {
    const text = nc(dir, name).toString();
    const lines = body(text);
    assert.deepEqual(lines.slice(0, 4), ['G21', 'G90 G94 G17 G54', 'M3 S18000', 'G4 P3']);
    assert.deepEqual(lines.slice(-2), ['M5', 'M30']);
    assert.equal(lines.filter(line => /\b(?:M3\b|S\d)/.test(line)).length, 1);
    assert.equal(lines.filter(line => /^G4\b/.test(line)).length, 1);
    assert.ok(checkProgram(text, loadProfile(program), { clearance: { min: 3, max: 15 }, minZ: minZ[i] }).ok);
  }
});

test('V-carving without a matching V tool is refused', t => {
  const root = sandbox(t);
  const design = edit(root, accept, 'v.json', doc => {
    const layer = doc.layers[0];
    layer.operation = 'v-carve';
    layer.tool = { kind: 'v', angleDeg: 60 };
    layer.depthLimitMm = layer.depthMm;
    delete layer.depthMm;
  });
  const { dir, result } = run(join(root, 'out'), { design, refused: true });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(check => check.code === 'no-matching-tool' && check.layer === 'name'));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
});

test('one vanished pocket among otherwise cuttable contours refuses the job', t => {
  const root = sandbox(t);
  const design = edit(root, accept, 'narrow.json', doc => {
    doc.layers = [{ ...doc.layers[0], geometry: [
      { closed: true, points: [[-10, -10], [0, -10], [0, 0], [-10, 0]] },
      { closed: true, points: [[10, 10], [11, 10], [11, 11], [10, 11]] }
    ] }];
  });
  const { dir, result } = run(join(root, 'out'), { design, refused: true });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(check => check.code === 'feature-narrower-than-tool' && check.layer === 'name'));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
});

test('the original 3.175 mm bit vanishes on the frozen ACCEPT name', t => {
  const { dir, result } = run(join(sandbox(t), 'out'), { library: originalTools, refused: true });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(check => check.code === 'feature-narrower-than-tool' && check.layer === 'name'));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
});

test('original two-bit library produces the specified filenames on wider synthetic geometry', t => {
  const root = sandbox(t);
  const design = edit(root, accept, 'wider.json', doc => {
    // Widen (scale) only the name so a 3.175 mm cutter actually fits.
    for (const contour of doc.layers[0].geometry) {
      contour.points = contour.points.map(point => point.map(n => Number((n * 1.7).toFixed(4))));
    }
  });
  const { dir, result } = run(join(root, 'out'), { design, library: originalTools });
  assert.equal(result.ok, true);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['1-flat-3.175.nc', '2-flat-6.35.nc', 'preview.svg', 'result.json']);
});

test('a custom post and rapid rate are included in the checked program and estimate', t => {
  const root = sandbox(t);
  const design = edit(root, accept, 'engrave.json', doc => {
    doc.layers = [{
      id: 'line', operation: 'engrave', tool: { kind: 'flat', diameterMm: 2 }, depthMm: 1,
      geometry: [{ closed: false, points: [[0, 0], [3, 0], [3, 4]] }]
    }];
  });
  const profile = edit(root, program, 'custom.json', profile => {
    delete profile.spindle.spinUpSec;
    profile.post.startGcode += '\nM8\ng0z3';
    profile.post.endGcode = 'M9\nM30';
    profile.post.extraWords.push('M8', 'M9');
    profile.post.rapidSpeed = 600;
  });
  const { dir, result } = run(join(root, 'out'), { design, profile });
  const text = nc(dir, filenames[0]).toString();
  const lines = body(text);
  assert.deepEqual(lines.slice(0, 5), ['G21', 'G90 G94 G17 G54', 'M8', 'g0z3', 'M3 S18000']);
  assert.deepEqual(lines.slice(-3), ['M5', 'M9', 'M30']);
  assert.ok(!lines.some(line => /^G4\b/.test(line)));
  assert.ok(checkProgram(text, loadProfile(profile), { clearance: { min: 3, max: 15 }, minZ: -1 }).ok);
  const cut = result.toolpaths[0].moves.filter(move => move.kind === 'cut').flatMap(move => move.points);
  assert.deepEqual(cut, [[0, 0, -1], [3, 0, -1], [3, 4, -1]]);
  const expected = 10 / 600 + 1 / 250 + 7 / 900;
  assert.ok(Math.abs(result.estimateMin - expected) < 1e-12);
});

test('pocket, profile-on, drill, inside profile and through cut obey stages and bit runs', t => {
  const root = sandbox(t);
  const design = edit(root, accept, 'stages.json', doc => {
    const [pocket, cutout] = doc.layers;
    doc.layers = [
      cutout,
      { id: 'drill', operation: 'drill', tool: { kind: 'drill', diameterMm: 2 }, depthMm: 2.5,
        geometry: [[1, 2], [3, 4]] },
      { id: 'inside', operation: 'profile', side: 'inside', depthMm: 2, tool: { kind: 'flat', diameterMm: 2 },
        geometry: [{ closed: true, points: [[-10, -10], [0, -10], [0, 0], [-10, 0]] }] },
      { id: 'on', operation: 'profile', side: 'on', depthMm: 1, tool: { kind: 'flat', diameterMm: 2 },
        geometry: [{ closed: false, points: [[0, 0], [3, 0], [3, 4]] }] },
      pocket
    ];
  });
  const library = edit(root, tools, 'drill-tools.json', library => {
    library.push({ ...library[1], id: 'drill-2', kind: 'drill' });
  });
  const { dir, result } = run(join(root, 'out'), { design, library });
  assert.deepEqual(result.files.map(file => file.name), [
    '1-flat-2.nc', '2-drill-2.nc', '3-flat-2.nc', '4-flat-6.35.nc'
  ]);
  assert.deepEqual(result.layers.map(layer => [layer.id, layer.uses[0].file]),
    [['cutout', 4], ['drill', 2], ['inside', 3], ['on', 1], ['name', 1]]);
  const shared = nc(dir, '1-flat-2.nc').toString();
  assert.ok(shared.indexOf('CNC: Pocket') < shared.indexOf('CNC: Vector (no offset)'));
  const drilled = result.toolpaths[1].moves.filter(move => move.kind === 'cut').flatMap(move => move.points);
  assert.ok(drilled.some(([x, y, z]) => x === 1 && y === 2 && z === -2.5));
  assert.ok(drilled.some(([x, y, z]) => x === 3 && y === 4 && z === -2.5));
  assert.ok(drilled.every(([x, y]) => x === 1 && y === 2 || x === 3 && y === 4));
  const cutout = result.toolpaths[3].moves.filter(move => move.kind === 'cut').flatMap(move => move.points);
  assert.ok(cutout.some(point => point[2] === -19.55) && cutout.some(point => point[2] === -17.05));
  for (const [i, file] of result.files.entries()) {
    assert.ok(checkProgram(nc(dir, file.name).toString(), loadProfile(sender),
      { clearance: { min: 3, max: 15 }, minZ: [-1.5, -2.5, -2, -19.55][i] }).ok);
  }
});

test('a missing matching bit or an unsupported document version publishes only a refusal', t => {
  const root = sandbox(t);
  const library = edit(root, tools, 'no-match.json', library => { library.pop(); });
  const noMatch = run(join(root, 'missing'), { library, refused: true });
  assert.ok(noMatch.result.checks.some(check => check.code === 'no-matching-tool' && check.layer === 'name'));
  assert.deepEqual(fs.readdirSync(noMatch.dir), ['result.json']);
  const version = run(join(root, 'version'), { design: join(fixtures, 'refuse-unknown-version.json'), refused: true });
  assert.ok(version.result.checks.some(check => check.code === 'version-unsupported'));
  assert.deepEqual(fs.readdirSync(version.dir), ['result.json']);
  const invalidV02 = run(join(root, 'invalid-v02'), { design: join(fixtures, 'refuse-0.2.json'), refused: true });
  assert.ok(invalidV02.result.checks.some(check => check.code === 'field-invalid'));
  assert.deepEqual(fs.readdirSync(invalidV02.dir), ['result.json']);
});

test('runDesign returns the published result, and concurrent publication refuses the second job', async t => {
  const outDir = join(sandbox(t), 'out');
  const { runDesign } = require('../src/job');
  const args = { designPath: accept, profilePath: sender, toolsPath: tools, outDir };
  const results = await Promise.all([runDesign(args), runDesign(args)]);
  const success = results.find(result => result.ok);
  const refused = results.find(result => !result.ok);
  assert.ok(success && refused);
  assert.ok(refused.checks.some(check => check.code === 'destination-exists'));
  const id = readJson(accept).id.slice(0, 8);
  assert.deepEqual(fs.readdirSync(outDir), [id]);
  const dir = join(outDir, id);
  assert.deepEqual(fs.readdirSync(dir).sort(), expectedFiles);
  assert.deepEqual(success, readJson(join(dir, 'result.json')));
});

test('an existing empty destination is also refused', t => {
  const out = join(sandbox(t), 'out');
  const dir = join(out, readJson(accept).id.slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  assert.throws(() => execFileSync(process.execPath, [cli, 'run', '--design', accept, '--profile', sender,
    '--tools', tools, '--out', out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
  error => error.status === 1 && error.stdout.includes('destination-exists'));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('curved ACCEPT publishes checked programs with the name on the top arc', t => {
  const root = sandbox(t);
  // Verify the new library changes only the small bit's id and diameter.
  const library = edit(root, curvedTools, 'curved-tools.json', actual => {
    const expected = readJson(tools);
    const bit = expected.find(tool => tool.id === 'flat-2');
    bit.id = 'flat-1.5';
    bit.diameterMm = 1.5;
    assert.deepEqual(actual, expected);
  });
  const { dir, result } = run(join(root, 'out'), { design: curved, library });
  const names = ['1-flat-1.5.nc', '2-flat-6.35.nc'];
  assert.equal(result.ok, true);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...names, 'preview.svg', 'result.json']);
  assert.match(nc(dir, 'preview.svg').toString(), /<svg\b/);
  assert.deepEqual(result.files.map(file => file.name), names);
  assert.deepEqual(result.layers, [
    { id: 'name', uses: [{ file: 1, toolId: 'flat-1.5', role: 'cut' }] },
    { id: 'cutout', uses: [{ file: 2, toolId: 'flat-6.35', role: 'cut' }] }
  ]);
  assert.equal(result.toolpaths.length, 2);
  for (const [i, file] of result.files.entries()) {
    const text = nc(dir, file.name).toString();
    const checked = checkProgram(text, loadProfile(sender), { clearance: { min: 3, max: 15 }, minZ: minZ[i] });
    assert.ok(checked.ok, JSON.stringify(checked));
    assert.ok(body(text).every(line => !/\b(?:S[\d.+-]|M[35]\b)/.test(line)));
    const toolpath = result.toolpaths[i];
    assert.equal(toolpath.file, i + 1);
    assert.equal(Math.min(...toolpath.moves.flatMap(move => move.points.map(point => point[2]))), minZ[i]);
  }
  const cuts = result.toolpaths[0].moves.filter(move => move.kind === 'cut').flatMap(move => move.points);
  assert.ok(cuts.length > 0);
  for (const [x, y] of cuts) {
    const radius = Math.hypot(x, y);
    assert.ok(radius >= 33 && radius <= 45 && y > 30, `name cut point: ${x}, ${y}`);
  }
});

for (const [label, library, code] of [
  ['2 mm', tools, 'feature-narrower-than-tool'],
  ['3.175 mm', originalTools, 'feature-narrower-than-tool']
]) {
  test(`curved ACCEPT refuses the ${label} bit on the name with ${code}`, t => {
    const { dir, result } = run(join(sandbox(t), 'out'), { design: curved, library, refused: true });
    assert.equal(result.ok, false);
    assert.ok(result.checks.some(check => check.code === code && check.layer === 'name' && check.severity === 'error'));
    assert.deepEqual(fs.readdirSync(dir), ['result.json']);
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
  });
}

// Frozen documents from carveburn-shop d3efe9e, generated by design-coaster.ts.
const layoutFixtures = {
  ring: 'aa7c375605cc79e937e0975228a365a21d11f48d3986b946af774226180f0c82',
  side: '8c5076b96ec473cbeebfac938e81fbc890f5a7063985933898be7dfff9cd1236',
  monogram: 'c291e85b5df1012567561dcca33ffb2ce83fd358e12c9bec412469b8e580d418',
  arched: '1b534f650ca9a08c317d96cf07cfa18ab13b1a32730135c059b8feb12a2ff697'
};
const sixteenthTools = join(fixtures, 'tools-1-16in-test.json');
const fineTools = join(fixtures, 'tools-fine-test.json');

for (const [layout, libraryPath, toolId, diameterMm, refusalCode] of [
  ['monogram', originalTools, 'flat-3.175', 3.175],
  ['arched', sixteenthTools, 'flat-1-16in', 1.5875],
  ['arched', tools, 'flat-2', 2],
  ['arched', originalTools, 'flat-3.175', 3.175, 'feature-narrower-than-tool'],
  ['ring', fineTools, 'flat-1.2', 1.2],
  ['ring', sixteenthTools, 'flat-1-16in', 1.5875, 'feature-narrower-than-tool'],
  ['side', fineTools, 'flat-1.2', 1.2],
  ['side', sixteenthTools, 'flat-1-16in', 1.5875]
]) {
  test(`layout ${layout} with ${toolId}: ${refusalCode || 'publishes checked programs at the letters'}`, t => {
    const root = sandbox(t);
    // Exercise the exact synthetic library; pin the two new variants to the
    // existing curved library apart from the specified small-bit changes.
    const library = edit(root, libraryPath, 'tools.json', actual => {
      if (libraryPath === sixteenthTools || libraryPath === fineTools) {
        const expected = readJson(curvedTools);
        const bit = expected.find(tool => tool.id === 'flat-1.5');
        bit.id = toolId;
        bit.diameterMm = diameterMm;
        if (libraryPath === fineTools) bit.materials.maple.stepdownMm = 0.5;
        assert.deepEqual(actual, expected);
      }
    });
    const design = join(fixtures, `accept-${layout}-0.1.json`);
    assert.equal(sha(fs.readFileSync(design)), layoutFixtures[layout]);
    const { dir, result } = run(join(root, 'out'), { design, library, refused: Boolean(refusalCode) });
    if (refusalCode) {
      assert.equal(result.ok, false);
      assert.ok(result.checks.some(check => check.code === refusalCode &&
        check.layer === 'name' && check.severity === 'error'), JSON.stringify(result.checks));
      assert.deepEqual(fs.readdirSync(dir), ['result.json']);
      assert.deepEqual(result.files, []);
      assert.deepEqual(result.toolpaths, []);
      return;
    }

    const names = [`1-${toolId}.nc`, '2-flat-6.35.nc'];
    assert.equal(result.ok, true);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...names, 'preview.svg', 'result.json']);
    assert.match(nc(dir, 'preview.svg').toString(), /<svg\b/);
    assert.deepEqual(result.files.map(file => file.name), names);
    assert.deepEqual(result.layers, [
      { id: 'name', uses: [{ file: 1, toolId, role: 'cut' }] },
      { id: 'cutout', uses: [{ file: 2, toolId: 'flat-6.35', role: 'cut' }] }
    ]);
    assert.deepEqual(result.checks.map(check => [check.code, check.severity, check.layer]),
      [['inside-corner-tighter-than-tool', 'warning', 'name']]);
    const doc = readJson(design);
    const nameLayer = doc.layers.find(layer => layer.id === 'name');
    const profile = loadProfile(sender);
    const depths = [-nameLayer.depthMm, -(doc.blank.thicknessMm + profile.breakthroughMm)];
    assert.equal(result.toolpaths.length, 2);
    for (const [i, file] of result.files.entries()) {
      const text = nc(dir, file.name).toString();
      const checked = checkProgram(text, profile, { clearance: { min: 3, max: 15 }, minZ: depths[i] });
      assert.ok(checked.ok, JSON.stringify(checked));
      assert.ok(body(text).every(line => !/\b(?:S[\d.+-]|M[35]\b)/.test(line)));
      const toolpath = result.toolpaths[i];
      assert.equal(toolpath.file, i + 1);
      assert.equal(Math.min(...toolpath.moves.flatMap(move => move.points.map(point => point[2]))), depths[i]);
    }
    // Former collapsed-centre refusals must now clear reachable material,
    // including at final written depth, without crossing any outline/hole.
    if ((layout === 'arched' && toolId === 'flat-2') ||
        (layout === 'side' && toolId === 'flat-1-16in')) {
      const { minDistanceToPolygonEdge } = require('./helpers');
      const segments = result.toolpaths[0].moves.filter(m => m.kind === 'cut').flatMap(m =>
        m.points.slice(1).flatMap((p, i) => p[2] === depths[0] && m.points[i][2] === depths[0] ?
          [[m.points[i], p].map(([x, y]) => ({ x, y }))] : []));
      assert.ok(segments.length);
      for (const contour of nameLayer.geometry)
        assert.ok(minDistanceToPolygonEdge(segments, contour.points) >= diameterMm / 2 - .01);
    }
    const points = nameLayer.geometry.flatMap(contour => contour.points);
    const radius = diameterMm / 2;
    const bounds = [0, 1].map(axis => ({
      min: Math.min(...points.map(point => point[axis])) - radius,
      max: Math.max(...points.map(point => point[axis])) + radius
    }));
    const cuts = result.toolpaths[0].moves.filter(move => move.kind === 'cut').flatMap(move => move.points);
    assert.ok(cuts.length > 0);
    for (const point of cuts) {
      for (const [axis, bound] of bounds.entries()) {
        assert.ok(point[axis] >= bound.min && point[axis] <= bound.max,
          `${layout} name cut point ${point} outside axis ${axis} bounds ${JSON.stringify(bound)}`);
      }
    }
  });
}
