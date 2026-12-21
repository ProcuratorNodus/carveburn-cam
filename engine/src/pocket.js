// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const Clipper = require('../../lib/clipperjs/clipper_unminified');
const scale = 10000;

function inset(paths, distance) {
  const co = new Clipper.ClipperOffset(3, 1);
  co.AddPaths(paths, Clipper.JoinType.jtRound, Clipper.EndType.etClosedPolygon);
  const result = new Clipper.Paths();
  co.Execute(result, -distance);
  return result;
}

function centerRows(region) {
  const rows = [];
  for (const ring of region) {
    const xs = ring.map(p => p.X), ys = ring.map(p => p.Y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const x = Math.round((minX + maxX) / 2), y = Math.round((minY + maxY) / 2);
    rows.push([{ X: minX - 1, Y: y }, { X: maxX + 1, Y: y }],
      [{ X: x, Y: minY - 1 }, { X: x, Y: maxY + 1 }]);
  }
  const clip = new Clipper.Clipper();
  clip.AddPaths(rows, Clipper.PolyType.ptSubject, false);
  clip.AddPaths(region, Clipper.PolyType.ptClip, true);
  const tree = new Clipper.PolyTree();
  clip.Execute(Clipper.ClipType.ctIntersection, tree, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  return Clipper.Clipper.OpenPathsFromPolyTree(tree);
}

// Used only when the unchanged worker rejects collapsed centre regions.
// A two-grid-unit erosion reserve keeps exact-fit branches representable.
// This is 0.0002 mm, well within the existing 0.01 mm cutter tolerance.
function collapsedPocket(paths, radius, stepover, depth, stepdown, THREE) {
  const grid = paths.map(p => p.points.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) })));
  const pitch = Math.floor(Math.min(radius, radius * 2 * stepover) * scale);
  if (pitch < 1) throw new Error('Pocket stepover is below worker precision');
  const rings = [];
  let last;
  for (let i = 0; i <= 10000; i++) {
    const region = inset(grid, Math.max(0, radius * scale - 2) + i * pitch);
    if (!region.length) break;
    if (i === 10000) throw new Error('Too many pocket rings');
    last = region;
    for (const ring of region) rings.push([...ring, ring[0]]);
  }
  if (last) rings.push(...centerRows(last));
  const group = new THREE.Group();
  group.userData.toolDia = radius * 2;
  // Inner rings first, retracting between every separate contour/clip.
  rings.reverse();
  for (let pass = 1; pass <= Math.ceil(depth / stepdown); pass++) {
    const z = -Math.min(depth, pass * stepdown);
    for (const ring of rings) {
      const geometry = new THREE.Geometry();
      geometry.vertices = ring.map(p => new THREE.Vector3(p.X / scale, p.Y / scale, z));
      group.add(new THREE.Line(geometry, new THREE.LineBasicMaterial()));
    }
  }
  return group;
}

module.exports = { collapsedPocket };
