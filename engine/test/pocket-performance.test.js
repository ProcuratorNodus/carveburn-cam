// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { runDesign } = require('../src/job');

// Count the named worker site without changing the worker or its geometry.
// The hook sits on the shared node:vm module object, so it follows legacy.js
// however a caller reaches it (any require spelling, a helper module, a cached
// copy). Every worker script that legacy.js runs gets counted.
function countWorker(t) {
  const counts = { meshes: 0, workerLoads: 0, workerRuns: 0 };
  const original = vm.runInContext;
  vm.runInContext = function (source, context, options) {
    const result = original.call(this, source, context, options);
    if (options && String(options.filename).endsWith('/toolpathworker.js')) {
      counts.workerLoads++;
      const draw = context.getMeshLineFromClipperPath;
      context.getMeshLineFromClipperPath = function (...args) {
        counts.meshes++;
        return draw.apply(this, args);
      };
      const post = context.postMessage;
      context.postMessage = function (message, ...rest) {
        if (message && message.toolpath) counts.workerRuns++;
        return post.call(this, message, ...rest);
      };
    }
    return result;
  };
  t.after(() => { vm.runInContext = original; });
  return counts;
}

function plate() {
  const points = [];
  // Four rounded corners, with straight edges joining their endpoints.
  for (let corner = 0; corner < 4; corner++) {
    const cx = [21, -21, -21, 21][corner];
    const cy = [13, 13, -13, -13][corner];
    for (let i = 0; i < 144; i++) {
      const angle = (corner + i / 143) * Math.PI / 2;
      points.push([cx + 4 * Math.cos(angle), cy + 4 * Math.sin(angle)]);
    }
  }
  const geometry = [{ closed: true, points }];
  for (const x of [-14, 0, 14]) for (const y of [-9, 0, 9]) {
    geometry.push({ closed: true, points: Array.from({ length: 224 }, (_, i) => {
      const angle = -2 * Math.PI * i / 224;
      return [x + 1.8 * Math.cos(angle), y + 1.8 * Math.sin(angle)];
    }) });
  }
  for (const ring of geometry) ring.points = ring.points.map(p => p.map(n => Number(n.toFixed(4))));
  return geometry;
}

test('dense Ava plate pocket never builds browser stroke meshes when publishing', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-pocket-perf-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = structuredClone(require('./fixtures/accept-0.1.json'));
  doc.layers = [{ id: 'ava-plate', operation: 'pocket', depthMm: 2,
    tool: { kind: 'flat', diameterMm: 3.175 }, geometry: plate() }];
  delete doc.render;
  const designPath = path.join(root, 'design.json');
  fs.writeFileSync(designPath, JSON.stringify(doc));
  const counts = countWorker(t);
  const result = await runDesign({ designPath,
    profilePath: path.join(__dirname, 'fixtures/profile-test.json'),
    toolsPath: path.join(__dirname, 'fixtures/tools-test.json'),
    outDir: path.join(root, 'out') });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.ok(result.files.length > 0);
  const dir = path.join(root, 'out', doc.id.slice(0, 8));
  for (const file of [...result.files.map(f => f.name), 'preview.svg', 'result.json']) {
    assert.ok(fs.statSync(path.join(dir, file)).size > 0, file);
  }
  t.diagnostic(`10 generated contours / 2592 vertices; ${counts.meshes} preview mesh calls, ${counts.workerRuns} worker runs`);
  // Positive control: the counted worker really ran, so zero meshes means something.
  assert.ok(counts.workerLoads > 0, 'the counted worker was never loaded');
  assert.ok(counts.workerRuns > 0, 'the counted worker never produced a toolpath');
  assert.equal(counts.meshes, 0, 'headless publishing must skip getMeshLineFromClipperPath');
});

const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');
const { toolpathGcode } = require('../src/gcode');

test('headless worker preserves cutting lines and G-code for pockets, profiles and tabs', async () => {
  const full = loadLegacy();
  const headless = loadLegacy({ preview: false });
  const square = { closed: true, points: [[-12,-12],[12,-12],[12,12],[-12,12]] };
  const hole = { closed: true, points: Array.from({ length: 32 }, (_, i) => {
    const a = -2 * Math.PI * i / 32;
    return [2 * Math.cos(a), 2 * Math.sin(a)];
  }) };
  const cases = [
    { camOperation: 'CNC: Pocket', paths: [square, hole], camUnion: 'Yes' },
    { camOperation: 'CNC: Vector (path inside)', paths: [square] },
    { camOperation: 'CNC: Vector (path outside)', paths: [square], camTabDepth: 1, camTabWidth: 4, camTabSpace: 20 },
    { camOperation: 'CNC: Vector (no offset)', paths: [{ closed: false, points: [[-8,0],[0,5],[8,0]] }] }
  ];
  for (const [index, { paths, ...cam }] of cases.entries()) {
    const options = { camToolDia: 3.175, camZStart: 0, camZStep: 1, camZDepth: 2,
      camStepover: 40, camUnion: 'No', camDirection: 'Climb',
      camTabWidth: 0, camTabSpace: 0, camTabDepth: 0,
      camFeedrate: 1000, camPlungerate: 300, camZClearance: 5, ...cam };
    const run = adapter => {
      const request = pathsToToolpathObject(paths, options, adapter.THREE);
      // Position and consecutive requests must also remain independent of preview.
      request.position.set(1, 2, 0);
      return adapter.runWorker(JSON.stringify(request.toJSON()), index);
    };
    const expected = await run(full), actual = await run(headless);
    const lines = out => {
      const result = [], group = out.userData.inflated;
      group.updateMatrixWorld(true);
      group.traverse(object => {
        if (object.type === 'Line') result.push(Array.from(object.geometry.vertices, vertex => {
          const p = object.localToWorld(vertex.clone());
          return [p.x, p.y, p.z];
        }));
      });
      return result;
    };
    assert.deepEqual(lines(actual), lines(expected), cam.camOperation);
    const gcode = toolpathGcode(actual, index);
    assert.match(gcode, /G1/);
    assert.equal(gcode, toolpathGcode(expected, index), cam.camOperation);
  }
});
