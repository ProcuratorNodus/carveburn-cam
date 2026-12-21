// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./support/bowl-data');
const { vTool, box, labelled, run, coneRadius, coneGap } = require('./support/floor-label');
const { contactMargin } = require('../src/floorClearance');
const { cutterGeometry } = require('../src/cutters');
const Clipper = require('../../lib/clipperjs/clipper_unminified');

const rho = h.D / 2, bowl = () => h.bowlTool();
const big = h.rounded(100, 60, 10); // wall at x = 50, bit centres to x = 43.65
const refusals = result => result.checks.filter(c => c.severity === 'error').map(c => c.code);
async function publishes(t, doc, tools, angle = 90, extra = {}) {
  const result = await run(t, doc, tools);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const tool = tools[1];
  const { gap, samples } = coneGap(result, bowl(), doc.layers[0].depthMm, doc.layers[0].geometry,
    extra.radiusAt ?? (u => coneRadius(tool, u)));
  assert.ok(samples > 50);
  assert.ok(gap >= -1e-6, 'cutter clearance to the bowl surface ' + gap);
  return { result, gap };
}
async function refuses(t, doc, tools) {
  const result = await run(t, doc, tools);
  assert.equal(result.ok, false);
  assert.deepEqual(refusals(result), ['floor-carve-outside-flat'], JSON.stringify(result.checks));
  assert.deepEqual(result.files, []);
}

// Independent brute force: the largest cutter radius minus bowl radius over
// heights sampled every 0.0005 mm.
function brute(radiusAt, tip, top) {
  const geometry = cutterGeometry(bowl());
  let best = { marginMm: -Infinity, heightMm: 0 };
  for (let z = 0; z <= top + 1e-9; z += 0.0005) {
    const m = radiusAt(z - tip) - geometry.cuttingRadiusAtHeight(Math.min(z, h.R));
    if (m > best.marginMm + 1e-12) best = { marginMm: m, heightMm: z };
  }
  return best;
}
const shankV = () => vTool(90, tool => {
  tool.cutLengthMm = 2.5;
  tool.envelope = { pilot: false, bearing: false, shank: { diameterMm: 12.7, bottomMm: 2.5, topMm: 40 }, holder: { diameterMm: 30, bottomMm: 40, topMm: 60 } };
});
const radiusOf = tool => u => {
  if (u < 0) return 0;
  let r = Math.min(tool.diameterMm / 2, Math.min(u, tool.cutLengthMm) * Math.tan(tool.angleDeg * Math.PI / 360));
  for (const part of [tool.envelope?.shank, tool.envelope?.holder]) if (part && u >= part.bottomMm && u <= part.topMm) r = Math.max(r, part.diameterMm / 2);
  return r;
};

// The contact height is where the cutter comes closest to the surface: the
// stock top for a 90 degree V at the floor plane, the floor plane for a V tip
// deeper than the flat radius, the shank bottom for a short-cut V. The shank
// never reaches the stock on a published label (job.js toolClearance keeps the
// tip depth within the cut length), so that case is proved here, not end to end.
for (const [name, tool, tip, height] of [
  ['the stock top', vTool(90), 0, 6], ['the stock top with the tip deeper', vTool(90), -1, 6],
  ['the floor plane', vTool(90), -4, 0], ['the shank bottom', shankV(), 0, 2.5], ['a narrow cone, the floor plane', vTool(30), -2, 0]]) {
  test('contact margin matches a 0.0005 mm height sweep: ' + name, () => {
    const exact = contactMargin(tool, bowl(), tip, 6), sweep = brute(radiusOf(tool), tip, 6);
    assert.ok(Math.abs(exact.marginMm - sweep.marginMm) < 2e-3, JSON.stringify({ exact, sweep }));
    assert.ok(exact.marginMm >= sweep.marginMm - 1e-9, 'never below the sweep');
    assert.ok(Math.abs(exact.heightMm - height) < 1e-9, JSON.stringify(exact));
  });
}

test('the reviewer label at x = 41 publishes, with the cone clear of the fillet at every height', async t => {
  for (const right of [40.4, 41, 43.9]) {
    const { gap } = await publishes(t, labelled(big, box(right - 12, -1, 12, 2), { depthLimitMm: 1.5 }), [bowl(), vTool()]);
    if (right === 43.9) assert.ok(gap < 0.2, 'the oracle sees the cone near the wall at the stock top (' + gap + ')');
  }
});

// A 90 degree V ends each stroke at a label corner with its tip at the floor
// plane, so the cone at the stock top (radius 6) reaches x = right + 6 and
// touches the wall at x = 50 when right = 44. A cone cap of 6.35 never binds.
for (const [name, angle, bound] of [['90 degrees', 90, 50 - 6], ['60 degrees', 60, 50 - 6 * Math.tan(Math.PI / 6)]]) {
  for (const half of [0.4, 1, 3]) test(`label ${name}, stroke half-width ${half}: publishes just inside and refuses just outside the analytic contact`, async t => {
    const doc = right => labelled(big, box(right - 12, -half, 12, 2 * half), { angleDeg: angle });
    await publishes(t, doc(bound - 0.1), [bowl(), vTool(angle)]);
    await refuses(t, doc(bound + 0.1), [bowl(), vTool(angle)]);
  });
}

test('30 x 24 mm key tray bowl keeps its label room', async t => {
  const bowlGeometry = h.rounded(30, 24, 8);
  const labels = right => [box(right - 1.5 - 3, -3, 1.5, 6), box(right - 1.5, -3, 1.5, 6)];
  const tool = vTool(60);
  // Two 1.5 mm strokes; the 60 degree cone reaches 6 * tan(30) = 3.46 at the
  // stock top, so the wall at x = 15 is touched at right = 15 - 3.46.
  const edge = 15 - 6 * Math.tan(Math.PI / 6);
  await publishes(t, labelled(bowlGeometry, labels(10.5), { angleDeg: 60 }), [bowl(), tool], 60);
  await refuses(t, labelled(bowlGeometry, labels(edge + 0.15), { angleDeg: 60 }), [bowl(), tool]);
});

// An L-shaped bowl: convex corners rounded at 9 mm (the bit needs 6.35), the
// inside corner at (0, 0) is sharp material poking into the cavity.
function lShape() {
  const L = [[-40, -30], [40, -30], [40, 0], [0, 0], [0, 30], [-40, 30]];
  const grid = [L.map(([x, y]) => ({ X: x * 1e4, Y: y * 1e4 }))];
  const out = (d, paths) => { const o = new Clipper.ClipperOffset(2, 60); o.AddPaths(paths, Clipper.JoinType.jtRound, Clipper.EndType.etClosedPolygon); const r = new Clipper.Paths(); o.Execute(r, d); return r; };
  return { closed: true, points: out(9e4, out(-9e4, grid))[0].map(p => [Math.round(p.X) / 1e4, Math.round(p.Y) / 1e4]) };
}
test('a label next to an inside corner keeps the cone clear of it', async t => {
  const L = lShape();
  // The inside corner (0, 0) pokes into the cavity, so at height z the cavity
  // is farther than rho - bowlRadius(z) from it: at the stock top, 0.
  // Label corner nearest it: (-x, -2). The cone (radius 6 there) fits while
  // sqrt(x * x + 4) > 6.
  const x = 7, near = box(-17, -4, 10, 2), tooNear = box(-15, -4, 10, 2);
  assert.ok(Math.hypot(x, 2) > 6 && Math.hypot(5, 2) < 6);
  await publishes(t, labelled(L, near), [bowl(), vTool()]);
  await refuses(t, labelled(L, tooNear), [bowl(), vTool()]);
});
