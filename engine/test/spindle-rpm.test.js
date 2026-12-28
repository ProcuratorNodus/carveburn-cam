// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const test = require('node:test');
const { validateProfile, checkProgram } = require('../src/profile');
const { runDesign } = require('../src/job');
const bowl = require('./support/bowl-data');

const fixtures = path.join(__dirname, 'fixtures');
const read = name => JSON.parse(fs.readFileSync(path.join(fixtures, name), 'utf8'));
function recipeProfile() {
  return { ...read('profile-test.json'),
    spindle: { mode: 'recipe', minRpm: 8000, maxRpm: 21000, spinUpSec: 2 } };
}
function library() {
  const tools = read('tools-accept-test.json');
  for (const tool of tools) tool.materials.maple.rpm = tool.id === 'flat-2' ? 11000 : 15000;
  return tools;
}
async function run(t, { profile = recipeProfile(), tools = library(), doc = read('accept-0.1.json') } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-spindle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const file = path.join(root, name + '.json');
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const result = await runDesign({ designPath: write('design', doc), profilePath: write('profile', profile),
    toolsPath: write('tools', tools), outDir: path.join(root, 'out') });
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')), result);
  return { result, dir, programs: result.files.map(f => fs.readFileSync(path.join(dir, f.name), 'utf8')) };
}
function refused(value, code, pattern) {
  assert.equal(value.result.ok, false);
  assert.ok(value.result.checks.some(c => c.code === code && pattern.test(c.message)), JSON.stringify(value.result.checks));
  assert.deepEqual(value.result.files, []);
  assert.deepEqual(value.result.toolpaths, []);
  assert.deepEqual(fs.readdirSync(value.dir), ['result.json']);
}

test('recipe profile requires a positive inclusive spindle range and accepts a positive spin-up', () => {
  for (const spinUpSec of [0.5, 2]) {
    const profile = recipeProfile();
    profile.spindle.spinUpSec = spinUpSec;
    assert.equal(validateProfile(profile), profile);
  }
  const exact = recipeProfile();
  exact.spindle.maxRpm = exact.spindle.minRpm;
  assert.equal(validateProfile(exact), exact);
});
for (const field of ['minRpm', 'maxRpm']) {
  for (const value of [undefined, null, '11000', NaN, Infinity, 0, -1]) {
    test(`recipe profile refuses spindle.${field}=${String(value)}`, () => {
      const profile = recipeProfile();
      profile.spindle[field] = value;
      assert.throws(() => validateProfile(profile), new RegExp('spindle\\.' + field));
    });
  }
}
test('recipe profile refuses reversed range and invalid spin-up', () => {
  const profile = recipeProfile();
  profile.spindle.maxRpm = 7000;
  assert.throws(() => validateProfile(profile), /spindle\.maxRpm/);
  for (const spinUpSec of [null, '2', -1, -0, Infinity]) {
    const profile = recipeProfile();
    profile.spindle.spinUpSec = spinUpSec;
    assert.throws(() => validateProfile(profile), /spindle\.spinUpSec/);
  }
});

test('two bits publish their own recipe RPM, dwell, final stop and result RPM', async t => {
  const value = await run(t);
  assert.equal(value.result.ok, true, JSON.stringify(value.result.checks));
  assert.deepEqual(value.result.files.map(f => [f.tool.id, f.rpm]), [['flat-2', 11000], ['flat-6.35', 15000]]);
  for (const [i, text] of value.programs.entries()) {
    const rpm = value.result.files[i].rpm;
    assert.match(text, new RegExp('G90 G94 G17 G54\nM3 S' + rpm + '\nG4 P2\n'));
    assert.equal((text.match(/^M3 S/gm) ?? []).length, 1);
    assert.equal((text.match(/^G4 P/gm) ?? []).length, 1);
    assert.match(text, /M5\n\nM30$/);
    assert.ok(text.indexOf('M3 S') < text.search(/G1\b/));
    const bounds = { minZ: i === 0 ? -1.5 : -19.55, rpm, clearance: { min: 3, max: 15 } };
    assert.equal(checkProgram(text, recipeProfile(), bounds).ok, true);
    assert.equal(checkProgram(text, recipeProfile(), { ...bounds, rpm: value.result.files[1 - i].rpm }).ok, false);
  }
});
for (const rpm of [8000, 21000]) test(`recipe RPM at inclusive boundary ${rpm} publishes without clamping`, async t => {
  const tools = library();
  tools.forEach(tool => { tool.materials.maple.rpm = rpm; });
  const { result, programs } = await run(t, { tools });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.rpm), [rpm, rpm]);
  programs.forEach(text => assert.match(text, new RegExp('^M3 S' + rpm + '$', 'm')));
});
for (const rpm of [7999, 21001, undefined, null, '11000', 0, -1]) {
  test(`invalid recipe RPM ${String(rpm)} names the bit and refuses the entire job`, async t => {
    const tools = library();
    tools.find(tool => tool.id === 'flat-6.35').materials.maple.rpm = rpm;
    refused(await run(t, { tools }), 'tool-recipe-incomplete', /flat-6\.35.*rpm/i);
  });
}
test('unselected recipes need no RPM', async t => {
  const tools = library();
  tools.push({ ...read('tools-test.json')[1], id: 'ava-unused' });
  const { result } = await run(t, { tools });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});
for (const spinUpSec of [undefined, null, '2', 0, -1, NaN]) {
  test(`recipe profile refuses spindle.spinUpSec ${String(spinUpSec)}`, () => {
    const profile = recipeProfile();
    if (spinUpSec === undefined) delete profile.spindle.spinUpSec;
    else profile.spindle.spinUpSec = spinUpSec;
    assert.throws(() => validateProfile(profile), /spindle\.spinUpSec/);
  });
}
for (const rpm of [12000, 21001]) test(`form-tool recipe RPM ${rpm} uses the same range rule`, async t => {
  const tool = bowl.bowlTool();
  tool.materials.maple.rpm = rpm;
  const value = await run(t, { tools: [tool], doc: bowl.designFor([bowl.circle(20)], { depthMm: 4 }) });
  if (rpm > 21000) refused(value, 'tool-recipe-incomplete', /ava-bowl-12\.7.*rpm/i);
  else {
    assert.equal(value.result.ok, true, JSON.stringify(value.result.checks));
    assert.equal(value.result.files[0].rpm, rpm);
    assert.match(value.programs[0], /^M3 S12000$/m);
  }
});

const good = 'G21\nG90 G94 G17 G54\nM3 S11000\nG4 P2\nG0 Z3\nG1 F200 Z-1\nX1\nG0 Z3\nM5\nM30';
test('recipe checker accepts only the independently supplied file RPM', () => {
  assert.deepEqual(checkProgram(good, recipeProfile(), { clearance: { min: 3, max: 15 }, minZ: -1, rpm: 11000 }), { ok: true, errors: [] });
});
for (const [label, mutate] of [
  ['another in-range speed', s => s.replace('S11000', 'S15000')],
  ['missing M3', s => s.replace('M3 S11000', 'S11000')],
  ['M3 after the first cut', s => s.replace('M3 S11000\nG4 P2\n', '').replace('\nX1', '\nM3 S11000\nX1')],
  ['M3 without S', s => s.replace('M3 S11000', 'M3')],
  ['M5 before the first cut', s => s.replace('G1 F200', 'M5\nG1 F200')],
  ['M5 before a modal cut', s => s.replace('\nX1', '\nM5\nX1')],
  ['speed changed before a modal cut', s => s.replace('\nX1', '\nS15000\nX1')]
]) test(`recipe checker refuses ${label} with a line-numbered planned-RPM diagnostic`, () => {
  const checked = checkProgram(mutate(good), recipeProfile(), { clearance: { min: 3, max: 15 }, minZ: -1, rpm: 11000 });
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.some(e => /^Line \d+: Cut requires M3 at S11000$/.test(e)), checked.errors.join('\n'));
});
test('recipe checker refuses a file with no G4 dwell between M3 and the first cut', () => {
  const checked = checkProgram(good.replace('G4 P2\n', ''), recipeProfile(), { clearance: { min: 3, max: 15 }, minZ: -1, rpm: 11000 });
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.some(e => /^Line \d+: Cut requires G4 P2 after M3$/.test(e)), checked.errors.join('\n'));
});
for (const rpm of [undefined, null, '11000', NaN, Infinity, 0, 7999, 21001]) {
  test(`recipe checker refuses missing or invalid planned RPM ${String(rpm)}`, () => {
    const checked = checkProgram(good, recipeProfile(), { clearance: { min: 3, max: 15 }, minZ: -1, rpm });
    assert.equal(checked.ok, false);
    assert.ok(checked.errors.some(e => /planned rpm/i.test(e)), checked.errors.join('\n'));
  });
}

for (const mode of ['sender', 'program']) test(`${mode} programs remain byte-identical to the base goldens`, async t => {
  const profile = read(mode === 'sender' ? 'profile-test.json' : 'profile-program-test.json');
  // These legacy libraries deliberately have no RPM on their flat recipes.
  const value = await run(t, { profile, tools: read('tools-accept-test.json') });
  assert.equal(value.result.ok, true, JSON.stringify(value.result.checks));
  for (const [i, file] of value.result.files.entries()) {
    let golden = fs.readFileSync(path.join(__dirname, 'golden', file.name), 'utf8');
    if (mode === 'program') golden = golden.replace('G90 G94 G17 G54\n', 'G90 G94 G17 G54\nM3 S18000\nG4 P3\n')
      .replace('\nM30', 'M5\n\nM30');
    assert.equal(value.programs[i], golden);
    assert.equal(Object.hasOwn(file, 'rpm'), false, 'legacy result shape stays unchanged');
  }
});
