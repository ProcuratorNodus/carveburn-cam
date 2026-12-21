// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { loadTools } = require('../src/profile');
function write(t, data) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-cutter-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'tools.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}
const { cutter } = require('./support/cutter-data');
test('loadTools admits a complete bowl cutter', t => {
  const tools = [cutter()];
  assert.deepEqual(loadTools(write(t, tools)), tools);
});

const { matchTool } = require('../src/profile');
const { cutterGeometry } = require('../src/cutters');
for (const kind of ['bowl', 'roundover']) {
  test(`loads ${kind} and rejects missing or inconsistent maker data with named errors`, t => {
    const data = cutter(kind);
    assert.deepEqual(loadTools(write(t, [data])), [data]);
    const paths = ['model', 'model.id', 'model.version', 'model.source', 'shankDiameterMm', 'cutLengthMm',
      'usableReachMm', 'plungeCapable', 'spindle', 'spindle.colletDiameterMm', 'envelope',
      'envelope.shank', 'envelope.holder', 'envelope.pilot', 'envelope.bearing',
      ...(kind === 'bowl' ? ['diameterMm', 'cornerRadiusMm'] : ['radiusMm', 'tipDiameterMm', 'datum', 'datum.tipBelowDatumMm'])];
    function set(tool, field, value) {
      const keys = field.split('.');
      const parent = keys.slice(0, -1).reduce((v, k) => v[k], tool);
      parent[keys.at(-1)] = value;
    }
    for (const field of paths) {
      for (const value of [undefined, null]) {
        const tool = structuredClone(data); set(tool, field, value);
        assert.throws(() => loadTools(write(t, [tool])), { code: 'tool-geometry-incomplete' }, field);
      }
    }
    for (const [field, value] of [
      ['usableReachMm', 26], ['cutLengthMm', 1], ['shankDiameterMm', -1],
      ['spindle.colletDiameterMm', 8], ['envelope.pilot', true], ['envelope.bearing', true],
      ['envelope.shank.bottomMm', 13], ['envelope.shank.diameterMm', 8],
      ['envelope.holder.bottomMm', 24], ['envelope.holder.topMm', 20],
      ...(kind === 'bowl' ? [['cornerRadiusMm', 10], ['cornerRadiusMm', 11], ['cornerRadiusMm', 0]] :
        [['radiusMm', 0], ['tipDiameterMm', -1], ['datum.kind', 'tip'], ['datum.tipBelowDatumMm', -1], ['diameterMm', 20]])
    ]) {
      const tool = structuredClone(data); set(tool, field, value);
      assert.throws(() => loadTools(write(t, [tool])), { code: 'tool-geometry-incomplete' }, field);
    }
    for (const field of ['materials', 'materials.maple', ...['feed', 'plunge', 'rpm', 'stepdownMm',
      'entry', 'modelId', 'modelVersion', 'operation', 'source', 'finishAllowanceMm', 'clearanceMm',
      ...(kind === 'bowl' ? ['stepover'] : [])].map(k => 'materials.maple.' + k)]) {
      const tool = structuredClone(data); set(tool, field, undefined);
      assert.throws(() => loadTools(write(t, [tool])), { code: 'tool-recipe-incomplete' }, field);
    }
    for (const [field, value] of [['feed', 0], ['plunge', -1], ['rpm', 0], ['stepdownMm', 13],
      ['entry', 'ramp'], ['operation', 'pocket'], ['modelVersion', '2'], ['finishAllowanceMm', -1], ['clearanceMm', 0],
      ...(kind === 'bowl' ? [['stepover', 0.9]] : [])]) {
      const tool = structuredClone(data); tool.materials.maple[field] = value;
      assert.throws(() => loadTools(write(t, [tool])), { code: 'tool-recipe-incomplete' }, field);
    }
    const noPlunge = structuredClone(data); noPlunge.plungeCapable = false;
    assert.throws(() => loadTools(write(t, [noPlunge])), { code: 'tool-recipe-incomplete' });
    noPlunge.materials.maple.entry = 'cleared-space';
    assert.deepEqual(loadTools(write(t, [noPlunge])), [noPlunge]);
  });
  test(`${kind} matches all geometry exactly before recipe admission`, () => {
    const tool = cutter(kind);
    const req = kind === 'bowl' ? { kind, diameterMm: 20, cornerRadiusMm: 4 } :
      { kind, radiusMm: 4, tipDiameterMm: 2, datum: { ...tool.datum } };
    assert.equal(matchTool(req, [tool], 'maple'), tool);
    for (const field of kind === 'bowl' ? ['diameterMm', 'cornerRadiusMm'] : ['radiusMm', 'tipDiameterMm']) {
      assert.equal(matchTool({ ...req, [field]: req[field] + 0.0001 }, [tool], 'maple'), null);
    }
    if (kind === 'roundover') for (const datum of [{ kind: 'tip', tipBelowDatumMm: 1 }, { kind: 'radius-bottom', tipBelowDatumMm: 0 }]) {
      assert.equal(matchTool({ ...req, datum }, [tool], 'maple'), null);
    }
    delete tool.materials;
    assert.equal(matchTool(req, [tool], 'maple'), tool);
  });
}
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
test('bowl analytic flat, mid-fillet and wall; full installed envelope', () => {
  const g = cutterGeometry(cutter());
  for (const r of [0, 3, 6]) near(g.cuttingHeightAtRadius(r), 0);
  near(g.cuttingHeightAtRadius(8), 4 - Math.sqrt(12));
  near(g.cuttingHeightAtRadius(10), 4);
  near(g.cuttingRadiusAtHeight(2), 6 + Math.sqrt(12));
  near(g.cuttingRadiusAtHeight(4), 10);
  near(g.cuttingRadiusAtHeight(8), 10);
  near(g.envelopeRadiusAtHeight(13), 3);
  near(g.envelopeRadiusAtHeight(25), 15);
  near(g.envelopeRadiusAtHeight(40), 15);
  near(g.envelopeRadiusAtHeight(41), 0);
  assert.equal(g.cuttingHeightAtRadius(11), Infinity);
  assert.equal(g.flatRadiusMm, 6);
});
test('roundover analytic bottom, middle and top contacts respect radius-bottom datum and tip', () => {
  for (const tipDiameterMm of [0, 2]) {
    const tool = cutter('roundover'); tool.tipDiameterMm = tipDiameterMm;
    const g = cutterGeometry(tool), a = tipDiameterMm / 2;
    for (const h of [0, 2, 4]) {
      const r = a + 4 - Math.sqrt(16 - h * h);
      near(g.cuttingRadiusAtHeight(h), r);
      near(g.cuttingHeightAtRadius(r), h);
    }
    near(g.envelopeRadiusAtHeight(-0.5), a);
    near(g.envelopeRadiusAtHeight(-1.1), 0);
    near(g.envelopeRadiusAtHeight(5), a + 4);
    near(g.envelopeRadiusAtHeight(30), 15);
    assert.equal(g.envelope[0].bottomMm, -1);
    for (const bad of [-1, NaN, Infinity]) assert.throws(() => g.cuttingHeightAtRadius(bad), RangeError);
    assert.throws(() => g.envelopeRadiusAtHeight(NaN), RangeError);
  }
});
const { runDesign } = require('../src/job');
const { readDesign } = require('../src/design');
const fixtures = path.join(__dirname, 'fixtures');
for (const kind of ['bowl', 'roundover']) {
  test(`${kind} job admission names geometry, recipe and exact mismatch; records actual model`, async t => {
    for (const state of ['complete', 'absent', 'mismatch', 'envelope', 'recipe', 'material', 'model']) {
      const root = path.dirname(write(t, []));
      const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
      doc.version = '0.2';
      doc.blank = { shape: 'rect', widthMm: 80, heightMm: 80, thicknessMm: 25, material: 'maple', origin: 'center' };
      const tool = cutter(kind);
      const geometry = [{ closed: true, points: [[-40, -40], [40, -40], [40, 40], [-40, 40]] }];
      doc.layers = [kind === 'bowl' ? { id: 'ava', operation: 'bowl-pocket', tool: { kind, diameterMm: 20, cornerRadiusMm: 4 },
        depthMm: 8, geometry: [{ closed: true, points: Array.from({ length: 72 }, (_, i) => [+(20 * Math.cos(i * Math.PI / 36)).toFixed(4), +(20 * Math.sin(i * Math.PI / 36)).toFixed(4)]) }] } :
        { id: 'ava', operation: 'edge-roundover', tool: { kind, radiusMm: 4, tipDiameterMm: 2, datum: { ...tool.datum } }, retainedSide: 'inside', geometry }];
      if (kind === 'roundover') doc.holding = { mode: 'precut-jig', edgeLayerId: 'ava', fixtureRequirement: 'synthetic-ava' };
      if (state === 'mismatch') tool[kind === 'bowl' ? 'cornerRadiusMm' : 'radiusMm'] += 0.01;
      if (state === 'envelope') delete tool.envelope;
      if (state === 'recipe') delete tool.materials.maple.plunge;
      if (state === 'material') tool.materials = {};
      if (state === 'model') delete tool.model;
      const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
      fs.writeFileSync(designPath, JSON.stringify(doc));
      fs.writeFileSync(toolsPath, JSON.stringify(state === 'absent' ? [] : [tool]));
      const result = await runDesign({ designPath, toolsPath, profilePath: path.join(fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
      const code = ['absent', 'mismatch'].includes(state) ? 'no-matching-tool' :
        ['envelope', 'model'].includes(state) ? 'tool-geometry-incomplete' :
          ['recipe', 'material'].includes(state) ? 'tool-recipe-incomplete' : 'operation-not-supported';
      // A 0.2 result reports the selected tool on its files (shop result shape), never on a layer.
      assert.equal(result.layers[0].tool, undefined);
      if (state === 'complete') {
        // Complete admitted form-tool jobs publish and report the selected actual model.
        assert.deepEqual(result.checks.filter(c => c.layer === 'ava'), [], JSON.stringify(result.checks));
        assert.equal(result.ok, true);
        const summary = result.files[0].tool;
        assert.deepEqual(summary.model, { id: tool.model.id, version: '1' });
        assert.equal(summary.diameterMm, kind === 'bowl' ? 20 : 10);
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'out', doc.id.slice(0, 8), 'result.json'))).files[0].tool.diameterMm, kind === 'bowl' ? 20 : 10);
        continue;
      }
      assert.deepEqual(result.checks.filter(c => c.layer === 'ava').map(c => c.code), [code], JSON.stringify(result.checks));
      assert.equal(result.ok, false);
      assert.deepEqual(result.files, []);
      assert.deepEqual(result.toolpaths, []);
      assert.ok(!fs.readdirSync(root, { recursive: true }).some(f => f.endsWith('.nc')));
    }
  });
}
test('0.1 V-carve refuses a positive startDepthMm', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.layers = [{ id: 'ava', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 },
    startDepthMm: 1, geometry: doc.layers[0].geometry }];
  const result = readDesign(JSON.stringify(doc));
  assert.equal(result.doc, null);
  assert.ok(result.checks.some(c => c.code === 'field-invalid'));
});

test('admission prefers a complete exact bowl over an incomplete one listed first', () => {
  const incomplete = { ...cutter(), id: 'first' };
  delete incomplete.model;
  const complete = { ...cutter(), id: 'second' };
  const req = { kind: 'bowl', diameterMm: 20, cornerRadiusMm: 4 };
  assert.equal(matchTool(req, [incomplete, complete], 'maple'), complete);
  assert.equal(matchTool(req, [incomplete], 'maple'), incomplete);
});
test('roundover declared diameter compares within tolerance', t => {
  const tool = cutter('roundover');
  Object.assign(tool, { radiusMm: 3.175, tipDiameterMm: 0.1, diameterMm: 6.45, cutLengthMm: 12 });
  assert.deepEqual(loadTools(write(t, [tool])), [tool]);
  assert.throws(() => loadTools(write(t, [{ ...tool, diameterMm: 6.46 }])), /diameterMm/);
});
test('a roundover cut length is checked against its own radius, not a stray cornerRadiusMm', t => {
  const tool = cutter('roundover');
  Object.assign(tool, { radiusMm: 4, cornerRadiusMm: 1, cutLengthMm: 3, usableReachMm: 20 });
  tool.envelope.shank.bottomMm = 3;
  assert.throws(() => loadTools(write(t, [tool])), /cutLengthMm/);
});

test('roundover stock section converts physical tip Z to radius-bottom height',()=>{
  const {stockCuttingRadius}=require('../src/cutters');
  const tool=require('./support/cutter-data').cutter('roundover');
  tool.datum.tipBelowDatumMm=3.5;
  assert.equal(stockCuttingRadius(tool,-2),1); // only the projecting tip
  assert.equal(stockCuttingRadius(tool,-3.5),1);
  assert.ok(Math.abs(stockCuttingRadius(tool,-5.5)-(5-Math.sqrt(12)))<1e-12);
  assert.equal(stockCuttingRadius(tool,-7.5),5);
});
