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

// Floor chains: every check walks the whole chain, not only the direct parent.
const layerOf = (id, operation, diameterMm, depthMm, geometry, floorLayerId, startDepthMm) => ({ id, operation,
  tool: { kind: 'flat', diameterMm }, depthMm, geometry, ...(floorLayerId ? { floorLayerId, startDepthMm } : {}) });
const veeTool = (diameterMm = 12.7, cutLengthMm = 25) => ({ id: 'ava-v60-' + diameterMm, kind: 'v', diameterMm, angleDeg: 60, tipDiameterMm: 0,
  cutLengthMm, materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1.5, stepover: 0.4 } },
  model: { id: 'ava-v60', version: '1', source: 'Synthetic Ava drawing' } });
const vLayer = (floor, start, diameterMm = 12.7) => ({ id: 'label', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60, diameterMm },
  startDepthMm: start, floorLayerId: floor, geometry: [box(-1.5, -1.5, 3, 3)] });
const flatTool = diameterMm => ({ id: 'ava-flat-' + diameterMm, kind: 'flat', diameterMm, cutLengthMm: 25,
  materials: { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } },
  model: { id: 'ava-flat-' + diameterMm, version: '1', source: 'Synthetic Ava drawing' } });
const line = (...points) => ({ closed: false, points });
const bowlLayer = () => ({ id: 'bowl', operation: 'bowl-pocket', tool: { kind: 'bowl', diameterMm: 12.7, cornerRadiusMm: 3.175 },
  depthMm: 6, geometry: [h.circle(29, 48)] });
const chainRun = (t, layers, extraTools = [], change = () => {}) => run(t, 'pocket', (d, tools, p) => {
  d.layers = layers(); tools.push(...extraTools); change(d, tools, p);
});
const published = r => assert.equal(r.result.ok, true, JSON.stringify(r.result.checks));
const nested = () => [layerOf('P', 'pocket', 6.35, 3, [h.circle(29, 48)]),
  layerOf('A', 'pocket', 2, 5, [h.circle(24, 48)], 'P', 3), layerOf('C', 'pocket', 2, 7, [h.circle(19, 48)], 'A', 5)];

test('four nested pocket steps publish', async t => {
  const r = await chainRun(t, () => [...nested(), layerOf('D', 'pocket', 2, 9, [h.circle(14, 48)], 'C', 7)]);
  published(r);
  assert.equal(r.result.layers.find(l => l.id === 'D').startDepthMm, 7);
});
test('an engrave as the fourth level publishes', async t => {
  published(await chainRun(t, () => [...nested(), layerOf('D', 'engrave', 2, 8, [line([-10, 0], [10, 0])], 'C', 7)]));
});
test('a V-carve as the fourth level publishes', async t => {
  published(await chainRun(t, () => [...nested(), vLayer('C', 7)], [veeTool()]));
});
test('a step, an engrave and a V-carve on a step inside a bowl publish', async t => {
  const step = () => layerOf('A', 'pocket', 3, 8, [h.circle(20, 48)], 'bowl', 6);
  const extra = [h.bowlTool(), flatTool(3)];
  for (const top of [layerOf('T', 'pocket', 2, 10, [h.circle(14, 48)], 'A', 8),
    layerOf('T', 'engrave', 2, 9, [line([-10, 0], [10, 0])], 'A', 8), vLayer('A', 8)]) {
    published(await chainRun(t, () => [bowlLayer(), step(), top], top.operation === 'v-carve' ? [...extra, veeTool()] : extra));
  }
});
const wideShank = (shankMm, diameterMm = 8, cutLengthMm = 6.92) => ({ ...veeTool(diameterMm, cutLengthMm), envelope: { pilot: false, bearing: false,
  shank: { diameterMm: shankMm, bottomMm: cutLengthMm, topMm: cutLengthMm + 10 }, holder: { diameterMm: 40, bottomMm: cutLengthMm + 10, topMm: cutLengthMm + 30 } } });
test('a V-carve on a step is clear of stock the grandparent already cleared', async t => {
  const layers = () => [layerOf('P', 'pocket', 6.35, 6, [box(-28, -28, 56, 56)]), layerOf('A', 'pocket', 2, 9, [h.circle(7, 48)], 'P', 6), vLayer('A', 9, 8)];
  published(await chainRun(t, layers, [wideShank(12.7)]));
});
test('a V-carve whose wide shank meets stock no chain floor cleared still refuses', async t => {
  const layers = () => [layerOf('P', 'pocket', 6.35, 6, [box(-12, -12, 24, 24)]), layerOf('A', 'pocket', 2, 9, [h.circle(7, 48)], 'P', 6), vLayer('A', 9, 8)];
  const r = await chainRun(t, layers, [wideShank(30)]);
  assert.equal(r.result.ok, false);
  assert.ok(r.result.checks.some(c => c.code === 'tool-envelope-collision'), JSON.stringify(r.result.checks));
});
test('a third layer cutting below any chain floor still refuses', async t => {
  for (const [depthMm, line_] of [[4, line([-20, 0], [20, 0])], [6, line([-15, 0], [15, 0])], [8, line([-10, 0], [10, 0])]]) {
    const r = await chainRun(t, () => [...nested(), layerOf('D', 'pocket', 2, 9, [h.circle(14, 48)], 'C', 7),
      layerOf('T', 'engrave', 1, depthMm, [line_])], [flatTool(1)]);
    assert.equal(r.result.ok, false, 'depth ' + depthMm);
    assert.ok(r.result.checks.some(c => c.code === 'layer-conflict'), JSON.stringify(r.result.checks));
  }
});
test('a third layer cutting through a bowl step on a step still refuses', async t => {
  const r = await chainRun(t, () => [bowlLayer(), layerOf('A', 'pocket', 3, 8, [h.circle(20, 48)], 'bowl', 6),
    layerOf('T', 'engrave', 2, 9, [line([-10, 0], [10, 0])], 'A', 8),
    layerOf('S', 'engrave', 2, 2, [line([-26, 20], [26, 20])])], [h.bowlTool(), flatTool(3)]);
  assert.equal(r.result.ok, false);
  assert.ok(r.result.checks.some(c => c.code === 'layer-conflict'), JSON.stringify(r.result.checks));
});
test('a step in a narrow neck refuses by name', async t => {
  const neck = { closed: true, points: [[-40, -10], [-20, -10], [-20, -2], [20, -2], [20, -10], [40, -10], [40, 10], [20, 10], [20, 2], [-20, 2], [-20, 10], [-40, 10]] };
  const r = await chainRun(t, () => [layerOf('parent', 'pocket', 6.35, 6, [neck]), layerOf('Ava', 'engrave', 2, 7, [line([-30, 0], [30, 0])], 'parent', 6)],
    [], d => { d.blank.widthMm = 119; });
  refused(r, 'floor-carve-outside-flat');
});
test('a child tool wider than the parent floor refuses by name', async t => {
  const r = await chainRun(t, () => [layerOf('parent', 'pocket', 3, 6, [box(-20, -4, 40, 8)]), layerOf('Ava', 'engrave', 10, 7, [line([-15, 0], [15, 0])], 'parent', 6)],
    [flatTool(3), flatTool(10)]);
  refused(r, 'floor-carve-outside-flat');
});
test('a step on a step cuts each level between its own floor and depth', async t => {
  const r = await chainRun(t, () => [layerOf('parent', 'pocket', 6.35, 6, [box(-30, -30, 60, 60)]),
    layerOf('mid', 'pocket', 6.35, 9, [h.circle(15, 48)], 'parent', 6), layerOf('Ava', 'pocket', 2, 11, [h.circle(5, 48)], 'mid', 9)]);
  floorProgram(r, 11, 9);
});

for (const target of ['parent', 'Ava']) test('floor pocket '+target+' owns its cut direction', async t => {
  const { readProgram, signature } = require('./support/winding');
  const { assertSameBytes } = require('./support/same-output');
  const climb = await run(t, 'pocket');
  const conventional = await run(t, 'pocket', d => { d.layers.find(l => l.id === target).direction = 'conventional'; });
  assert.equal(conventional.result.ok, true, JSON.stringify(conventional.result.checks));
  assert.equal(conventional.result.files.length, climb.result.files.length);
  for (const [i, file] of conventional.result.files.entries()) {
    const actual = fs.readFileSync(path.join(conventional.dir, file.name));
    const before = fs.readFileSync(path.join(climb.dir, climb.result.files[i].name));
    assert.ok(readProgram(before.toString()).laps.length > 0, 'floor ownership probe has closed laps');
    if (conventional.result.layers.find(l => l.id === target).uses.some(u => u.file === i+1)) {
      assert.deepEqual(readProgram(actual.toString()).laps.map(Math.sign), readProgram(before.toString()).laps.map(a => -Math.sign(a)));
      assert.deepEqual(signature(actual.toString()), signature(before.toString()));
    } else assertSameBytes(actual, before, 'unrelated floor layer stays climb');
  }
});
