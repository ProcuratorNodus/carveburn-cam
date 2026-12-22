// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const { vCarveJob, bundledVCarve, stripMedial, medialCovers } = require('../src/vcarve');
// Geometry only: one outer contour of a warped Latin glyph (curved coaster
// text, 60 degree V), refused as vcarve-numerical-instability before the fix.
const { contours } = require('./fixtures/vcarve-notch-glyph.json');
const outlines = contours.map(points => ({ closed: true, points }));
const options = { angleDeg: 60, bitDiameterMm: 25, cutLengthMm: 30,
  stockThicknessMm: 50, minFloorMm: 3, depthLimitMm: 8, passDepthMm: 2 };
const tan = Math.tan(Math.PI / 6);

const winding = (rings, x, y) => {
  let w = 0;
  for (const pts of rings) for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
    const side = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
    if (ay <= y) { if (by > y && side > 0) w++; } else if (by <= y && side < 0) w--;
  }
  return w;
};
const segDist = (x, y, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
};
const clearance = (rings, x, y) => Math.min(...rings.flatMap(r => r.map((p, i) => segDist(x, y, p, r[(i + 1) % r.length]))));

test('repaired V path stays inside the glyph at its full cone radius within the depth cap', () => {
  const result = vCarveJob(outlines, options);
  assert.ok(result.vPaths.length);
  let cut = 0;
  for (const line of result.vPaths) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    for (let j = 0; j <= 8; j++) {
      const t = j / 8, x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
      assert.ok(z <= 0 && z >= -8 - 1e-6, `depth ${z}`);
      if (z > -0.0001) continue;
      cut++;
      const d = clearance(contours, x, y);
      assert.notEqual(winding(contours, x, y), 0, `V centre outside glyph at ${x},${y}`);
      assert.ok(-z * tan <= d + 0.0005, `cone crosses the glyph boundary at ${x},${y}`);
    }
  }
  assert.ok(cut > 100);
});

test('the medial graph keeps every stroke: boundary stays within 0.02 mm of a cone footprint', () => {
  const result = vCarveJob(outlines, options);
  assert.ok(medialCovers(contours, result.vPaths, tan, 0.02));
});

// A valid graph to cut up: an E-shaped glyph with three arms.
const letter = [[0, 0], [10, 0], [10, 3], [3, 3], [3, 8], [8, 8], [8, 11], [3, 11], [3, 16], [10, 16], [10, 19], [0, 19]];

test('cleanup that removes a stroke is not certified', () => {
  const lines = bundledVCarve([letter], 60, 100);
  assert.ok(lines.length > 3);
  assert.ok(medialCovers([letter], lines, tan, 0.02), 'the intact graph must certify');
  assert.equal(medialCovers([letter], lines.slice(0, Math.floor(lines.length / 2)), tan, 0.02), false);
  assert.equal(medialCovers([letter], lines.slice(1), tan, 0.02), false);
});

test('stripMedial drops edges outside the glyph or deeper than its clearance and keeps the rest', () => {
  const lines = bundledVCarve([letter], 60, 100);
  // A far exterior spike, as the bundle emits for an almost-parallel parabola edge.
  const spike = [{ x: 0, y: 60, z: 0 }, { x: 0, y: 60, z: -5 }, { x: -20, y: -80, z: -220 }, { x: 0, y: 60, z: -5 }, { x: 0, y: 60, z: 0 }];
  assert.deepEqual(stripMedial([letter], [...lines, spike], tan), lines);
  // An inside point that cuts far deeper than its clearance is not medial either.
  const deep = [{ x: 5, y: 1.5, z: 0 }, { x: 5, y: 1.5, z: -20 }, { x: 5, y: 1.5, z: 0 }];
  assert.deepEqual(stripMedial([letter], [...lines, deep], tan), lines);
  // A bad point in the middle of a stroke splits it and keeps the z=0 retract ends.
  const mid = [{ x: 5, y: 1.5, z: 0 }, { x: 5, y: 1.5, z: -1.5 / tan }, { x: 5, y: 60, z: -3 }, { x: 7, y: 1.5, z: -1.5 / tan }, { x: 7, y: 1.5, z: 0 }];
  const split = stripMedial([letter], [mid], tan);
  assert.equal(split.length, 2);
  for (const run of split) { assert.equal(run[0].z, 0); assert.equal(run.at(-1).z, 0); }
});
