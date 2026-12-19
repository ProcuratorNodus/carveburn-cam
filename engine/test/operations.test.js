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

// Measure raised intervals by travel along the polyline, including the closing edge.
function tabIntervals(pass) {
  const tabs = [];
  let length = 0;
  let tab;
  for (let i = 1; i < pass.length; i++) {
    const a = pass[i - 1];
    const b = pass[i];
    const distance = Math.hypot(b.x - a.x, b.y - a.y);
    if (a.z === -6 && b.z === -4) {
      assert.equal(distance, 0, 'tab ascent must be vertical');
      tab = { start: length, from: b };
    } else if (a.z === -4 && b.z === -6) {
      assert.equal(distance, 0, 'tab descent must be vertical');
      assert.ok(tab);
      tabs.push({ ...tab, end: length, to: a });
      tab = undefined;
    }
    length += distance;
  }
  assert.equal(tab, undefined, 'tab must end before the contour closes');
  return { tabs, length };
}

test('coverage excludes unreachable square corners and includes a reachable middle point', () => {
  const outer = { points: [[0, 0], [4, 0], [4, 4], [0, 4]], closed: true };
  const hole = { points: [], closed: true };
  const radius = 0.75;
  const step = 2;
  // Four legal stationary discs reach the grid points at the edge midpoints.
  const cuts = [[0.75, 2], [2, 0.75], [3.25, 2], [2, 3.25]].map(([x, y]) => [{ x, y }, { x, y }]);
  assert.equal(uncoveredGridPoints(cuts, outer, hole, radius, step), 1, 'only the middle is uncovered');
  const middle = { x: 2, y: 2 };
  assert.equal(uncoveredGridPoints([...cuts, [middle, middle]], outer, hole, radius, step), 0);
});

test('pocket keeps the island of a square with a square hole, along whole segments', async t => {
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
  t.diagnostic(measured);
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

test('tabs: preserve square positions and evenly space eight full-width tabs around the circle', async t => {
  const cam = { camOperation: 'CNC: Vector (path outside)', camToolDia: 3.175, camZDepth: 6, camZStep: 2,
    camTabDepth: 2, camTabWidth: 6, camTabSpace: 40 };
  const square = { points: [[0, 0], [50, 0], [50, 50], [0, 50]], closed: true };
  const squareTabs = tabIntervals(finalPass(await run([square], cam))).tabs;
  const roundPoint = ({ x, y }) => [Number(x.toFixed(4)), Number(y.toFixed(4))];
  // Measured at e0f6481: one tab centered on each straight side of the square.
  assert.deepEqual(squareTabs.map(({ from, to }) => [roundPoint(from), roundPoint(to)]), [
    [[29.5875, -1.5875], [20.4125, -1.5875]],
    [[-1.5875, 20.4125], [-1.5875, 29.5875]],
    [[20.4125, 51.5875], [29.5875, 51.5875]],
    [[51.5875, 29.5875], [51.5875, 20.4125]]
  ]);

  const path = circle(0, 0, 50, 180);
  const output = await run([path], cam);
  const pass = finalPass(output);
  const { tabs, length } = tabIntervals(pass);
  assert.equal(tabs.length, 8, 'the roughly 324 mm contour needs eight tabs at 40 mm spacing');
  assert.ok(pass.every(p => p.z === -4 || p.z === -6));
  for (let i = 0; i < tabs.length; i++) {
    const { start, end } = tabs[i];
    assert.ok(Math.abs(end - start - 9.175) < 1e-6, `tab ${i} has width ${end - start}`);
    const nextStart = i + 1 < tabs.length ? tabs[i + 1].start : tabs[0].start + length;
    assert.ok(Math.abs(nextStart - start - length / 8) < 1e-6, `tab ${i} spacing is ${nextStart - start}`);
    assert.ok(Math.abs(nextStart - start - 40) < 1);
  }
  const unraisedPass = finalPass(await run([path], { ...cam, camTabDepth: 0, camTabWidth: 0, camTabSpace: 0 }));
  assert.ok(Math.abs(tabIntervals(unraisedPass).length - length) < 1e-6, 'tabs retain the contour length');
  assert.ok(unraisedPass.every(p => pass.some(q => p.x === q.x && p.y === q.y)), 'tabs retain the original contour vertices');
  const preview = output.userData.inflated.userData.pretty.getObjectByName('LineMesh2');
  const renderedTabs = preview.children.filter(group => group.children.some(object => object.type === 'Mesh'));
  assert.equal(renderedTabs.length, tabs.length, 'each curved tab has a rendered preview mesh');
  t.diagnostic(`${tabs.length} circle tabs, pitch ${length / tabs.length} mm, width ${tabs[0].end - tabs[0].start} mm; ${squareTabs.length} square tabs`);
});


const square = (x, y, size) => ({ closed: true, points: [[x, y], [x + size, y], [x + size, y + size], [x, y + size]] });
const ring = () => {
  const hole = square(-5, -5, 10);
  hole.points.reverse();
  return [square(-15, -15, 30), hole];
};

test('R-04: maximum recipe stepover sweeps the reachable square ring at final depth', async t => {
  const [outer, hole] = ring();
  const out = await run([outer, hole], { camOperation: 'CNC: Pocket', camToolDia: 3.175,
    camStepover: 100, camZDepth: 2, camZStep: 1 });
  const segs = cutSegments(out).filter(([a, b]) => a.z === -2 && b.z === -2);
  const uncovered = uncoveredGridPoints(segs, outer, hole, 1.5875, 0.5);
  t.diagnostic(`${uncovered} uncovered reachable grid points at 100% recipe stepover`);
  assert.equal(uncovered, 0);
  assert.ok(minDistanceToPolygon(segs, hole.points) >= 1.5875 - 0.01);
  assert.ok(minDistanceToPolygonEdge(segs, outer.points) >= 1.5875 - 0.01);
});

test('R-04: intermediate recipe stepovers cover the square ring at final depth', async t => {
  const [outer, hole] = ring();
  for (const camStepover of [10, 50, 75]) {
    const out = await run([outer, hole], { camOperation: 'CNC: Pocket', camToolDia: 3.175,
      camStepover, camZDepth: 2, camZStep: 1 });
    const segs = cutSegments(out).filter(([a, b]) => a.z === -2 && b.z === -2);
    const uncovered = uncoveredGridPoints(segs, outer, hole, 1.5875, 0.5);
    t.diagnostic(`${uncovered} uncovered reachable grid points at ${camStepover}% recipe stepover`);
    assert.equal(uncovered, 0);
    assert.ok(minDistanceToPolygon(segs, hole.points) >= 1.5875 - 0.01);
    assert.ok(minDistanceToPolygonEdge(segs, outer.points) >= 1.5875 - 0.01);
  }
});

test('R-05: on-line worker tabs include the actual cutter diameter', async t => {
  const out = await run([square(0, 0, 50)], { camOperation: 'CNC: Vector (no offset)', camUnion: 'No',
    camToolDia: 3.175, camZDepth: 6, camZStep: 2, camTabDepth: 2, camTabSpace: 40, camTabWidth: 6 });
  const { tabs } = tabIntervals(finalPass(out));
  assert.ok(tabs.length > 0);
  for (const tab of tabs) {
    const width = tab.end - tab.start;
    t.diagnostic(`raised travel ${width} mm`);
    assert.ok(Math.abs(width - 9.175) < 1e-6, `raised travel ${width} mm, expected 9.175`);
  }
});

for (const [side, limit] of [['outside', 3.4125], ['inside', 6.5875]]) {
  test(`R-06: ${side} worker profile preserves hole polarity`, async () => {
    const out = await run(ring(), { camOperation: `CNC: Vector (path ${side})`, camUnion: 'No',
      camToolDia: 3.175, camZDepth: 2, camZStep: 1, camTabWidth: 0, camTabDepth: 0 });
    const hole = cutSegments(out).flat().filter(p => p.z === -2 && Math.abs(p.x) < 10 && Math.abs(p.y) < 10);
    assert.ok(hole.length > 0);
    assert.equal(Math.max(...hole.map(p => Math.abs(p.x))), limit);
    assert.equal(Math.max(...hole.map(p => Math.abs(p.y))), limit);
  });
}

test('an isolated clockwise browser vector still grows for an outside offset', async () => {
  const path = square(0, 0, 10);
  path.points.reverse();
  const out = await run([path], { camOperation: 'CNC: Vector (path outside)', camUnion: 'No',
    camToolDia: 3.175, camZDepth: 2, camZStep: 1, camTabWidth: 0 });
  const points = cutSegments(out).flat();
  assert.equal(Math.min(...points.map(p => p.x)), -1.5875);
  assert.equal(Math.max(...points.map(p => p.x)), 11.5875);
});

test('R-09: exact-fit square has five reachable grid points even with zero-area centre region', () => {
  const outer = square(0, 0, 4);
  const hole = { points: [], closed: true };
  assert.equal(uncoveredGridPoints([], outer, hole, 2, 2), 5);
  const center = { x: 2, y: 2 };
  assert.equal(uncoveredGridPoints([[center, center]], outer, hole, 2, 2), 0);
});

test('R-09: exact-fit strip has a reachable line of centres', () => {
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 4], [0, 4]] };
  const hole = { points: [], closed: true };
  assert.equal(uncoveredGridPoints([], outer, hole, 2, 2), 11);
  assert.equal(uncoveredGridPoints([[{ x: 2, y: 2 }, { x: 6, y: 2 }]], outer, hole, 2, 2), 0);
});


test('R-09: exact-fit centres coexist with a positive-area centre region', () => {
  // A four-mm-wide arm extends from the right of a wider room.
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 4], [12, 4], [12, 8], [0, 8]] };
  const hole = { points: [], closed: true };
  assert.equal(uncoveredGridPoints([], outer, hole, 2, 2), 26);
  const arm = [{ x: 8, y: 6 }, { x: 10, y: 6 }];
  assert.equal(uncoveredGridPoints([arm], outer, hole, 2, 2), 18);
});

test('R-09: an almost-fit strip narrower than the tool has no reachable centres', () => {
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 3.9999], [0, 3.9999]] };
  assert.equal(uncoveredGridPoints([], outer, { points: [] }, 2, 2), 0);
});

test('R-04: a pocket with an exact-fit arm is covered or explicitly refused', async () => {
  const outer = { closed: true, points: [[0, 0], [8, 0], [8, 4], [12, 4], [12, 8], [0, 8]] };
  let out;
  try {
    out = await run([outer], { camOperation: 'CNC: Pocket', camToolDia: 4, camStepover: 100, camZDepth: 2, camZStep: 1 });
  } catch (error) {
    assert.match(error.message, /reachable centre region/);
    return;
  }
  const segs = cutSegments(out).filter(([a, b]) => a.z === -2 && b.z === -2);
  assert.equal(uncoveredGridPoints(segs, outer, { points: [] }, 2, 2), 0);
});
