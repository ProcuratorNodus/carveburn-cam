// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadLegacy } = require('../src/legacy');
const { pathsToToolpathObject } = require('../src/shapes');
const {
  cutSegments, finalPass, minDistanceToPolygon, minDistanceToPolygonEdge, uncoveredGridPoints
} = require('./helpers');

async function run(paths, cam) {
  const L = loadLegacy();
  const grp = pathsToToolpathObject(paths, { camStepover: 40, camUnion: 'Yes', ...cam }, L.THREE);
  return L.runWorker(JSON.stringify(grp.toJSON()), 0);
}

function circle(cx, cy, r, segments) {
  const points = Array.from({ length: segments }, (_, i) => {
    const angle = 2 * Math.PI * i / segments;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  });
  return { points, closed: true };
}

test('pocket keeps the island of a square with a square hole, along whole segments', async () => {
  const outer = { points: [[0, 0], [30, 0], [30, 30], [0, 30]], closed: true };
  const hole = { points: [[10, 10], [10, 20], [20, 20], [20, 10]], closed: true };
  const out = await run([outer, hole], {
    camOperation: 'CNC: Pocket', camToolDia: 3.175, camStepover: 40, camUnion: 'Yes',
    camZDepth: 2, camZStep: 1
  });
  const segs = cutSegments(out);
  assert.ok(segs.length > 0);
  const islandDistance = minDistanceToPolygon(segs, hole.points);
  const outerDistance = minDistanceToPolygonEdge(segs, outer.points);
  const uncovered = uncoveredGridPoints(segs, outer, hole, 1.5875, 0.5);
  const measured = `${segs.length} segments, island distance ${islandDistance} mm, outer distance ${outerDistance} mm, ${uncovered} uncovered grid points`;
  assert.ok(islandDistance >= 1.5875 - 0.01, measured);
  assert.ok(outerDistance >= 1.5875 - 0.01, measured);
  assert.equal(uncovered, 0, measured);
});

test('tabs: the final pass rises to the tab top only where tabs are', async () => {
  const base = { camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175, camZDepth: 6, camZStep: 2 };
  const off = await run([circle(0, 0, 50, 180)], { ...base, camTabDepth: 0, camTabWidth: 0, camTabSpace: 0 });
  const on = await run([circle(0, 0, 50, 180)], { ...base, camTabDepth: 2, camTabWidth: 6, camTabSpace: 40 });
  const offPass = finalPass(off);
  const onPass = finalPass(on);
  assert.ok(offPass.length > 0 && offPass.every(p => p.z === -6),
    `Tabs disabled, deepest pass Z levels: ${[...new Set(offPass.map(p => p.z))]}`);
  assert.ok(onPass.some(p => p.z === -4) && onPass.some(p => p.z === -6),
    `Tabs enabled, deepest pass Z levels: ${[...new Set(onPass.map(p => p.z))]}`);
});
