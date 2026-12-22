// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const test = require('node:test');
const assert = require('node:assert/strict');
const { vCarveJob, medialCovers } = require('../src/vcarve');
const ringClearance = (rings, p) => Math.min(...rings.flatMap(r => r.map((u, k) => {
  const v = r[(k + 1) % r.length], dx = v[0] - u[0], dy = v[1] - u[1];
  const q = Math.max(0, Math.min(1, ((p.x - u[0]) * dx + (p.y - u[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - u[0] - q * dx, p.y - u[1] - q * dy);
})));
// Ava-labelled geometry: one connected contour of U+660E, reduced from
// the supplied synthetic coaster. No name, font or machine metadata.
const glyph = [[3.645,36.1472],[7.3732,35.2274],[9.7265,44.7654],
  [5.9983,45.6852],[5.9983,45.6853],[4.274,46.1107],
  [1.5873,35.2212],[3.3116,34.7958]];
const options = { angleDeg: 60, bitDiameterMm: 25, cutLengthMm: 30,
  stockThicknessMm: 50, minFloorMm: 3, depthLimitMm: 8, passDepthMm: 2 };

for (const [name, points] of [['Ava glyph contour', glyph],
  ['Ava four-vertex join', [glyph[2],glyph[3],glyph[4],glyph[7]]]]) {
  test(`dense ${name} preserves its width and legal V depths`, () => {
    const result = vCarveJob([{ closed: true, points }], options);
    assert.ok(result.vPaths.length);
    assert.equal(result.flatPocket, undefined);
    const segments = [];
    for (const line of result.vPaths) for (let i = 1; i < line.length; i++) {
      const a = line[i-1], b = line[i];
      segments.push([a,b]);
      // Interpolated cutter cones, independent of the bundle's Z values.
      for (let j = 0; j <= 10; j++) {
        const t = j / 10;
        const p = { x: a.x+(b.x-a.x)*t, y:a.y+(b.y-a.y)*t, z:a.z+(b.z-a.z)*t };
        assert.ok([p.x,p.y,p.z].every(Number.isFinite));
        assert.ok(p.z <= 0 && p.z >= -8);
        const clearance = Math.min(...points.map((u,k) => {
          const v=points[(k+1)%points.length], dx=v[0]-u[0], dy=v[1]-u[1];
          const q=Math.max(0,Math.min(1,((p.x-u[0])*dx+(p.y-u[1])*dy)/(dx*dx+dy*dy)));
          return Math.hypot(p.x-u[0]-q*dx,p.y-u[1]-q*dy);
        }));
        assert.ok(-p.z*Math.tan(Math.PI/6) <= clearance+.0005, 'surface footprint gouges original contour');
      }
    }
    // The union of surface footprints must reach each original edge,
    // including the tiny join. A shallow/zero-Z workaround fails this.
    for (let i = 0; i < points.length; i++) {
      const a = points[i], b = points[(i+1)%points.length];
      for (let j = 0; j <= 20; j++) {
        const x=a[0]+(b[0]-a[0])*j/20, y=a[1]+(b[1]-a[1])*j/20;
        const covered = segments.some(([u,v]) => {
          const gap = t => Math.hypot(u.x+(v.x-u.x)*t-x, u.y+(v.y-u.y)*t-y) +
            (u.z+(v.z-u.z)*t)*Math.tan(Math.PI/6);
          let lo=0, hi=1;
          for (let k=0; k<50; k++) {
            const l=(2*lo+hi)/3, r=(lo+2*hi)/3;
            if (gap(l)<gap(r)) hi=r; else lo=l;
          }
          return Math.min(gap(0),gap(1),gap((lo+hi)/2)) < .02;
        });
        assert.ok(covered, `width lost at ${x},${y}`);
      }
    }
  });
}

// CB-V6: this connected graph used to refuse as vcarve-numerical-instability.
// Its exterior far edges are now stripped and the rest certified, so it
// publishes, stays inside the glyph and keeps every stroke.
test('the formerly unresolved medial graph publishes inside the glyph with every stroke', () => {
  const outlines = require('./fixtures/ava-unstable-medial.json');
  const rings = outlines.map(o => o.points);
  const result = vCarveJob(outlines, options);
  const tan = Math.tan(Math.PI / 6);
  assert.ok(result.vPaths.length);
  assert.ok(result.vPaths.flat().every(p => [p.x, p.y, p.z].every(Number.isFinite) && p.z <= 0 && p.z >= -8));
  assert.ok(medialCovers(rings, result.vPaths, tan, 0.02));
  for (const p of result.vPaths.flat()) {
    if (p.z < -0.0001) assert.ok(-p.z * tan <= ringClearance(rings, p) + 0.0005, `cone crosses the boundary at ${p.x},${p.y}`);
  }
});

// Real native-bundle input from the review: conditioning cannot preserve it.
test('a real unresolved medial component retains its named refusal', () => {
  const outlines = require('./fixtures/ava-review-fallback.json').layers[0].geometry;
  assert.throws(() => vCarveJob(outlines, options), e =>
    e.code === 'program-unsafe' && /vcarve-numerical-instability/.test(e.message) &&
    /cannot preserve/.test(e.message) && /z=/.test(e.message));
});
