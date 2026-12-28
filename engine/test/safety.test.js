// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { loadProfile, checkProgram } = require('../src/profile');
const { assembleProgram } = require('../src/gcode');
const { runDesign } = require('../src/job');

const fixtures = join(__dirname, 'fixtures');
const accept = join(fixtures, 'accept-0.1.json');
const sender = join(fixtures, 'profile-test.json');
const tools = join(fixtures, 'tools-accept-test.json');
const readJson = path => JSON.parse(fs.readFileSync(path, 'utf8'));
const P = readJson(sender);

function sandbox(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'cb-safety-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, name, value) {
  const path = join(root, name);
  fs.writeFileSync(path, JSON.stringify(value));
  return path;
}

function profileWith(root, change) {
  const profile = structuredClone(P);
  change(profile);
  return write(root, 'profile.json', profile);
}

const engrave = depthMm => ({
  id: 'line', operation: 'engrave', tool: { kind: 'flat', diameterMm: 2 }, depthMm,
  geometry: [{ closed: false, points: [[0, 0], [3, 0], [3, 4]] }]
});

function designWith(root, layers) {
  const doc = readJson(accept);
  doc.layers = layers;
  delete doc.render;
  return write(root, 'design.json', doc);
}

async function run(root, { design = accept, profile = sender, library = tools } = {}) {
  const out = join(root, 'out');
  const result = await runDesign({ designPath: design, profilePath: profile, toolsPath: library, outDir: out });
  const dir = join(out, readJson(design).id.slice(0, 8));
  return { result, dir, files: fs.readdirSync(dir).sort() };
}

function zWords(dir, name) {
  return [...fs.readFileSync(join(dir, name), 'utf8').matchAll(/Z(-?[\d.]+)/g)].map(match => Number(match[1]));
}

test('R-01: the frozen Ava cutout with the 18 mm flat-6.35 gives no program', async t => {
  const root = sandbox(t);
  const library = readJson(tools);
  library[0].cutLengthMm = 18;
  const { result, files } = await run(root, { library: write(root, 'short.json', library) });
  assert.equal(result.ok, false);
  const reach = result.checks.filter(check => check.code === 'depth-beyond-tool-reach');
  assert.deepEqual(reach.map(check => check.layer), ['cutout']);
  assert.deepEqual(files, ['result.json']);
});

test('R-01: a synthetic bit long enough for depth plus breakthrough succeeds', async t => {
  const root = sandbox(t);
  const library = readJson(tools);
  library[0].cutLengthMm = 19.55;
  const { result, files } = await run(root, { library: write(root, 'long.json', library) });
  assert.equal(result.ok, true);
  assert.ok(files.includes('2-flat-6.35.nc'));
});

test('R-01: a blind layer deeper than the cutting length is refused too', async t => {
  const root = sandbox(t);
  const library = readJson(tools);
  library[1].cutLengthMm = 4;
  const { result, files } = await run(root, {
    design: designWith(root, [engrave(4.5)]), library: write(root, 'short.json', library)
  });
  assert.ok(result.checks.some(check => check.code === 'depth-beyond-tool-reach' && check.layer === 'line'));
  assert.deepEqual(files, ['result.json']);
});

test('R-02: loadProfile refuses extra words the checker does not model, naming the word', t => {
  const root = sandbox(t);
  for (const word of ['G10', 'G93', 'M4', 'g10', 'G04.5', 'M3', 'G91', 'S']) {
    const file = profileWith(root, profile => { profile.post.extraWords = ['G4', word]; });
    assert.throws(() => loadProfile(file), new RegExp('post\\.extraWords\\.1.*' + word.replace('.', '\\.')), word);
  }
  for (const mode of ['sender', 'program']) {
    const file = profileWith(root, profile => {
      profile.spindle = mode === 'sender' ? { mode } : { mode, rpm: 18000 };
      profile.post.extraWords = ['M4'];
    });
    assert.throws(() => loadProfile(file), /M4/, mode);
  }
});

test('R-02: the safe extra words load, in any case and with leading zeroes', t => {
  const root = sandbox(t);
  const words = ['G4', 'g04', 'M7', 'M8', 'm9', 'M07'];
  const file = profileWith(root, profile => { profile.post.extraWords = words; });
  assert.deepEqual(loadProfile(file).post.extraWords, words);
});

test('R-02: an assembled start snippet using a listed safe word passes the checker', t => {
  const post = { ...P.post, startGcode: 'G90 G94 G17 G54\nM8\nG4 P1', endGcode: 'M9\nM30', extraWords: ['G4', 'M8', 'M9'] };
  const profile = { ...P, post };
  const text = assembleProgram(['G0 Z5\nG1 Z-1 F300\nG0 Z5\n'], post, '2026-12-18');
  assert.deepEqual(checkProgram(text, profile, { clearance: { min: 3, max: 15 }, minZ: -1 }), { ok: true, errors: [] });
});

test('R-02: the checker itself ignores an unsafe extra word placed in the profile object', () => {
  for (const word of ['G10', 'G93', 'M4']) {
    const profile = { ...P, post: { ...P.post, extraWords: ['G4', word] } };
    const result = checkProgram('G21\nG90 G94 G17 G54\n' + word + '\nG0 Z5\nM30\n', profile, { clearance: { min: 3, max: 15 }, minZ: -3 });
    assert.equal(result.ok, false, word);
  }
});

test('R-03: M30 in the start snippet gives program-unsafe and result.json only', async t => {
  const root = sandbox(t);
  const profile = profileWith(root, p => { p.post.startGcode += '\nM30'; });
  const { result, files } = await run(root, { design: designWith(root, [engrave(1)]), profile });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(check => check.code === 'program-unsafe' && /after program end/.test(check.message)));
  assert.deepEqual(files, ['result.json']);
});

test('R-03: the checker refuses any block after M2 or M30, and a program that never ends', () => {
  const pre = 'G21\nG90 G94 G17 G54\n';
  for (const end of ['M2', 'M30']) {
    const result = checkProgram(pre + 'G0 Z5\n' + end + '\nG0 Z6\n', P, { clearance: { min: 3, max: 15 }, minZ: -3 });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => /^Line 5:.*after program end/.test(error)), result.errors.join('|'));
    assert.equal(checkProgram(pre + 'G0 Z5\n' + end + '\n; done\n(bye)\n\n', P, { clearance: { min: 3, max: 15 }, minZ: -3 }).ok, true);
  }
  const open = checkProgram(pre + 'G0 Z5\n', P, { clearance: { min: 3, max: 15 }, minZ: -3 });
  assert.equal(open.ok, false);
  assert.ok(open.errors.some(error => /^Line \d+:.*M2 or M30/.test(error)));
});

test('R-07: depths of 1.23456 and 1.23454 mm both publish with 4-decimal Z words', async t => {
  for (const [depth, expected] of [[1.23456, -1.2346], [1.23454, -1.2345]]) {
    const root = sandbox(t);
    const { result, dir, files } = await run(root, { design: designWith(root, [engrave(depth)]) });
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.deepEqual(files, ['1-flat-2.nc', 'preview.svg', 'result.json']);
    const cuts = zWords(dir, '1-flat-2.nc').filter(z => z < 0);
    assert.ok(cuts.length > 0);
    assert.equal(Math.min(...cuts), expected);
    assert.ok(Math.abs(expected - -depth) <= 0.00005 + 1e-12);
  }
});

test('R-07: an unrounded stepdown reaches the checker as the rounded value', async t => {
  const root = sandbox(t);
  const library = readJson(tools);
  library[1].materials.maple.stepdownMm = 0.33333333;
  const { result } = await run(root, {
    design: designWith(root, [engrave(1.00004)]), library: write(root, 'step.json', library)
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

test('R-08: loadProfile refuses a negative or non-finite breakthrough and allows zero', t => {
  const root = sandbox(t);
  for (const value of [-1, -0.0001]) {
    const file = profileWith(root, profile => { profile.breakthroughMm = value; });
    assert.throws(() => loadProfile(file), /breakthroughMm/, String(value));
  }
  fs.writeFileSync(join(root, 'inf.json'), fs.readFileSync(sender, 'utf8').replace('"breakthroughMm": 0.5', '"breakthroughMm": 1e999'));
  assert.throws(() => loadProfile(join(root, 'inf.json')), /breakthroughMm/);
  const zero = profileWith(root, profile => { profile.breakthroughMm = 0; });
  assert.equal(loadProfile(zero).breakthroughMm, 0);
});

test('R-08: a negative breakthrough in a job publishes only a refusal', async t => {
  const root = sandbox(t);
  const profile = profileWith(root, p => { p.breakthroughMm = -1; });
  const { result, files } = await run(root, { profile });
  assert.equal(result.ok, false);
  assert.deepEqual(files, ['result.json']);
});
