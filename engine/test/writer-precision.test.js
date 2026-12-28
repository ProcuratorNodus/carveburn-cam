// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { cutter } = require('./support/cutter-data');
const { holdingDesign, holdingTools, holdingProfile, runHolding } = require('./support/holding-data');

async function edge(t, minimum, ceiling, recipeClearance) {
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/accept-0.1.json')));
  doc.version = '0.2';
  const points = [[-25,-20],[25,-20],[25,20],[-25,20]];
  doc.blank = { shape: 'outline', outline: { closed: true, points }, thicknessMm: 25, material: 'maple', origin: 'center' };
  doc.holding = { mode: 'precut-jig', fixtureRequirement: 'synthetic-ava', edgeLayerId: 'edge' };
  doc.layers = [{ id: 'edge', operation: 'edge-roundover', retainedSide: 'inside',
    tool: { kind: 'roundover', radiusMm: 4, tipDiameterMm: 2, datum: { kind: 'radius-bottom', tipBelowDatumMm: 1 } },
    geometry: [{ closed: true, points }] }];
  const tool = cutter('roundover');
  tool.materials.maple.clearanceMm = recipeClearance;
  const profile = holdingProfile();
  profile.clearanceMm = { aboveStockMm: minimum, ceilingAboveSpoilboardMm: ceiling };
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-writer-precision-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const result = await runDesign({ designPath: write('design.json', doc), toolsPath: write('tools.json', [tool]),
    profilePath: write('profile.json', profile), outDir: path.join(root, 'out') });
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  return { result, dir, programs: result.files.map(f => fs.readFileSync(path.join(dir, f.name), 'utf8')) };
}
function namedRefusal(out, minimum, ceiling, cause = 'profile') {
  assert.equal(out.result.ok, false);
  assert.deepEqual(out.result.files, []);
  assert.deepEqual(fs.readdirSync(out.dir), ['result.json']);
  const expected = cause === 'recipe'
    ? `The bit's recipe clearance ${minimum} mm and ceiling ${ceiling} mm above stock top leave no height on the 4-decimal grid (0.0001 mm)`
    : `The profile's safe height window (minimum ${minimum} mm and ceiling ${ceiling} mm above stock top) leaves no height on the 4-decimal grid (0.0001 mm)`;
  const checks = out.result.checks.filter(c => c.code === 'program-unsafe');
  assert.ok(checks.length > 0, JSON.stringify(out.result.checks));
  for (const check of checks) assert.equal(check.message, expected);
}

test('roundover recipe clearance 12.70004 is written as Z12.7001', async t => {
  const out = await edge(t, 3, 63.5, 12.70004);
  assert.equal(out.result.ok, true, JSON.stringify(out.result.checks));
  const heights = [...out.programs[0].matchAll(/^G0 Z([\d.]+)$/gm)].map(m => m[1]);
  assert.ok(heights.length > 1);
  assert.deepEqual([...new Set(heights)], ['12.7001']);
});

test('a roundover minimum and ceiling with no 4-decimal grid height is refused by name', async t => {
  namedRefusal(await edge(t, 12.70001, 37.70009, 3), 12.70001, 12.70009);
});

test('a roundover recipe and ceiling with no 4-decimal grid height is refused by name', async t => {
  namedRefusal(await edge(t, 3, 37.70009, 12.70004), 12.70004, 12.70009, 'recipe');
});

test('an exact non-grid roundover recipe at the ceiling is refused by name', async t => {
  namedRefusal(await edge(t, 3, 37.70004, 12.70004), 12.70004, 12.70004, 'recipe');
});

test('a recipe equal to the profile minimum names the profile safe height window', async t => {
  namedRefusal(await edge(t, 12.70004, 37.70009, 12.70004), 12.70004, 12.70009);
});

test('a roundover recipe above the exact ceiling keeps its recipe refusal', async t => {
  const out = await edge(t, 3, 37.7000399, 12.70004);
  assert.equal(out.result.ok, false);
  assert.ok(out.result.checks.some(c => c.code === 'tool-recipe-incomplete'));
  assert.deepEqual(fs.readdirSync(out.dir), ['result.json']);
});

test('rounding a roundover recipe up to the exact ceiling publishes', async t => {
  const out = await edge(t, 3, 37.7001, 12.70004);
  assert.equal(out.result.ok, true, JSON.stringify(out.result.checks));
  assert.match(out.programs[0], /^G0 Z12\.7001$/m);
});

test('holding writers refuse a window with no 4-decimal grid height before publication', async t => {
  const doc = holdingDesign(), profile = holdingProfile();
  // The exact job ceiling is 12.70009 above stock top.
  profile.clearanceMm = { aboveStockMm: 12.70001, ceilingAboveSpoilboardMm: 38.10009 };
  const out = await runHolding(t, doc, holdingTools(), profile);
  namedRefusal(out, 12.70001, 12.70009);
  for (const layer of ['channel', 'edge', 'release']) {
    assert.ok(out.result.checks.some(c => c.layer === layer && /4-decimal/.test(c.message)), JSON.stringify(out.result.checks));
  }
});

// SHA-256 of the complete programs recorded at 895e1b5 by safe-z.test.js's
// non-grid minimum case. Preserve bytes for each writer and adapted body.
test('published Ava holding programs retain their 895e1b5 golden bytes', async t => {
  const profile = holdingProfile();
  profile.clearanceMm = { aboveStockMm: 12.70000004, ceilingAboveSpoilboardMm: 63.5 };
  const out = await runHolding(t, holdingDesign(), holdingTools(), profile);
  assert.equal(out.result.ok, true, JSON.stringify(out.result.checks));
  const goldens = [
    ['adapted bowl', '1b710707e60571d00cf68677731902e01feb82b23027ca791a1d18d823e42d46'],
    ['adapted V-carve', '6bbcdc10b3b5cf81d62be49000c1a6a748fbbe6ca7ba0d6bddb1cfaa5dcdb9c8'],
    ['holding channel', 'b2e9a3beb09a477b96d3d344d7e6f9a71139607a634dd847033613795dafafe9'],
    ['roundover', '89439a794ad0f37b6f3f0154a5b41d8535429155a69613b6c6a3bfb8f6974041'],
    ['holding release', 'f2b03f2234403f5aec42267781b6f0e5697691659d0f62c1fd0c197064ab8d08']
  ];
  assert.equal(out.programs.length, goldens.length);
  for (const [i, [name, hash]] of goldens.entries()) await t.test(name, () => {
    assert.equal(require('node:crypto').createHash('sha256').update(out.programs[i]).digest('hex'), hash);
  });
});
