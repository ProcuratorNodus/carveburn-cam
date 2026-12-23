// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { loadTools } = require('../src/profile');
const { cutterGeometry } = require('../src/cutters');
const { runDesign } = require('../src/job');
const { cutter } = require('./support/cutter-data');
const { bowlTool, circle, designFor, runBowl } = require('./support/bowl-data');
const fixtures = path.join(__dirname, 'fixtures');

function workspace(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'ava-short-shank-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function install(tool, holderDiameterMm) {
  tool.usableReachMm = tool.cutLengthMm;
  tool.envelope = { pilot: false, bearing: false,
    shank: { diameterMm: tool.shankDiameterMm ?? 2, bottomMm: tool.cutLengthMm, topMm: tool.cutLengthMm },
    holder: { diameterMm: holderDiameterMm, bottomMm: tool.cutLengthMm, topMm: tool.cutLengthMm + 10 } };
  return tool;
}
for (const kind of ['bowl', 'roundover']) {
  test(`${kind}: zero exposed shank loads and holder starts exactly at cutting length`, t => {
    const tool = install(cutter(kind), 30);
    const file = path.join(workspace(t), 'tools.json');
    fs.writeFileSync(file, JSON.stringify([tool]));
    assert.deepEqual(loadTools(file), [tool]);
    const g = cutterGeometry(tool);
    assert.equal(g.envelopeRadiusAtHeight(tool.cutLengthMm), 15);
    assert.equal(g.envelopeRadiusAtHeight(tool.cutLengthMm - 0.001), g.maxRadiusMm);
    for (const change of [
      x => { x.envelope.shank.topMm -= 0.001; x.envelope.holder.bottomMm -= 0.001; },
      x => { x.envelope.holder.topMm = x.envelope.holder.bottomMm; },
      x => { x.usableReachMm += 0.001; }
    ]) {
      const bad = structuredClone(tool); change(bad);
      fs.writeFileSync(file, JSON.stringify([bad]));
      assert.throws(() => loadTools(file), { code: 'tool-geometry-incomplete' });
    }
  });
}

async function run(t, kind, state, version = '0.2') {
  const root = workspace(t);
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = version;
  if (version === '0.2') doc.blank = { shape: 'rect', widthMm: 80, heightMm: 80, thicknessMm: 25, material: 'maple', origin: 'center' };
  const tool = install({ id: 'ava-' + kind, kind, diameterMm: 4, cutLengthMm: 2,
    ...(kind === 'v' ? { angleDeg: 90, tipDiameterMm: 0 } : {}),
    model: { id: 'ava-' + kind, version: '1', source: 'Synthetic Ava drawing' },
    materials: { maple: { feed: 500, plunge: 100, stepdownMm: 1, stepover: 0.3 } }
  }, state === 'collision' ? 30 : 2);
  if (state === 'negative') {
    tool.envelope.shank.topMm -= 0.001;
    tool.envelope.holder.bottomMm -= 0.001;
  }
  if (state === 'zero-holder') tool.envelope.holder.topMm = tool.envelope.holder.bottomMm;
  const depthMm = state === 'reach' ? 2.1 : 2;
  // A full-depth pocket leaves a wall at x/y = +/-10. The wide holder
  // intersects it at stock top; the slender holder fits the cleared sweep.
  doc.layers = [{ id: 'ava', operation: 'pocket', tool: { kind, diameterMm: 4,
    ...(kind === 'v' ? { angleDeg: 90 } : {}) }, depthMm,
    geometry: [{ closed: true, points: [[-10,-10],[10,-10],[10,10],[-10,10]] }] }];
  fs.writeFileSync(path.join(root, 'design.json'), JSON.stringify(doc));
  fs.writeFileSync(path.join(root, 'tools.json'), JSON.stringify([tool]));
  const result = await runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
  const nc = fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.nc'));
  if (state === 'clear') {
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.ok(result.files.length > 0);
    assert.ok(nc.length > 0);
    const points = result.toolpaths.flatMap(p => p.moves.filter(m => m.kind === 'cut').flatMap(m => m.points));
    assert.ok(points.some(p => p[2] === -2), 'emitted cut reaches the holder contact plane');
  } else {
    const code = { collision: 'tool-envelope-collision', negative: 'tool-geometry-incomplete', 'zero-holder': 'tool-geometry-incomplete', reach: 'tool-reach-insufficient' }[state];
    assert.equal(result.ok, false);
    assert.ok(result.checks.some(c => c.code === code), JSON.stringify(result.checks));
    if (state === 'collision') assert.ok(!result.checks.some(c => c.code === 'tool-geometry-incomplete'), JSON.stringify(result.checks));
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
    assert.deepEqual(nc, []);
  }
}
for (const kind of ['flat', 'ball', 'v', 'drill']) {
  for (const state of ['clear', 'collision', 'negative', 'zero-holder', 'reach']) {
    test(`${kind}: zero exposed shank pocket ${state}`, t => run(t, kind, state));
  }
}

// Cutting to -12.7 puts the installed holder's face exactly on the stock top;
// on the wall track a 30 mm holder reaches 8.65 mm past the 60 mm rim.
for (const [name, holderDiameterMm, depthMm, change] of [
  ['zero exposed shank refuses a holder over the rim', 30, 12.7],
  ['exposed shank refuses a holder over the rim', 30, 12.7, t => { t.cutLengthMm = 10; t.envelope.shank.bottomMm = 10; }],
  ['a slightly wider holder than the bit still meets the rim', 12.8, 12.7],
  ['a holder no wider than the bit publishes', 12, 12.7],
  ['a shallower cut lifts the holder off the stock and publishes', 30, 12.6]
]) {
  test(`bowl at full reach: ${name}`, async t => {
    const tool = bowlTool(x => { x.cutLengthMm = 12.7; install(x, holderDiameterMm); change?.(x); });
    const { result, dir } = await runBowl(t, designFor(circle(30), { depthMm }), [tool]);
    const nc = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.nc')) : [];
    if (name.endsWith('publishes')) {
      assert.equal(result.ok, true, JSON.stringify(result.checks));
      assert.equal(nc.length, 1);
      const cuts = result.toolpaths.flatMap(p => p.moves.filter(m => m.kind === 'cut').flatMap(m => m.points));
      assert.equal(Math.min(...cuts.map(p => p[2])), -depthMm);
      return;
    }
    assert.equal(result.ok, false);
    assert.deepEqual(result.checks.filter(c => c.severity === 'error').map(c => [c.code, c.layer, c.message]),
      [['tool-envelope-collision', 'bowl', `Tool ${tool.id} non-cutting envelope hits surviving stock at depth 0.0000 mm`]]);
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
    assert.deepEqual(nc, []);
  });
}

for (const state of ['clear', 'collision', 'negative', 'zero-holder']) {
  test(`0.1 flat: zero exposed shank pocket ${state}`, t => run(t, 'flat', state, '0.1'));
}
