// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');
const { bboxOfInflated, zLevels } = require('./helpers');

test('outside profile of a 10 mm square grows by the tool radius', async () => {
  const L = loadLegacy();
  const sq = [{ points: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true }];
  const grp = pathsToToolpathObject(sq, {
    camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175,
    camZStart: 0, camZStep: 1, camZDepth: 3, camStepover: 0.4,
    camTabWidth: 0, camTabSpace: 0, camTabDepth: 0,
    camDirection: 'Climb', camUnion: 'No', camFeedrate: 1000,
    camPlungerate: 300, camZClearance: 5
  }, L.THREE);
  const out = await L.runWorker(JSON.stringify(grp.toJSON()), 0);
  assert.ok(out instanceof L.THREE.Object3D);
  assert.ok(out.userData.inflated.userData.pretty instanceof L.THREE.Object3D);
  const bb = bboxOfInflated(out);
  assert.ok(Math.abs((bb.maxX - bb.minX) - 13.175) < 0.02);
  assert.ok(Math.abs((bb.maxY - bb.minY) - 13.175) < 0.02);
  assert.deepEqual(zLevels(out), [-1, -2, -3]);
});

test('the adapter builds preview meshes by default and skips them only on request', async () => {
  const line = [{ points: [[-8, 0], [0, 5], [8, 0]], closed: false }];
  const options = { camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175, camZDepth: 1 };
  const prettyOf = async adapter => {
    const request = pathsToToolpathObject(line, options, adapter.THREE);
    const out = await adapter.runWorker(JSON.stringify(request.toJSON()), 0);
    const pretty = out.userData.inflated.userData.pretty;
    let objects = 0;
    pretty.traverse(() => { objects++; });
    return objects;
  };
  assert.ok(await prettyOf(loadLegacy()) > 1, 'default must keep the preview meshes');
  assert.ok(await prettyOf(loadLegacy({ preview: true })) > 1);
  assert.equal(await prettyOf(loadLegacy({ preview: false })), 1, 'preview:false is an empty group');
});

test('shape conversion preserves closure and supplies modal defaults', () => {
  const { THREE } = loadLegacy();
  const points = [[0, 0], [10, 0], [10, 10]];
  const grp = pathsToToolpathObject([
    { points, closed: true },
    { points, closed: false }
  ], { camOperation: 'CNC: Pocket' }, THREE);

  assert.ok(grp instanceof THREE.Group);
  const [closed, open] = grp.children;
  const vertices = (line) => Array.from(line.geometry.vertices, ({ x, y, z }) => [x, y, z]);
  assert.equal(closed.userData.closed, true);
  assert.equal(open.userData.closed, false);
  assert.deepEqual(vertices(closed), [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 0, 0]]);
  assert.deepEqual(vertices(open), [[0, 0, 0], [10, 0, 0], [10, 10, 0]]);
  assert.equal(points.length, 3);
  assert.deepEqual(grp.userData, {
    camOperation: 'CNC: Pocket', camToolDia: 6.35, camStepover: 40,
    camZStart: 0, camZStep: 1, camZDepth: 6,
    camTabDepth: 0, camTabSpace: 50, camTabWidth: 6,
    camDirection: 'Climb', camUnion: 'Yes',
    camFeedrate: 1000, camPlungerate: 300, camZClearance: 10
  });
});

test('successive worker requests reuse THREE and return independent results', async () => {
  const L = loadLegacy();
  const line = [{ points: [[0, 0], [10, 0]], closed: false }];
  const cam = { camOperation: 'CNC: Vector (no offset)' };
  const first = pathsToToolpathObject(line, { ...cam, camZDepth: 1 }, L.THREE);
  const second = pathsToToolpathObject(line, { ...cam, camZDepth: 2 }, L.THREE);
  const firstResult = await L.runWorker(JSON.stringify(first.toJSON()), 0);
  const secondResult = await L.runWorker(JSON.stringify(second.toJSON()), 1);

  assert.ok(firstResult instanceof L.THREE.Object3D);
  assert.ok(secondResult instanceof L.THREE.Object3D);
  assert.notEqual(firstResult, secondResult);
  assert.deepEqual(zLevels(firstResult), [-1]);
  assert.deepEqual(zLevels(secondResult), [-1, -2]);
});
