// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { readDesign } = require('../src/design');
const { runDesign } = require('../src/job');
const h = require('./support/bowl-data');

const box = (x, y, w, height) => ({ closed: true, points: [[x, y], [x + w, y], [x + w, y + height], [x, y + height]] });
function design(operation) {
  const doc = h.designFor(box(-30, -30, 60, 60));
  doc.blank.thicknessMm = 19.05;
  doc.layers = [
    { id: 'parent', operation: 'pocket', tool: { kind: 'flat', diameterMm: 6.35 }, depthMm: 6,
      geometry: [box(-30, -30, 60, 60)] },
    { id: 'Ava', operation, tool: { kind: 'flat', diameterMm: 2 }, depthMm: 9,
      startDepthMm: 6, floorLayerId: 'parent', geometry: operation === 'pocket' ? [h.circle(10, 64)] : [
        { closed: false, points: [[-10, -5], [-7, 5], [-4, -5]] },
        { closed: false, points: [[-2, 5], [1, -5], [4, 5]] },
        { closed: false, points: [[6, -5], [9, 5], [12, -5]] }
      ] }
  ];
  return doc;
}
async function run(t, operation, change = () => {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-floor-steps-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = design(operation);
  const tools = [6.35, 2].map(diameterMm => ({ id: 'ava-flat-' + diameterMm, kind: 'flat', diameterMm, cutLengthMm: 25,
    materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } },
    model: { id: 'ava-flat-' + diameterMm, version: '1', source: 'Synthetic Ava drawing' } }));
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures, 'profile-test.json')));
  change(doc, tools, profile);
  for (const [name, data] of Object.entries({ design: doc, tools, profile })) fs.writeFileSync(path.join(root, name + '.json'), JSON.stringify(data));
  const result = await runDesign({ designPath: path.join(root, 'design.json'), toolsPath: path.join(root, 'tools.json'),
    profilePath: path.join(root, 'profile.json'), outDir: path.join(root, 'out') });
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  return { result, doc, dir };
}
function refused({ result, dir }, code) {
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === code && c.layer === 'Ava'), JSON.stringify(result.checks));
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
}
function floorProgram(r, depth = 9, start = 6) {
  assert.equal(r.result.ok, true, JSON.stringify(r.result.checks));
  const saved = JSON.parse(fs.readFileSync(path.join(r.dir, 'result.json')));
  const child = saved.layers.find(l => l.id === 'Ava');
  assert.equal(child.startDepthMm, start);
  const file = saved.files[child.uses[0].file - 1];
  assert.equal(file.tool.id, 'ava-flat-2');
  assert.deepEqual(file.dependsOn, [saved.files[0].name]);
  const program = fs.readFileSync(path.join(r.dir, file.name), 'utf8');
  // A same-tool third layer may share this file. Inspect the child's section.
  const index = r.doc.layers.findIndex(l => l.id === 'Ava');
  const nc = program.split('; Operation ' + index + ': ')[1]?.split('; Operation ')[0];
  assert.ok(nc, 'Child operation is present in its published program');
  const z = [...nc.matchAll(/^G1[^;\n]*Z(-?[\d.]+)/gm)].map(m => +m[1]);
  assert.ok(z.length > 0);
  assert.ok(z.every(z => z <= -start && z >= -depth), String(z));
  assert.deepEqual([...new Set(z)].sort((a, b) => b - a), Array.from({ length: depth - start + 1 }, (_, i) => -start - i));
  // Feed to the proved floor first: no rapid may target below stock top.
  assert.equal(z[0], -start);
  assert.ok([...nc.matchAll(/^G0[^;\n]*Z(-?[\d.]+)/gm)].every(m => +m[1] >= 0));
  return nc;
}

for (const operation of ['pocket', 'engrave']) {
  test(operation + ' starts on a 6 mm floor and cuts a further 3 mm with its own tool', async t => {
    const r = await run(t, operation);
    floorProgram(r);
    assert.deepEqual(r.result.files.map(f => f.tool.id), ['ava-flat-6.35', 'ava-flat-2']);
  });
  test(operation + ' parent may follow the child in document order', async t => {
    floorProgram(await run(t, operation, d => d.layers.reverse()));
  });
  for (const [name, change, code] of [
    ['crosses wall', d => { d.layers[1].geometry = [box(25, -5, 10, 10)]; }, 'floor-carve-outside-flat'],
    ['wrong start', d => { d.layers[1].startDepthMm = 5; }, 'floor-reference-invalid'],
    ['profile parent', d => { Object.assign(d.layers[0], { operation: 'profile', side: 'inside' }); }, 'floor-reference-invalid'],
    ['missing parent', d => { d.layers[1].floorLayerId = 'missing'; }, 'floor-reference-invalid'],
    ['no reference', d => { delete d.layers[1].floorLayerId; }, 'floor-reference-invalid'],
    ['reference without start', d => { delete d.layers[1].startDepthMm; }, 'floor-reference-invalid'],
    ['no remaining depth', d => { d.layers[1].depthMm = 6; }, 'floor-reference-invalid'],
    ['reversed depth', d => { d.layers[1].depthMm = 5; }, 'floor-reference-invalid'],
    ['stock limit', d => { d.blank.thicknessMm = 11; }, 'depth-beyond-stock'],
    ['uncleared rounded corner', d => { d.layers[1].geometry = [box(-29.9, -29.9, 0.2, 0.2)]; }, 'floor-carve-outside-flat'],
    ['parent island', d => { d.layers[0].geometry.push(h.island(-2, -2, 2, 2)); d.layers[1].geometry = operation === 'pocket'
      ? [box(-5, -5, 10, 10)] : [{ closed: false, points: [[-5, 0], [5, 0]] }]; }, 'floor-carve-outside-flat'],
    ['unrelated removal below floor', d => { d.layers.push({ id: 'other', operation: 'engrave', tool: { kind: 'flat', diameterMm: 2 }, depthMm: 8,
      geometry: [{ closed: false, points: [[-20, 0], [20, 0]] }] }); }, 'layer-conflict']
  ]) test(operation + ' refuses ' + name, async t => refused(await run(t, operation, change), code));

  for (const value of [-1, '6', null]) test(operation + ' rejects invalid start ' + JSON.stringify(value), () => {
    const doc = design(operation); doc.layers[1].startDepthMm = value;
    assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid' && c.layer === 'Ava'));
  });
  test(operation + ' floor fields remain invalid in 0.1', () => {
    const doc = design(operation); doc.version = '0.1';
    assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid' && c.layer === 'Ava'));
  });
  test(operation + ' zero start has identical output to omitted start', async t => {
    const change = d => { d.layers = [d.layers[1]]; delete d.layers[0].floorLayerId; delete d.layers[0].startDepthMm; };
    const a = await run(t, operation, change);
    const b = await run(t, operation, d => { change(d); d.layers[0].startDepthMm = 0; });
    assert.equal(a.result.ok, true, JSON.stringify(a.result.checks));
    assert.equal(b.result.ok, true, JSON.stringify(b.result.checks));
    assert.deepEqual(a.result.files, b.result.files);
    assert.deepEqual(a.result.toolpaths, b.result.toolpaths);
  });
  test(operation + ' on a bowl flat floor publishes', async t => {
    floorProgram(await run(t, operation, (d, tools) => {
      tools.push(h.bowlTool());
      Object.assign(d.layers[0], { operation: 'bowl-pocket', tool: { kind: 'bowl', diameterMm: 12.7, cornerRadiusMm: 3.175 },
        geometry: [h.rounded(60, 60, 10)] });
    }));
  });
  test(operation + ' on a bowl fillet refuses', async t => {
    refused(await run(t, operation, (d, tools) => {
      tools.push(h.bowlTool());
      Object.assign(d.layers[0], { operation: 'bowl-pocket', tool: { kind: 'bowl', diameterMm: 12.7, cornerRadiusMm: 3.175 },
        geometry: [h.rounded(60, 60, 10)] });
      d.layers[1].geometry = [box(26, -5, 3, 10)];
    }), 'floor-carve-outside-flat');
  });
  test(operation + ' actual cutter crosses the wall even though its centreline fits', async t => {
    refused(await run(t, operation, d => {
      d.layers[1].geometry = operation === 'pocket' ? [box(-29.9, -29.9, 4, 4)] : [{ closed: false, points: [[29.5, -5], [29.5, 5]] }];
    }), 'floor-carve-outside-flat');
  });
  test(operation + ' refuses a flat start rounded shallower than its declaration', async t => {
    refused(await run(t, operation, d => { d.layers[0].depthMm = d.layers[1].startDepthMm = 6.00001; }), 'floor-reference-invalid');
  });
  test(operation + ' refuses an emitted final depth beyond stock', async t => {
    refused(await run(t, operation, d => { d.layers[1].depthMm = 9.00006; d.blank.thicknessMm = 12.00006; }), 'depth-beyond-stock');
  });
  test(operation + ' refuses a final depth that collapses onto the writer-grid floor', async t => {
    refused(await run(t, operation, d => { d.layers[1].depthMm = 6.00001; }), 'floor-reference-invalid');
  });
  test(operation + ' still refuses a sibling that cuts through its floor', async t => {
    refused(await run(t, operation, d => {
      d.layers.push({ ...structuredClone(d.layers[1]), id: 'sibling' });
    }), 'layer-conflict');
  });
  test(operation + ' unrelated removal only to the supporting floor is allowed', async t => {
    floorProgram(await run(t, operation, d => {
      d.layers.push({ id: 'shallow', operation: 'engrave', tool: { kind: 'flat', diameterMm: 2 }, depthMm: 6,
        geometry: [{ closed: false, points: [[-20, 0], [20, 0]] }] });
    }));
  });
}

test('a floor pocket can support a further pocket step', async t => {
  const r = await run(t, 'pocket', d => {
    d.layers.push({ ...structuredClone(d.layers[1]), id: 'next-step', floorLayerId: 'Ava', startDepthMm: 9, depthMm: 10,
      geometry: [h.circle(5, 32)] });
  });
  assert.equal(r.result.ok, true, JSON.stringify(r.result.checks));
  assert.equal(r.result.layers.find(l => l.id === 'next-step').startDepthMm, 9);
});

for (const [minimum, ok] of [[3, true], [3.1, false]]) test('floor pocket fill requires local recess depth ' + minimum, async t => {
  const r = await run(t, 'pocket', (d, tools, p) => {
    d.fills = [{ id: 'ava-paint', layerId: 'Ava', outerPathIndex: 0, kind: 'paint', colour: '#123456', minCarveDepthMm: minimum }];
    d.finish = { id: 'ava-clear@1' };
    p.fillPolicy = { id: 'ava-fill@1', paintMinDepthMm: 0.3, epoxyMinDepthMm: 0.8 };
  });
  if (ok) {
    floorProgram(r);
    assert.deepEqual(r.result.production, { fills: r.doc.fills, finish: r.doc.finish });
  } else refused(r, 'fill-depth-insufficient');
});
