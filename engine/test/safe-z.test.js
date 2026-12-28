// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Safe Z per job: rapids clear the stock top (Z0) by a set height, and nothing
// goes above a ceiling set over the spoilboard, so the board's thickness comes
// off that ceiling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { validateProfile, checkProgram } = require('../src/profile');
const h = require('./support/bowl-data');
const { holdingDesign, holdingProfile, holdingTools, runHolding } = require('./support/holding-data');

const read = name => JSON.parse(fs.readFileSync(path.join(h.fixtures, name), 'utf8'));
const safeZ = { aboveStockMm: 12.7, ceilingAboveSpoilboardMm: 63.5 };
const flat = { id: 'ava-2', kind: 'flat', diameterMm: 2, cutLengthMm: 12,
  materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } } };

function engrave(thicknessMm) {
  const doc = read('accept-0.1.json');
  // The width differs from every thickness below, so a wrong field shows.
  doc.blank = { shape: 'rect', widthMm: 100, heightMm: 60, thicknessMm, material: 'maple', origin: 'center' };
  doc.layers = [{ id: 'name', operation: 'engrave', depthMm: 1, tool: { kind: 'flat', diameterMm: 2 },
    geometry: [{ closed: false, points: [[-40, -20], [40, 20]] }] }];
  return doc;
}

// `lift` adds a last program line, so the job's own checker judges that height.
async function run(t, doc, { tools = [flat], clearanceMm = safeZ, lift } = {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-safe-z-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = { ...read('profile-test.json'), clearanceMm };
  if (lift !== undefined) profile.post = { ...profile.post, endGcode: `G0 Z${lift}\nM30` };
  const write = (name, value) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  const result = await runDesign({ designPath: write('design.json', doc), toolsPath: write('tools.json', tools),
    profilePath: write('profile.json', profile), outDir: path.join(root, 'out'), stamp: '2000-01-01T00:00:00Z' });
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  return { result, dir, programs: result.files.map(f => fs.readFileSync(path.join(dir, f.name), 'utf8')) };
}

const errors = ({ result }) => result.checks.filter(c => c.severity === 'error').map(c => c.code);
const publishes = o => assert.equal(o.result.ok, true, JSON.stringify(o.result.checks));
function refuses({ result, dir }, code) {
  assert.equal(result.ok, false);
  assert.deepEqual([...new Set(errors({ result }))], [code], JSON.stringify(result.checks));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
}
// The heights of every rapid that moves in X or Y.
const travel = ({ result }) => [...new Set(result.toolpaths.flatMap(f => f.moves)
  .filter(m => m.kind === 'rapid')
  .flatMap(m => m.points.slice(1).flatMap((q, i) => {
    const p = m.points[i];
    return p[0] !== q[0] || p[1] !== q[1] ? [p[2], q[2]] : [];
  })))];

for (const [thicknessMm, ceiling, over, clearanceMm] of [
  [19.05, 44.45, 44.4501, safeZ],
  // A 2 in board leaves exactly the minimum: min = max.
  [50.8, 12.7, 12.7001, safeZ],
  // 50.8 - 38.1 is 12.699999999999996 in floating point; it is still min = max.
  [38.1, 12.7, 12.7001, { aboveStockMm: 12.7, ceilingAboveSpoilboardMm: 50.8 }]
]) {
  test(`a ${thicknessMm} mm board moves at Z12.7 under a ceiling of ${ceiling}`, async t => {
    const out = await run(t, engrave(thicknessMm), { clearanceMm, lift: ceiling });
    publishes(out);
    assert.deepEqual(travel(out), [12.7]);
    assert.match(out.programs[0], new RegExp(`\\nG0 Z${ceiling}\\nM30`));
  });

  test(`a program line at Z${over} on a ${thicknessMm} mm board is over that job's ceiling`, async t => {
    const out = await run(t, engrave(thicknessMm), { clearanceMm, lift: over });
    refuses(out, 'program-unsafe');
    assert.ok(out.result.checks.some(c => /clearance ceiling/.test(c.message)), JSON.stringify(out.result.checks));
  });
}

test('a board that leaves less than the minimum is refused by name, with the most the profile allows', async t => {
  const out = await run(t, engrave(53.34));
  refuses(out, 'stock-over-safe-z');
  assert.deepEqual(out.result.checks.filter(c => c.severity === 'error').map(c => c.message),
    ['Stock 53.34 mm thick leaves no safe Z; this machine profile allows at most 50.8 mm']);
});

const bowl = () => {
  const doc = h.designFor(h.circle(30));
  doc.blank.thicknessMm = 19.05;
  return doc;
};
const bowlTool = clearance => h.bowlTool(x => { x.materials.maple.clearanceMm = clearance; });

test('a form tool recipe clearance up to the job ceiling is its travel height', async t => {
  const out = await run(t, bowl(), { tools: [bowlTool(44.45)] });
  publishes(out);
  assert.deepEqual(travel(out), [44.45]);
});

test('a form tool recipe clearance over the job ceiling is refused', async t => {
  // 45 is under the 63.5 over the spoilboard, and over this board's 44.45.
  refuses(await run(t, bowl(), { tools: [bowlTool(45)] }), 'tool-recipe-incomplete');
});

test('a form tool on stock that is too thick names the stock, not its recipe', async t => {
  const doc = bowl();
  doc.blank.thicknessMm = 53.34;
  refuses(await run(t, doc, { tools: [bowlTool(2)] }), 'stock-over-safe-z');
});

// Every height is judged as written in decimal: nothing is rounded first, and
// an excess of less than a micrometre is still an excess.
test('a board 0.0000004 mm too thick for the ceiling is refused', async t => {
  const out = await run(t, engrave(50.8000004));
  refuses(out, 'stock-over-safe-z');
});

test('a park 0.0000004 mm over the ceiling is refused', async t => {
  const out = await run(t, engrave(19.0500004), { lift: 44.45 });
  refuses(out, 'program-unsafe');
  assert.ok(out.result.checks.some(c => /clearance ceiling/.test(c.message)), JSON.stringify(out.result.checks));
});

test('a park under a ceiling with more than six decimals publishes', async t => {
  const out = await run(t, engrave(19.05),
    { clearanceMm: { aboveStockMm: 12.7, ceilingAboveSpoilboardMm: 63.5000004 }, lift: 44.4500003 });
  publishes(out);
  assert.match(out.programs[0], /\nG0 Z44\.4500003\nM30/);
});

test('a board that with the minimum exactly meets the ceiling publishes', async t => {
  const out = await run(t, engrave(38.0999999),
    { clearanceMm: { aboveStockMm: 12.7000001, ceilingAboveSpoilboardMm: 50.8 } });
  publishes(out);
  assert.deepEqual(travel(out), [12.7000001]);
});

test('the most the profile allows is never stated higher than it is', async t => {
  const out = await run(t, engrave(38.1),
    { clearanceMm: { aboveStockMm: 12.70000001, ceilingAboveSpoilboardMm: 50.8 } });
  refuses(out, 'stock-over-safe-z');
  assert.match(out.result.checks.find(c => c.code === 'stock-over-safe-z').message, /at most 38\.0999 mm$/);
});

test('a form tool recipe clearance 0.0000004 mm over the ceiling is refused', async t => {
  const doc = bowl();
  doc.blank.thicknessMm = 19.0500004;
  refuses(await run(t, doc, { tools: [bowlTool(44.45)] }), 'tool-recipe-incomplete');
});

test('a form tool recipe clearance exactly at a ceiling with more than six decimals publishes', async t => {
  const out = await run(t, bowl(),
    { tools: [bowlTool(44.4500003)], clearanceMm: { aboveStockMm: 12.7, ceilingAboveSpoilboardMm: 63.5000004 } });
  publishes(out);
  assert.deepEqual(travel(out), [44.4500003]);
});

// The channel, roundover and release writers state 4 decimals.
test('a minimum with more than four decimals is written above it, not below', async t => {
  const profile = { ...holdingProfile(), clearanceMm: { aboveStockMm: 12.70000004, ceilingAboveSpoilboardMm: 63.5 } };
  const { result, programs } = await runHolding(t, holdingDesign(), holdingTools(), profile);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  for (const i of [2, 3, 4]) {
    assert.match(programs[i], /^G0 Z12\.7001$/m, result.files[i].name);
    assert.doesNotMatch(programs[i], /^G0 Z12\.7000$/m, result.files[i].name);
  }
});

test('the old clearance shape is refused by name', async t => {
  const message = 'clearanceMm is now {aboveStockMm, ceilingAboveSpoilboardMm}';
  for (const old of [{ min: 3, max: 15 }, { min: 'TODO-from-gSender' }, { ...safeZ, max: 15 }]) {
    assert.throws(() => validateProfile({ ...read('profile-test.json'), clearanceMm: old }), { message });
  }
  const out = await run(t, engrave(19.05), { clearanceMm: { min: 3, max: 15 } });
  assert.equal(out.result.ok, false);
  assert.ok(out.result.checks.some(c => c.code === 'field-invalid' && c.message === message),
    JSON.stringify(out.result.checks));
});

test('both clearance values are required, finite and positive', () => {
  for (const field of Object.keys(safeZ)) {
    for (const value of [undefined, '12', 0, -1, Infinity]) {
      assert.throws(() => validateProfile({ ...read('profile-test.json'), clearanceMm: { ...safeZ, [field]: value } }),
        { message: new RegExp(`clearanceMm\\.${field}`) }, `${field}=${value}`);
    }
  }
});

test('the program checker refuses when it is given no clearance pair', () => {
  const program = 'G21\nG90 G94 G17 G54\nG0 Z5\nM30\n';
  const profile = read('profile-test.json');
  assert.equal(checkProgram(program, profile, { minZ: -1, clearance: { min: 3, max: 15 } }).ok, true);
  for (const clearance of [undefined, { min: 3 }, { max: 15 }]) {
    assert.equal(checkProgram(program, profile, { minZ: -1, clearance }).ok, false);
  }
});
