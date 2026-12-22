// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readDesign } = require('../src/design');
const fixtures = path.join(__dirname, 'fixtures');
test('shop key tray 0.2 reads', () => {
  const result = readDesign(fs.readFileSync(path.join(fixtures, 'accept-key-tray-0.2.json'), 'utf8'));
  assert.deepEqual(result.checks, []);
  assert.equal(result.doc.version, '0.2');
});

for (const fixture of require('./fixtures/manifest.json')) {
  test('manifest verdict: ' + fixture.file, () => {
    const value = fs.readFileSync(path.join(fixtures, fixture.file), 'utf8');
    const result = readDesign(value);
    if (fixture.schema === 'accept') {
      assert.deepEqual(result.checks, []);
      assert.deepEqual(result.doc, JSON.parse(value));
    } else {
      assert.equal(result.doc, null);
      assert.ok(result.checks.some(c => c.code === fixture.code), JSON.stringify(result.checks));
    }
  });
}

const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { toolsFor } = require('./support/cutter-data');
const { holdingTools, holdingProfile } = require('./support/holding-data');
// Geometry/recipe admission is implemented; other engineRefusal codes await later units.
for (const fixture of require('./fixtures/manifest.json').filter(f => f.schema === 'accept')) {
  test('admission or unsupported intent prevents publication: ' + fixture.file, async t => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-v02-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const doc = JSON.parse(fs.readFileSync(path.join(fixtures, fixture.file)));
    const namedRefusal = ['fill-depth-insufficient', 'edge-inaccessible'].includes(fixture.engineRefusal);
    const profile = holdingProfile();
    const tools = namedRefusal ? holdingTools() : toolsFor(doc);
    if (namedRefusal) {
      profile.workMm.x = profile.workMm.y = 500;
      profile.jig.originMm = [250, 250];
      profile.jig.xyWindowMm = { minX: -200, maxX: 200, minY: -200, maxY: 200 };
      profile.fixtures[0].id = doc.holding.fixtureRequirement;
      Object.assign(tools[0], { diameterMm: 19.05, cornerRadiusMm: 6.35 });
      tools[0].materials.maple.stepover = 0.3;
      tools[3].diameterMm = 12.7;
      tools[3].cutLengthMm = 25;
    }
    const profilePath = path.join(root, 'profile.json');
    fs.writeFileSync(profilePath, JSON.stringify(profile));
    const owed = ['tool-geometry-incomplete', 'tool-recipe-incomplete'].includes(fixture.engineRefusal);
    if (fixture.engineRefusal === 'tool-geometry-incomplete') for (const tool of tools) delete tool.envelope;
    if (fixture.engineRefusal === 'tool-recipe-incomplete') for (const tool of tools) delete tool.materials.maple.plunge;
    const toolsPath = path.join(root, 'tools.json');
    fs.writeFileSync(toolsPath, JSON.stringify(tools));
    const result = await runDesign({ designPath: path.join(fixtures, fixture.file),
      toolsPath, profilePath, outDir: root });
    assert.equal(result.ok, false);
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
    if (namedRefusal) {
      assert.ok(result.checks.some(c => c.code === fixture.engineRefusal), JSON.stringify(result.checks));
      assert.ok(!result.checks.some(c => c.code === 'holding-unverified'), JSON.stringify(result.checks));
    } else if (owed) {
      for (const layer of doc.layers.filter(l => ['bowl', 'roundover'].includes(l.tool.kind))) {
        assert.deepEqual(result.checks.filter(c => c.layer === layer.id).map(c => c.code), [fixture.engineRefusal]);
      }
    } else if (fixture.file === 'accept-precut-jig-0.2.json') {
      // Fills/finish are admitted; this fixture still lacks its required jig.
      assert.deepEqual(result.checks.map(c => c.code), ['holding-unverified']);
    } else assert.ok(result.checks.some(c => c.code === 'holding-unverified'), JSON.stringify(result.checks));
    assert.ok(!fs.readdirSync(root, { recursive: true }).some(p => p.endsWith('.nc')));
  });
}

test('channel production still requires the named fixture before publication', async t => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-v02-part-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const toolsPath = path.join(root, 'tools.json');
    fs.writeFileSync(toolsPath, JSON.stringify(toolsFor(JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-key-tray-0.2.json'))))));
    const result = await runDesign({ designPath: path.join(fixtures, 'accept-key-tray-0.2.json'),
      toolsPath, profilePath: path.join(fixtures, 'profile-test.json'), outDir: root });
    assert.ok(result.checks.some(c => c.code === 'holding-unverified'), JSON.stringify(result.checks));
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.toolpaths, []);
    assert.ok(!fs.readdirSync(root, { recursive: true }).some(p => p.endsWith('.nc')));
});

test('strict version-specific fields at every extended level', () => {
  const tray = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-key-tray-0.2.json')));
  const mutations = [
    d => { d.extra = true; }, d => { d.layers[0].tool.flatWidthMm = 1; },
    d => { d.layers[0].tool.minDiameterMm = 1; }, d => { d.layers[7].tool.diameterMm = 1; },
    d => { d.layers[7].tool.datum.extra = true; }, d => { d.layers[7].depthMm = 1; },
    d => { d.layers[6].depthMm = 1; }, d => { d.holding.extra = true; },
    d => { d.finish.extra = true; }, d => { d.fills[0].kind = 'none'; }
  ];
  for (const change of mutations) {
    const doc = structuredClone(tray); change(doc);
    assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid'), change.toString());
  }
  const legacy = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  for (const change of [d => { d.fills = []; }, d => { d.finish = { id: 'clear@1' }; },
    d => { d.holding = {}; }, d => { d.limits.minWebMm = 1; }, d => { d.layers[0].after = []; },
    d => { d.layers[0].floorLayerId = 'x'; }, d => { d.layers = [{ id: 'v', operation: 'v-carve',
      tool: { kind: 'v', angleDeg: 60 }, geometry: d.layers[0].geometry, startDepthMm: 1 }]; }]) {
    const doc = structuredClone(legacy); change(doc);
    assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid'), change.toString());
  }
});
