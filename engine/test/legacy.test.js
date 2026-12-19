// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');

function inflatedVertices(out) {
  const vertices = [];
  const inflated = out.userData.inflated;
  inflated.updateMatrixWorld(true);
  inflated.traverse((object) => {
    if (object.type === 'Line') {
      for (const vertex of object.geometry.vertices) {
        vertices.push(object.localToWorld(vertex.clone()));
      }
    }
  });
  return vertices;
}

function bboxOfInflated(out) {
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of inflatedVertices(out)) {
    bbox.minX = Math.min(bbox.minX, x);
    bbox.minY = Math.min(bbox.minY, y);
    bbox.maxX = Math.max(bbox.maxX, x);
    bbox.maxY = Math.max(bbox.maxY, y);
  }
  return bbox;
}

function zLevels(out) {
  return [...new Set(inflatedVertices(out).map((vertex) => vertex.z))].sort((a, b) => b - a);
}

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
