// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { loadTools } = require('../src/profile');
const fixtures = path.join(__dirname, 'fixtures');
const box = (x, y, w, h) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
const model = kind => ({ id: 'ava-' + kind, version: '1', source: 'Synthetic Ava drawing' });
const tool = kind => ({ id: 'ava-' + kind, kind, diameterMm: kind === 'v' ? 12.7 : 2,
  cutLengthMm: 25, model: model(kind), ...(kind === 'v' ? { angleDeg: 60, tipDiameterMm: 0 } : {}),
  materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } } });
function workspace(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-model-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
async function run(t, change = () => {}) {
  const root = workspace(t);
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.layers = [
    { id: 'pocket', operation: 'pocket', tool: { kind: 'flat' }, depthMm: 1, geometry: [box(-20, -10, 10, 20)] },
    { id: 'name', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, geometry: [box(5, -5, 2, 10)] }
  ];
  const tools = ['flat', 'v'].map(tool);
  change(doc, tools);
  const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
  fs.writeFileSync(designPath, JSON.stringify(doc));
  fs.writeFileSync(toolsPath, JSON.stringify(tools));
  const result = await runDesign({ designPath, toolsPath, profilePath: path.join(fixtures, 'profile-test.json'), outDir: path.join(root, 'out') });
  return { result, tools, dir: path.join(root, 'out', doc.id.slice(0, 8)) };
}

test('0.2 flat pocket and V label carry model id/version on every published file', async t => {
  const { result, dir, tools } = await run(t);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.kind), ['flat', 'v']);
  t.diagnostic('Actual tool summaries: ' + JSON.stringify(result.files.map(f => f.tool)));
  for (const file of result.files) {
    const selected = tools.find(t => t.id === file.tool.id);
    assert.deepEqual(file.tool.model, { id: selected.model.id, version: selected.model.version });
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))), result);
});

for (const kind of ['flat', 'v', 'ball', 'drill']) {
  test(`loadTools accepts an optional sourced model for ${kind} and names malformed models`, t => {
    const file = path.join(workspace(t), 'tools.json');
    const candidate = tool(kind);
    const load = () => { fs.writeFileSync(file, JSON.stringify([candidate])); return loadTools(file); };
    assert.deepEqual(load()[0].model, model(kind));
    delete candidate.model;
    assert.equal(load()[0].model, undefined);
    for (const invalid of [null, [], 'model', {}, ...['id', 'version', 'source'].flatMap(field =>
      [undefined, '', '   ', 1].map(value => ({ ...model(kind), [field]: value })))]) {
      candidate.model = invalid;
      assert.throws(load, { code: 'tool-geometry-incomplete', message: /tools\.0\.model/ });
    }
  });

  test(`0.2 ${kind} publishes only model id/version and refuses a missing model`, async t => {
    const setup = (doc, tools) => {
      tools.splice(0, tools.length, tool(kind));
      doc.layers = [kind === 'v' ? doc.layers[1] : kind === 'flat' ? doc.layers[0] :
        { id: 'detail', operation: kind === 'drill' ? 'drill' : 'engrave', depthMm: 1,
          tool: { kind }, geometry: kind === 'drill' ? [[0, 0]] : [{ closed: false, points: [[0, 0], [5, 0]] }] }];
    };
    const good = await run(t, setup);
    assert.equal(good.result.ok, true, JSON.stringify(good.result.checks));
    assert.equal(good.result.files.length, 1);
    assert.deepEqual(good.result.files[0].tool.model, { id: model(kind).id, version: '1' });
    const bad = await run(t, (doc, tools) => { setup(doc, tools); delete tools[0].model; });
    assert.equal(bad.result.ok, false);
    assert.ok(bad.result.checks.some(c => c.code === 'tool-geometry-incomplete' &&
      c.layer === (kind === 'v' ? 'name' : kind === 'flat' ? 'pocket' : 'detail') && /model/.test(c.message) && /ava-/.test(c.message)), JSON.stringify(bad.result.checks));
    assert.deepEqual(bad.result.files, []);
    assert.deepEqual(bad.result.toolpaths, []);
    assert.deepEqual(fs.readdirSync(bad.dir), ['result.json']);
  });
}

test('0.2 V-carve flat floor tool also requires and carries its model', async t => {
  const setup = (doc, tools) => {
    doc.layers = [{ ...doc.layers[1], depthLimitMm: 1, floorTool: { kind: 'flat' }, geometry: [box(-10, -10, 20, 20)] }];
  };
  const good = await run(t, setup);
  assert.equal(good.result.ok, true, JSON.stringify(good.result.checks));
  assert.deepEqual(good.result.files.map(f => f.tool.kind), ['flat', 'v']);
  for (const file of good.result.files) assert.deepEqual(file.tool.model, { id: model(file.tool.kind).id, version: '1' });
  const bad = await run(t, (doc, tools) => { setup(doc, tools); delete tools[0].model; });
  assert.equal(bad.result.ok, false);
  assert.ok(bad.result.checks.some(c => c.code === 'tool-geometry-incomplete' && c.layer === 'name' && /model/.test(c.message)));
  assert.deepEqual(fs.readdirSync(bad.dir), ['result.json']);
});

test('0.1 results and programs are unchanged with optional models on every ordinary kind', async t => {
  for (const kind of ['flat', 'v', 'ball', 'drill']) {
    const setup = (doc, tools) => {
      doc.version = '0.1';
      tools.splice(0, tools.length, tool(kind));
      doc.layers = [kind === 'v' ? doc.layers[1] : kind === 'flat' ? doc.layers[0] :
        { id: 'detail', operation: kind === 'drill' ? 'drill' : 'engrave', depthMm: 1,
          tool: { kind }, geometry: kind === 'drill' ? [[0, 0]] : [{ closed: false, points: [[0, 0], [5, 0]] }] }];
    };
    const withModel = await run(t, setup);
    const withoutModel = await run(t, (doc, tools) => { setup(doc, tools); delete tools[0].model; });
    assert.equal(withModel.result.ok, true, JSON.stringify(withModel.result.checks));
    assert.equal(withoutModel.result.ok, true, JSON.stringify(withoutModel.result.checks));
    assert.equal(withModel.result.version, '0.1');
    assert.deepEqual(withModel.result.files, withoutModel.result.files);
    assert.deepEqual(withModel.result.toolpaths, withoutModel.result.toolpaths);
    assert.ok(withModel.result.files.every(f => !Object.hasOwn(f.tool, 'model')));
    for (const file of withModel.result.files) assert.equal(fs.readFileSync(path.join(withModel.dir, file.name), 'utf8'),
      fs.readFileSync(path.join(withoutModel.dir, file.name), 'utf8'));
  }
});

test('0.2 does not require models on unused library tools', async t => {
  const { result } = await run(t, (doc, tools) => { const unused = tool('drill'); delete unused.model; tools.push(unused); });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
});

test('0.2 mixed job with a missing V model publishes no partial flat program', async t => {
  const { result, dir } = await run(t, (doc, tools) => { delete tools[1].model; });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'tool-geometry-incomplete' && c.layer === 'name' && /model/.test(c.message)));
  assert.deepEqual(result.files, []);
  assert.ok(result.layers.every(l => l.uses.length === 0));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
});
