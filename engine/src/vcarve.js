// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { MIN_V_DEPTH_MM } = require('./depth-grid');
const units = 390625;
function bundledVCarve(outlines, angleDeg = 60, passDepthMm = 100) {
  const quiet = () => {};
  const context = vm.createContext({ Module: { print: quiet, printErr: quiet },
    console: { log: quiet, warn: quiet, error: quiet } });
  const filename = path.resolve(__dirname, '../../lib/tbfleming/web-cam-cpp.js');
  vm.runInContext(fs.readFileSync(filename, 'utf8'), context, { filename });
  const M = context.Module;
  const blocks = new Set();
  const alloc = size => {
    const ptr = M._malloc(size);
    if (!ptr) fail('program-unsafe', 'V-carve allocation failed');
    blocks.add(ptr);
    return ptr;
  };
  let refs = [];
  try {
    const paths = alloc(outlines.length * 4);
    const sizes = alloc(outlines.length * 4);
    refs = Array.from({ length: 3 }, () => {
      const ptr = alloc(4);
      M.HEAPU32[ptr >> 2] = 0;
      return ptr;
    });
    outlines.forEach((outline, i) => {
      const raw = alloc(outline.length * 16 + 4);
      const aligned = raw + ((raw & 4) ? 4 : 0);
      M.HEAPU32[(paths >> 2) + i] = aligned;
      M.HEAPU32[(sizes >> 2) + i] = outline.length;
      const data = new Float64Array(M.HEAPU32.buffer, aligned, outline.length * 2);
      outline.forEach(([x, y], j) => { data[j * 2] = x * units; data[j * 2 + 1] = y * units; });
    });
    refs.forEach(ref => { M.HEAPU32[ref >> 2] = 0; });
    M.ccall('vCarve', 'void', Array(10).fill('number'),
      [0, 0, paths, outlines.length, sizes, angleDeg, passDepthMm * units, ...refs]);
    const [result, count, resultSizes] = refs.map(ref => M.HEAPU32[ref >> 2]);
    if (result) blocks.add(result);
    if (resultSizes) blocks.add(resultSizes);
    if (!(result && count && resultSizes)) fail('program-unsafe', 'V-carve returned null or zero paths');
    const decoded = [];
    for (let i = 0; i < count; i++) {
      const raw = M.HEAPU32[(result >> 2) + i];
      blocks.add(raw);
      const size = M.HEAPU32[(resultSizes >> 2) + i];
      const aligned = raw + ((raw & 4) ? 4 : 0);
      if (!raw || size < 2 || aligned + size * 24 > M.HEAPU32.byteLength) fail('program-unsafe', 'Invalid V-carve path block');
      const data = new Float64Array(M.HEAPU32.buffer, aligned, size * 3);
      decoded.push(Array.from({ length: size }, (_, j) => ({
        x: data[j * 3] / units, y: data[j * 3 + 1] / units, z: data[j * 3 + 2] / units
      })));
    }
    return decoded;
  } finally {
    // Discover every result allocation before freeing, even on decode failure.
    if (refs.length === 3) {
      const [table, count, lengths] = refs.map(ref => M.HEAPU32[ref >> 2]);
      if (table) {
        blocks.add(table);
        for (let i = 0; i < count; i++) {
          const ptr = M.HEAPU32[(table >> 2) + i];
          if (ptr) blocks.add(ptr);
        }
      }
      if (lengths) blocks.add(lengths);
    }
    for (const ptr of blocks) M._free(ptr);
  }
}

const scale = 10000;
const toGrid = paths => paths.map(path => path.points.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) })));
const fromGrid = paths => paths.map(points => ({ closed: true, points: points.map(p => [p.X / scale, p.Y / scale]) }));

function offset(paths, delta, end = Clipper.EndType.etClosedPolygon) {
  const co = new Clipper.ClipperOffset(3, 1);
  co.AddPaths(paths, Clipper.JoinType.jtRound, end);
  const result = new Clipper.Paths();
  co.Execute(result, delta * scale);
  return result;
}

function difference(subject, clip) {
  const c = new Clipper.Clipper();
  c.AddPaths(subject, Clipper.PolyType.ptSubject, true);
  c.AddPaths(clip, Clipper.PolyType.ptClip, true);
  const result = new Clipper.Paths();
  c.Execute(Clipper.ClipType.ctDifference, result, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  return result;
}

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

// Explicit 0.01 mm lateral tolerance for the flat sweep is unchanged.
function floorCovered(floor, centrePaths, radius, contour, tipRadius, corners = [], spacing = 0) {
  const sweep = offset(centrePaths, radius + 0.01, Clipper.EndType.etOpenRound);
  for (const path of offset(contour, tipRadius + 0.01, Clipper.EndType.etClosedLine)) sweep.push(path);
  if (corners.length) {
    for (const path of offset(corners, spacing / 2, Clipper.EndType.etOpenRound)) sweep.push(path);
  }
  return difference(floor, sweep).length === 0;
}

// Only consecutive, final-depth segments count. Match the writer's XY grid.
function floorLines(lines, depth) {
  const paths = [];
  for (const line of lines) {
    let run = [];
    const flush = () => { if (run.length >= 2) paths.push(run); run = []; };
    for (const p of line) {
      if (Math.abs(p.z + depth) < 0.00001) {
        const point = { X: Math.round(p.x * scale), Y: Math.round(p.y * scale) };
        if (!run.length || point.X !== run.at(-1).X || point.Y !== run.at(-1).Y) run.push(point);
      } else flush();
    }
    flush();
  }
  return paths;
}

function verifyFloor(flatPocket, lines, tipDiameterMm, cornerPaths = [], spacing = 0) {
  const floor = toGrid(flatPocket.geometry);
  if (!floorCovered(floor, floorLines(lines, flatPocket.depthMm), flatPocket.diameterMm / 2,
    floor, tipDiameterMm / 2, floorLines(cornerPaths, flatPocket.depthMm), spacing)) {
    fail('floor-not-cleared', 'The emitted flat paths and V passes leave floor material');
  }
}

// The cone leaves at most 0.05 mm of ridge between adjacent floor passes.
function floorCorners(flatPocket, lines, { angleDeg, tipDiameterMm = 0, passDepthMm }) {
  const spacing = 2 * 0.05 * Math.tan(angleDeg * Math.PI / 360) + tipDiameterMm;
  const floor = toGrid(flatPocket.geometry);
  const sweep = offset(floorLines(lines, flatPocket.depthMm), flatPocket.diameterMm / 2 + 0.01,
    Clipper.EndType.etOpenRound);
  const residue = difference(floor, sweep);
  if (!residue.length) return [];
  // Trace residue boundaries too: these seal row ends and slivers narrower
  // than a row. Never connect disjoint clips across a hole or a flat sweep.
  const paths = residue.map(p => [...p, p[0]]);
  const bounds = residue.flat().reduce((b, p) => [Math.min(b[0], p.X), Math.min(b[1], p.Y),
    Math.max(b[2], p.X), Math.max(b[3], p.Y)], [Infinity, Infinity, -Infinity, -Infinity]);
  // Reserve two writer-grid units so rounding cannot increase the ridge.
  const pitch = Math.floor(spacing * scale) - 2;
  if (pitch < 1) fail('floor-not-cleared', 'V floor spacing is below writer resolution');
  const rows = [];
  for (let y = bounds[1]; y <= bounds[3]; y += pitch) {
    rows.push([{ X: bounds[0] - 1, Y: y }, { X: bounds[2] + 1, Y: y }]);
  }
  const clip = new Clipper.Clipper();
  clip.AddPaths(rows, Clipper.PolyType.ptSubject, false);
  clip.AddPaths(residue, Clipper.PolyType.ptClip, true);
  const tree = new Clipper.PolyTree();
  clip.Execute(Clipper.ClipType.ctIntersection, tree, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  for (const path of Clipper.Clipper.OpenPathsFromPolyTree(tree)) paths.push(path);
  const deepest = paths.filter(p => p.length >= 2).map(line => line.map(p =>
    ({ x: p.X / scale, y: p.Y / scale, z: -flatPocket.depthMm })));
  verifyFloor(flatPocket, lines, tipDiameterMm, deepest, spacing);
  const step = Math.floor(passDepthMm * scale + 1e-7) / scale;
  const passes = Math.ceil(flatPocket.depthMm / step);
  if (!(step > 0) || passes > 10000) fail('field-invalid', 'Too many V floor passes');
  const result = [];
  for (let pass = 1; pass <= passes; pass++) {
    const z = -Math.floor(Math.min(pass * step, flatPocket.depthMm) * scale + 1e-7) / scale;
    for (const line of deepest) result.push(line.map(p => ({ ...p, z })));
  }
  return result;
}

function splitAtZ(line, z) {
  const result = [];
  for (let i = 0; i < line.length; i++) {
    const b = line[i], a = line[i - 1];
    if (a && (a.z - z) * (b.z - z) < 0) {
      const f = (z - a.z) / (b.z - a.z);
      result.push({ x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y), z });
    }
    result.push(b);
  }
  return result;
}

const signedArea = points => points.reduce((sum, [x, y], i) => {
  const [nx, ny] = points[(i + 1) % points.length];
  return sum + x * ny - nx * y;
}, 0);

// Each node encloses complete closed edges; splitting never changes an edge.
// Indexes belong to one operation and never cache caller geometry across jobs.
function edgeTree(rings) {
  const entries = rings.flatMap(points => points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    return { a, b, box: [Math.min(a[0], b[0]), Math.min(a[1], b[1]),
      Math.max(a[0], b[0]), Math.max(a[1], b[1])] };
  }));
  function build(edges) {
    const box = edges.reduce((b, e) => [Math.min(b[0], e.box[0]), Math.min(b[1], e.box[1]),
      Math.max(b[2], e.box[2]), Math.max(b[3], e.box[3])], [Infinity, Infinity, -Infinity, -Infinity]);
    if (edges.length <= 12) return { box, edges };
    const axis = box[2] - box[0] > box[3] - box[1] ? 0 : 1;
    edges.sort((a, b) => a.a[axis] + a.b[axis] - b.a[axis] - b.b[axis]);
    const mid = edges.length >> 1;
    return { box, left: build(edges.slice(0, mid)), right: build(edges.slice(mid)) };
  }
  return build(entries);
}

function nearbyEdges(tree, x0, y0, x1, y1, result) {
  const b = tree.box;
  if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) return;
  if (tree.edges) { for (const edge of tree.edges) result.push(edge); return; }
  nearbyEdges(tree.left, x0, y0, x1, y1, result);
  nearbyEdges(tree.right, x0, y0, x1, y1, result);
}

// L-infinity distance to an enclosing box is a lower bound on Euclidean
// distance to any enclosed edge. The slack also keeps near-equal FP bounds.
function nearestEdge(tree, p) {
  let best = Infinity;
  const slack = 1e-9 * (1 + Math.abs(p.x) + Math.abs(p.y));
  const lower = b => Math.max(0, b[0] - p.x, p.x - b[2], b[1] - p.y, p.y - b[3]);
  function visit(node) {
    if (lower(node.box) > best + slack) return;
    if (node.edges) {
      for (const { a, b } of node.edges) best = Math.min(best, edgeDistance(p, a, b));
    } else if (lower(node.left.box) < lower(node.right.box)) {
      visit(node.left); visit(node.right);
    } else { visit(node.right); visit(node.left); }
  }
  visit(tree);
  return best;
}

function inside(points, p, tree = edgeTree([points])) {
  // Keep the original directed interpolation, including its boundary rounding.
  // A horizontal ray can only meet edges whose boxes contain its Y and extend
  // to its right. Widen the ray for floating arithmetic at a box boundary.
  const slack = 1e-9 * (1 + Math.abs(p.x) + Math.abs(p.y));
  const edges = [];
  nearbyEdges(tree, p.x - slack, p.y - slack, Infinity, p.y + slack, edges);
  let result = false;
  for (const { a: [ax, ay], b: [bx, by] } of edges) {
    if ((ay > p.y) !== (by > p.y) && p.x < (bx - ax) * (p.y - ay) / (by - ay) + ax) result = !result;
  }
  return result;
}

// Distance to a fixed segment is convex along a moving centre. Subtracting
// the linearly varying cone radius stays convex, so ternary bracketing finds
// its minimum, including endpoint/projection transitions. Reserve grid error.
function edgeDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / (dx * dx + dy * dy) || 0));
  return Math.hypot(p.x - a[0] - t * dx, p.y - a[1] - t * dy);
}
// A unit support plane separates the whole fixed edge from the cone at
// BOTH move endpoints. Signed plane distance minus the linear cone radius is
// affine, hence its endpoint minimum bounds every moving cutter position.
// Reserve more than the 48-step solver's maximum unsearched-interval error:
// (2/3)^48 / 2 < 1.8e-9 times its Lipschitz constant. Extra scale slack
// covers support dot products and cancellation; uncertain cases use the solver.
function supportSafe(a, b, u, v, tan, tip, margin) {
  const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
  const dx = v[0] - u[0], dy = v[1] - u[1];
  const t = Math.max(0, Math.min(1, ((x - u[0]) * dx + (y - u[1]) * dy) / (dx * dx + dy * dy) || 0));
  const nx = x - u[0] - t * dx, ny = y - u[1] - t * dy;
  const length = Math.hypot(nx, ny);
  // A vanishing normal cannot give a reliable normalized floating bound.
  if (!(length >= 1e-12)) return false;
  const h = Math.max(nx * u[0] + ny * u[1], nx * v[0] + ny * v[1]);
  const lipschitz = Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.z - a.z) * tan;
  const magnitude = Math.max(...[a, b].map(p => Math.abs(p.x) + Math.abs(p.y)),
    Math.abs(u[0]) + Math.abs(u[1]), Math.abs(v[0]) + Math.abs(v[1]));
  const slack = 1e-7 * (1 + lipschitz) + 1e-12 * magnitude;
  return [a, b].every(p => (nx * p.x + ny * p.y - h) / length + p.z * tan - tip >=
    -0.0005 + margin + slack);
}
const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
// One whole move against the contours, to 0.0005 mm less the margin.
function moveClear(tree, a, b, tan, tip, margin) {
  if (a.z === 0 && b.z === 0) return true;
  // A linearly varying cone fits within the segment box expanded by its
  // largest radius. Disjoint edge boxes cannot constrain this move. Reserve
  // more than the old 48-step search's Lipschitz error (width < 4e-9), plus
  // arithmetic slack, so even its conservative rejection remains unchanged.
  const pad = tip - Math.min(a.z, b.z) * tan + margin + 0.000001 +
    (Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.z - a.z) * tan) * 1e-7;
  const x0 = Math.min(a.x, b.x) - pad, x1 = Math.max(a.x, b.x) + pad;
  const y0 = Math.min(a.y, b.y) - pad, y1 = Math.max(a.y, b.y) + pad;
  const candidates = [];
  nearbyEdges(tree, x0, y0, x1, y1, candidates);
  for (const { a: u, b: v, box } of candidates) {
    if (box[0] > x1 || box[2] < x0 || box[1] > y1 || box[3] < y0) continue;
    if (supportSafe(a, b, u, v, tan, tip, margin)) continue;
    const gap = t => { const p = lerp(a, b, t); return edgeDistance(p, u, v) - tip + p.z * tan; };
    let lo = 0, hi = 1;
    for (let i = 0; i < 48; i++) {
      const l = (2 * lo + hi) / 3, r = (lo + 2 * hi) / 3;
      if (gap(l) < gap(r)) hi = r; else lo = l;
    }
    // Lipschitz bound on the unsearched interval makes this a whole-segment
    // check rather than a finite set of samples.
    const error = (Math.hypot(b.x - a.x, b.y - a.y) + Math.abs(b.z - a.z) * tan) * (hi - lo) / 2;
    if (Math.min(gap(0), gap(1), gap((lo + hi) / 2) - error) < -0.0005 + margin) return false;
  }
  return true;
}

function clearSegments(lines, outlines, tan, tip, reserveQuantum = false) {
  // XY rounding moves a centre by at most sqrt(2)/2 quanta;
  // reserve Z rounding as well, although pass depths round toward stock.
  const margin = reserveQuantum ? (Math.SQRT2 + tan) * 0.00005 : 0;
  const tree = edgeTree(outlines.map(o => o.points));
  const clearance = p => nearestEdge(tree, p);
  const cap = p => {
    const distance = clearance(p);
    if (tip - p.z * tan <= distance + 0.0002 - margin) return p;
    return { ...p, z: Math.max(p.z, -Math.max(0, (distance - tip) / tan)) };
  };
  const safe = (a, b) => moveClear(tree, a, b, tan, tip, margin);
  function append(result, a, b, level = 0) {
    if (safe(a, b)) { result.push(b); return; }
    if (level >= 24) fail('program-unsafe', 'Cannot certify V cutter segment clearance');
    const mid = cap(lerp(a, b, 0.5));
    append(result, a, mid, level + 1);
    append(result, mid, b, level + 1);
  }
  return lines.map(line => {
    const result = [cap(line[0])];
    for (let i = 1; i < line.length; i++) append(result, result.at(-1), cap(line[i]));
    return result;
  });
}

// Rows added after the coverage proof cannot uncover anything, so clearance is
// what they still owe. This is the test every certified move has passed. The
// rows already sit on the writer's XYZ grid, so they need no rounding reserve.
function rowsClear(rows, outlines, angleDeg, tipDiameterMm = 0) {
  const tree = edgeTree(outlines.map(o => o.points)), tan = Math.tan(angleDeg * Math.PI / 360);
  return rows.every(line => line.every((p, i) => !i || moveClear(tree, line[i - 1], p, tan, tipDiameterMm / 2, 0)));
}

// Winding number of a point against closed rings (outers positive, holes negative).
function windingNumber(rings, x, y, tree = edgeTree(rings)) {
  const edges = [], slack = 1e-9 * (1 + Math.abs(x) + Math.abs(y));
  nearbyEdges(tree, x - slack, y - slack, Infinity, y + slack, edges);
  let w = 0;
  for (const { a: [ax, ay], b: [bx, by] } of edges) {
    const side = (bx - ax) * (y - ay) - (x - ax) * (by - ay);
    if (ay <= y) { if (by > y && side > 0) w++; } else if (by <= y && side < 0) w--;
  }
  return w;
}

function ringDistance(rings, x, y, tree = edgeTree(rings)) {
  return nearestEdge(tree, { x, y });
}

// The bundle's exterior Voronoi edges between nearly parallel sites end at a
// vertex thousands of millimetres away. The bundle keeps an edge when its
// straight chord crosses filled area, so such an edge is emitted whole: far
// points, with depths beyond the span limit (which lifts the span above the
// stock top). A genuine medial point is inside the glyph and its cone radius
// equals its clearance. Drop every segment with a point that is not finite,
// above the stock, outside the glyph, or cutting deeper than its clearance by
// more than OVER_DEPTH_MM. Runs keep the bundle's z=0 retract ends.
const OUTSIDE_MM = 0.001, OVER_DEPTH_MM = 0.05;
// 5400 mm * 390625 units stays below the bundle's signed 32-bit coordinate range.
const WIDE_PASS_MM = 5400;
function stripMedial(rings, lines, tan) {
  const tree = edgeTree(rings);
  const bad = p => {
    if (![p.x, p.y, p.z].every(Number.isFinite) || p.z > 0) return true;
    const d = ringDistance(rings, p.x, p.y, tree);
    if (windingNumber(rings, p.x, p.y, tree) === 0 && d > OUTSIDE_MM) return true;
    return -p.z * tan > d + OVER_DEPTH_MM;
  };
  const result = [];
  for (const line of lines) {
    const flags = line.map(bad);
    const segmentBad = i => flags[i - 1] || flags[i] || bad({
      x: (line[i - 1].x + line[i].x) / 2, y: (line[i - 1].y + line[i].y) / 2,
      z: (line[i - 1].z + line[i].z) / 2 });
    if (!flags.some(Boolean) && line.every((_, i) => !i || !segmentBad(i))) { result.push(line); continue; }
    let run = [];
    const flush = () => {
      if (run.length >= 2) {
        if (run[0].z !== 0) run.unshift({ x: run[0].x, y: run[0].y, z: 0 });
        if (run.at(-1).z !== 0) run.push({ x: run.at(-1).x, y: run.at(-1).y, z: 0 });
        result.push(run);
      }
      run = [];
    };
    for (let i = 0; i < line.length; i++) {
      if (i && segmentBad(i)) flush();
      if (!flags[i]) run.push(line[i]);
    }
    flush();
  }
  return result;
}

// Each node encloses complete segments and records their largest cone radius.
// The final proof builds one tree and shares it across every component group.
function coneTree(lines, tan) {
  const entries = [];
  let magnitude = 0;
  for (const line of lines) for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], reach = Math.max(-a.z, -b.z, 0) * tan;
    entries.push({ a, b, reach });
    magnitude = Math.max(magnitude, Math.abs(a.x), Math.abs(a.y), Math.abs(b.x), Math.abs(b.y), reach);
  }
  function build(cones) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, reach = 0;
    for (const { a, b, reach: r } of cones) {
      x0 = Math.min(x0, a.x, b.x); x1 = Math.max(x1, a.x, b.x);
      y0 = Math.min(y0, a.y, b.y); y1 = Math.max(y1, a.y, b.y);
      reach = Math.max(reach, r);
    }
    const node = { x0, y0, x1, y1, reach };
    if (cones.length <= 12) return Object.assign(node, { cones });
    const axis = x1 - x0 > y1 - y0 ? 'x' : 'y';
    cones.sort((p, q) => p.a[axis] + p.b[axis] - q.a[axis] - q.b[axis]);
    const mid = cones.length >> 1;
    return Object.assign(node, { left: build(cones.slice(0, mid)), right: build(cones.slice(mid)) });
  }
  return { root: build(entries), magnitude, tan };
}

// The original 40-step narrow phase: an upper bound on the cone's minimum.
function coneGap({ a, b }, x, y, tan) {
  const f=t=>Math.hypot(a.x+(b.x-a.x)*t-x,a.y+(b.y-a.y)*t-y)+(a.z+(b.z-a.z)*t)*tan;
  let lo=0,hi=1;
  for(let k=0;k<40;k++) {
    const l=(2*lo+hi)/3,r=(lo+2*hi)/3;
    if(f(l)<f(r)) hi=r; else lo=l;
  }
  return Math.min(f(0),f(1),f((lo+hi)/2));
}

// Every value coneGap can return is a centre distance minus a radius. It is
// therefore at least the distance to the segment (or to any enclosing box)
// minus the largest radius there. Skip a cone only when that bound exceeds
// the smallest value measured so far, plus arithmetic slack: the result is
// the exhaustive minimum, bit for bit, whatever the visiting order.
function nearestCone({ root, magnitude, tan }, x, y) {
  let best = Infinity;
  const slack = 1e-9 * (1 + Math.abs(x) + Math.abs(y) + magnitude);
  const lower = n => {
    const dx = Math.max(0, n.x0 - x, x - n.x1), dy = Math.max(0, n.y0 - y, y - n.y1);
    return Math.sqrt(dx * dx + dy * dy) - n.reach;
  };
  function visit(node, bound) {
    if (bound > best + slack) return;
    if (node.cones) {
      for (const cone of node.cones) {
        if (edgeDistance({ x, y }, [cone.a.x, cone.a.y], [cone.b.x, cone.b.y]) - cone.reach > best + slack) continue;
        best = Math.min(best, coneGap(cone, x, y, tan));
      }
      return;
    }
    const left = lower(node.left), right = lower(node.right);
    if (left < right) { visit(node.left, left); visit(node.right, right); }
    else { visit(node.right, right); visit(node.left, left); }
  }
  visit(root, lower(root));
  return best;
}

// Distance to a union of cone footprints is 1-Lipschitz in the boundary
// point. A midpoint distance plus half the interval length bounds EVERY
// point of that interval. Subdivide until proved, or refuse conservatively.
// Ternary evaluations give upper bounds on the minimum (safe for coverage).
function medialCovers(rings, lines, tan, gap = 0.02, witness, tree = coneTree(lines, tan)) {
  let worst={gapMm:-Infinity,at:null}, ok=true;
  function interval(u,v,level=0) {
    const x=(u[0]+v[0])/2,y=(u[1]+v[1])/2;
    const d=nearestCone(tree,x,y);
    if(d>worst.gapMm) worst={gapMm:d,at:[x,y]};
    const half=Math.hypot(v[0]-u[0],v[1]-u[1])/2;
    if(d+half<=gap) return true;
    if(d>gap || level>=20) return false;
    const m=[x,y];
    const left=interval(u,m,level+1),right=interval(m,v,level+1);
    return left && right;
  }
  for(const pts of rings) for(let i=0;i<pts.length;i++) {
    const u=pts[i],v=pts[(i+1)%pts.length];
    const n=Math.max(1,Math.ceil(Math.hypot(v[0]-u[0],v[1]-u[1])/.1));
    for(let k=0;k<n;k++) {
      const a=[u[0]+(v[0]-u[0])*k/n,u[1]+(v[1]-u[1])*k/n];
      const b=[u[0]+(v[0]-u[0])*(k+1)/n,u[1]+(v[1]-u[1])*(k+1)/n];
      if(!interval(a,b)) { ok=false; if(!witness) return false; }
    }
  }
  if(witness) Object.assign(witness,worst);
  return ok;
}

// Rounded, nearly coincident sites can destabilise the bundle's parabola
// projection (reference vCarve.cpp:132-148). Retry only a failed component,
// removing joins below two writer-grid units. Certify both region directions
// so cleanup cannot silently erase a stroke or enlarge a counter.
function componentVCarve(group, angleDeg, maxDepth) {
  const run = paths => bundledVCarve(paths.map(p => p.points), angleDeg, maxDepth);
  // A medial point lies inside its glyph's bounding box and its cone radius
  // cannot exceed half the box diagonal. Points beyond either are exterior
  // edges (see stripMedial), even when a span lift left their Z at or below 0.
  const box = group.flatMap(p => p.points).reduce((b, [x, y]) =>
    [Math.min(b[0], x), Math.max(b[1], x), Math.min(b[2], y), Math.max(b[3], y)], [Infinity, -Infinity, Infinity, -Infinity]);
  const reach = Math.hypot(box[1] - box[0], box[3] - box[2]) / 2 + 0.01;
  const coneTan = Math.tan(angleDeg * Math.PI / 360);
  const rings = group.map(p => p.points);
  const tree = edgeTree(rings);
  const invalid = paths => !paths.length || paths.some(line => line.some(p =>
    ![p.x, p.y, p.z].every(Number.isFinite) || p.z > 0 ||
    p.x < box[0] - 0.01 || p.x > box[1] + 0.01 || p.y < box[2] - 0.01 || p.y > box[3] + 0.01 ||
    -p.z * coneTan > reach ||
    (windingNumber(rings,p.x,p.y,tree) === 0 && ringDistance(rings,p.x,p.y,tree) > OUTSIDE_MM) ||
    -p.z * coneTan > ringDistance(rings,p.x,p.y,tree) + OVER_DEPTH_MM));
  let raw = run(group);
  if (!invalid(raw)) return raw;
  const original = toGrid(group);
  const cleaned = Clipper.Clipper.CleanPolygons(original, 2);
  const changed = cleaned.some((p, i) => p.length !== original[i].length);
  if (changed && cleaned.every((p, i) => p.length >= 3 &&
      Math.sign(Clipper.Clipper.Area(p)) === Math.sign(Clipper.Clipper.Area(original[i]))) &&
      !difference(original, offset(cleaned, 0.0002)).length &&
      !difference(cleaned, offset(original, 0.0002)).length) {
    raw = run(fromGrid(cleaned));
  }
  // Still invalid: the bundle emitted far exterior edges (see stripMedial).
  // Re-run with the deepest pass depth its integer coordinates allow, so no
  // span is lifted, strip the edges that are not medial, and accept the rest
  // only when the original boundary is still covered by cone footprints.
  if (invalid(raw)) {
    const rings = group.map(p => p.points), tan = coneTan;
    const stripped = stripMedial(rings, bundledVCarve(rings, angleDeg, WIDE_PASS_MM), tan);
    if (stripped.length && !invalid(stripped) && medialCovers(rings, stripped, tan)) return Object.assign(stripped, { repaired: true });
  }
  // A physically impossible depth from finite XY is a bundle numerical
  // failure. Small positive/nonfinite corruption retains the strict decoder
  // diagnostic. Never reuse, clamp or emit any invalid graph.
  for (const line of raw) for (const p of line) {
    if ([p.x, p.y, p.z].every(Number.isFinite) && p.z > maxDepth) {
      fail('program-unsafe',
        `vcarve-numerical-instability: V-carve medial graph is numerically unstable at x=${p.x}, y=${p.y}, z=${p.z} mm; cannot preserve this contour`);
    }
  }
  if (invalid(raw)) {
    const p = raw.flat().find(p => invalid([[p]])) || {x:NaN,y:NaN,z:NaN};
    fail('program-unsafe', `vcarve-numerical-instability: rejected V-carve component at x=${p.x}, y=${p.y}, z=${p.z} mm; cannot preserve this contour`);
  }
  return Object.assign(raw, { repaired: true });
}

// The bundle can leave a boundary strip uncut where its sites are far apart.
// Only after the final coverage proof refuses, rebuild the refused groups once
// with sites at most RETRY_SITE_MM apart and run the same complete proof
// again. The sites only steer the bundle: clearance, floor and proof keep the
// original outlines. See NOTES-PERFORMANCE.md for the bound.
const RETRY_SITE_MM = 0.1, RETRY_GROUPS = 64, RETRY_SITES = 20000;
const edgeSites = (a, b) => Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / RETRY_SITE_MM));
const siteCount = group => group.reduce((n, { points }) =>
  points.reduce((m, a, i) => m + edgeSites(a, points[(i + 1) % points.length]), n), 0);
function finerSites(group) {
  return group.map(path => ({ ...path, points: path.points.flatMap((a, i) => {
    const b = path.points[(i + 1) % path.points.length];
    const n = edgeSites(a, b);
    return Array.from({ length: n }, (_, k) => k ? [0, 1].map(axis =>
      Math.round((a[axis] + (b[axis] - a[axis]) * k / n) * scale) / scale) : a);
  }) }));
}

// The proof needs every group, so one that cannot gain a site, or a set past
// the bound, leaves nothing worth rebuilding. Count first: no finer contour
// is built for a set that is then refused.
function planRetry(groups, refused) {
  const count = group => group.reduce((n, path) => n + path.points.length, 0);
  if (refused.length > RETRY_GROUPS) return;
  const sites = refused.map(i => siteCount(groups[i]));
  if (sites.some((n, k) => n === count(groups[refused[k]]))) return;
  if (sites.reduce((sum, n) => sum + n, 0) > RETRY_SITES) return;
  return new Map(refused.map(i => [i, finerSites(groups[i])]));
}

// The bundle drops the medial branch into a corner wider than about 137
// degrees. Where the first passes leave such a corner uncovered, cut its
// bisector: as long as the cone touches both edges, that line is the missing
// branch. A corner that is already covered gets nothing, which keeps every job
// that passes the proof unchanged. See NOTES-PERFORMANCE.md.
const SHALLOW_TURN_DEG = 43, COVER_MM = 0.02;
function cornerCuts(groups, tree, tan, tip, floorDepth) {
  const cuts = [], shallow = Math.cos(SHALLOW_TURN_DEG * Math.PI / 180);
  for (const group of groups) {
    let edges;
    for (const { points } of group) for (const [i, c] of points.entries()) {
      // Filled area is on the left of every ring, so a left turn is convex.
      const a = points.at(i - 1), b = points[(i + 1) % points.length];
      const inLength = Math.hypot(c[0] - a[0], c[1] - a[1]), outLength = Math.hypot(b[0] - c[0], b[1] - c[1]);
      if (!(inLength > 0 && outLength > 0)) continue;
      const ux = (c[0] - a[0]) / inLength, uy = (c[1] - a[1]) / inLength;
      const vx = (b[0] - c[0]) / outLength, vy = (b[1] - c[1]) / outLength;
      const cos = ux * vx + uy * vy;
      if (ux * vy - uy * vx <= 0 || cos < shallow || nearestCone(tree, c[0], c[1]) <= COVER_MM) continue;
      edges ??= edgeTree(group.map(p => p.points));
      const dx = vx - ux, dy = vy - uy, length = Math.hypot(dx, dy);
      const sin = Math.sqrt((1 + cos) / 2);
      const at = s => ({ x: c[0] + dx / length * s, y: c[1] + dy / length * s });
      // The points of contact move along the edges by this much of the bisector.
      // They may pass an end by the 0.0002 mm that clearance allows.
      const along = Math.sqrt((1 - cos) / 2);
      const end = cornerReach(edges, a, c, b, at, sin,
        Math.min((floorDepth * tan + tip) / sin, (Math.min(inLength, outLength) + 0.0002) / along));
      const start = tip / sin;
      if (end * sin - tip < MIN_V_DEPTH_MM * tan) continue;
      cuts.push([{ ...at(start), z: 0 }, { ...at(end), z: Math.max(-floorDepth, (tip - end * sin) / tan) }]);
    }
  }
  return cuts;
}

// How far along the bisector the cone touching both corner edges reaches
// before it first meets another edge, within the 0.0002 mm that clearance
// allows. Each edge's distance minus the cone radius is convex along the
// bisector, so its minimum brackets the first crossing.
// That distance has no side. The line stays in the filled area because it stops
// before any edge it would cross, and the distance to that edge falls to zero.
// Where the cone is no wider at the crossing than WEB_MM, the tolerance and the
// writer's rounding could carry the line over the edge, so there is no cut.
const WEB_MM = 0.0005;
function cornerReach(tree, a, c, b, at, sin, limit) {
  let end = limit;
  const far = at(end), pad = end * sin + 0.001, edges = [];
  nearbyEdges(tree, Math.min(c[0], far.x) - pad, Math.min(c[1], far.y) - pad,
    Math.max(c[0], far.x) + pad, Math.max(c[1], far.y) + pad, edges);
  for (const { a: u, b: v } of edges) {
    if (u === a && v === c || u === c && v === b) continue;
    if (Math.abs(crossing(c, far, u, v)) * sin < WEB_MM) return 0;
    const gap = s => edgeDistance(at(s), u, v) - s * sin + 0.0002;
    let lo = 0, hi = end;
    for (let i = 0; i < 48; i++) {
      const l = (2 * lo + hi) / 3, r = (lo + 2 * hi) / 3;
      if (gap(l) < gap(r)) hi = r; else lo = l;
    }
    const lowest = gap(end) < gap(hi) ? end : hi;
    if (gap(lowest) >= 0) continue;
    let clear = 0, met = lowest;
    for (let i = 0; i < 48; i++) {
      const mid = (clear + met) / 2;
      if (gap(mid) < 0) met = mid; else clear = mid;
    }
    end = clear;
  }
  return end;
}

// Where the line from c through p meets the segment uv, as a distance from c.
function crossing(c, p, u, v) {
  const length = Math.hypot(p.x - c[0], p.y - c[1]);
  const dx = (p.x - c[0]) / length, dy = (p.y - c[1]) / length;
  const [[su, hu], [sv, hv]] = [u, v].map(([x, y]) =>
    [(x - c[0]) * dx + (y - c[1]) * dy, (y - c[1]) * dx - (x - c[0]) * dy]);
  if (hu * hv > 0) return Infinity;
  return hu === hv ? Math.min(su, sv) : su + (sv - su) * hu / (hu - hv);
}

function vCarveJob(outlines, options) {
  const { angleDeg, bitDiameterMm, tipDiameterMm = 0, cutLengthMm,
    depthLimitMm, stockThicknessMm, minFloorMm, passDepthMm, flatToolDiameterMm } = options;
  if (![angleDeg, bitDiameterMm, cutLengthMm, stockThicknessMm, passDepthMm].every(n => Number.isFinite(n) && n > 0) ||
      angleDeg >= 180 || !Number.isFinite(tipDiameterMm) || tipDiameterMm < 0 || tipDiameterMm >= bitDiameterMm ||
      !Number.isFinite(minFloorMm) || minFloorMm < 0 || stockThicknessMm <= minFloorMm || passDepthMm < MIN_V_DEPTH_MM ||
      depthLimitMm !== undefined && !(Number.isFinite(depthLimitMm) && depthLimitMm > 0) ||
      flatToolDiameterMm !== undefined && !(Number.isFinite(flatToolDiameterMm) && flatToolDiameterMm > 0)) {
    fail('field-invalid', `Invalid V-carve dimensions or pass depth (pass depth must be at least ${MIN_V_DEPTH_MM} mm)`);
  }
  const tan = Math.tan(angleDeg * Math.PI / 360);
  const reach = Math.min(cutLengthMm, (bitDiameterMm - tipDiameterMm) / (2 * tan));
  // Normalise decimal arithmetic noise before comparing, without rounding reach to the writer grid.
  const decimal = n => Number(n.toPrecision(15));
  const limits = [[depthLimitMm === undefined ? Infinity : decimal(depthLimitMm), 'look'], [decimal(stockThicknessMm - minFloorMm), 'stock'], [decimal(reach), 'bit']];
  const [limitMm, limitedBy] = limits.reduce((a, b) => b[0] < a[0] ? b : a);
  if (limitMm < MIN_V_DEPTH_MM) fail('field-invalid', `V-carve limit must be at least ${MIN_V_DEPTH_MM} mm (writer depth resolution)`);
  const points = outlines.flatMap(path => path.points);
  if (!points.length || points.some(p => p.length !== 2 || p.some(n => !Number.isFinite(n) || Math.abs(n) * units > 1e9))) {
    fail('field-invalid', 'V-carve outlines exceed the bundled coordinate range');
  }
  const bounds = points.reduce((b, [x, y]) => [Math.min(b[0], x), Math.max(b[1], x), Math.min(b[2], y), Math.max(b[3], y)], [Infinity, -Infinity, Infinity, -Infinity]);
  const maxDepth = Math.hypot(bounds[1] - bounds[0], bounds[3] - bounds[2]) / tan + 1;
  if (maxDepth * units > 2e9) fail('field-invalid', 'V-carve angle and size exceed the bundled depth range');
  // Distant sites in the bundled Voronoi parabola linearizer can overflow
  // its signed integer XYZ intermediates. Disjoint filled components do not
  // share a medial graph: call the bundle separately, retaining each hole
  // with its nearest enclosing outer (including nested filled islands).
  const polygonTrees = new WeakMap();
  const contains = (points, p) => {
    if (!polygonTrees.has(points)) polygonTrees.set(points, edgeTree([points]));
    return inside(points, p, polygonTrees.get(points));
  };
  const outers = outlines.filter(p => signedArea(p.points) > 0);
  const groups = outers.map(outer => [outer]);
  for (const hole of outlines.filter(p => signedArea(p.points) < 0)) {
    const p = { x: hole.points[0][0], y: hole.points[0][1] };
    const owner = outers.reduce((best, outer, i) => contains(outer.points, p) &&
      (best < 0 || signedArea(outer.points) < signedArea(outers[best].points)) ? i : best, -1);
    if (owner < 0) fail('program-unsafe', 'V-carve hole has no enclosing filled contour');
    groups[owner].push(hole);
  }
  const build = group => componentVCarve(group, angleDeg, maxDepth);
  const job = { outlines, groups, contains, tan, tipDiameterMm, limitMm, limitedBy, passDepthMm, flatToolDiameterMm };
  const components = groups.map(build);
  const first = carveComponents(job, components);
  if (!first.refusal) return first.carved;
  const finer = planRetry(groups, first.refused);
  if (!finer) throw first.refusal;
  let next;
  try {
    next = carveComponents(job, components.map((lines, i) => finer.has(i) ? build(finer.get(i)) : lines), first);
  } catch (error) {
    // A named refusal of the finer graph leaves the first answer standing.
    if (!error.code) throw error;
  }
  if (!next || next.refusal) throw first.refusal;
  return { ...next.carved, coverageRetry: { groups: first.refused, gapMm: next.gapMm } };
}

// Every pass of the cleared lines, and the segments of the deepest one as the
// writer rounds them.
function roundedPasses(cleared, passDepthMm, tipRaise) {
  const deepest = cleared.reduce((d, line) => line.reduce((m, p) => Math.max(m, -p.z), d), 0);
  const step = Math.floor(passDepthMm * 1e4) / 1e4;
  const passes = Math.ceil(deepest / step);
  if (passes > 10000) fail('field-invalid', 'Too many V-carve passes');
  const vPaths = [];
  for (let pass = 1; pass <= passes; pass++) {
    const depth = Math.min(pass * step, deepest);
    for (const line of cleared) vPaths.push(line.map(p => ({ ...p,
      z: -Math.floor(Math.min(-p.z, depth) * 1e4 + 1e-7) / 1e4 })));
  }
  // Last-depth passes dominate earlier footprints. Match the writer XY
  // and already quantized Z; include floor contours and the actual tip.
  const final = vPaths.slice(-cleared.length).flatMap(line => line.slice(1).flatMap((b,i) => {
    const a=line[i];
    // A Z0 traverse removes no stock, even with a flat tip. Endpoints on
    // the surface bound the closure of an adjoining below-surface cut.
    if (a.z >= 0 && b.z >= 0) return [];
    return [[a,b].map(p=>({x:Number(p.x.toFixed(4)),y:Number(p.y.toFixed(4)),z:p.z-tipRaise}))];
  }));
  return { vPaths, final };
}

// One complete V job from its medial components. A failed proof is returned
// with the indexes of its groups; every other refusal is thrown. earlier is a
// previous answer for the same job: the floor depends only on the outlines,
// and a kept component keeps its cleared lines while the reserve is the same.
function carveComponents(job, components, earlier) {
  const { outlines, groups, contains, tan, tipDiameterMm, limitMm, limitedBy, passDepthMm, flatToolDiameterMm } = job;
  // Only a repaired graph reserves clearance for writer rounding. That guards
  // against cutting outside a contour; the coverage proof below reads the
  // rounded passes themselves, so it needs no reserve and runs for every job.
  const repaired = Boolean(earlier?.repaired) || components.some(paths => paths.repaired);
  const raw = components.flat();
  for (const [i, line] of raw.entries()) for (const [j, p] of line.entries()) {
    if (![p.x, p.y, p.z].every(Number.isFinite) || p.z > 0)
      fail('program-unsafe', `Invalid bundle XYZ at path ${i} point ${j}: x=${p.x}, y=${p.y}, z=${p.z} mm`);
  }
  // Inspect the medial graph before tip clamping: a positive local ridge
  // maximum below the tip radius is a vanished stroke, even within a letter.
  const neighbours = new Map();
  const key = p => `${p.x.toFixed(5)},${p.y.toFixed(5)}`;
  for (const line of raw) for (let i = 0; i < line.length; i++) {
    const p = line[i], k = key(p);
    const node = neighbours.get(k) ?? { p, adjacent: [] };
    if (i) node.adjacent.push(line[i - 1]);
    if (i + 1 < line.length) node.adjacent.push(line[i + 1]);
    neighbours.set(k, node);
  }
  for (const { p, adjacent } of neighbours.values()) {
    const radius = -p.z * tan;
    if (radius > 0.0001 && radius < tipDiameterMm / 2 - 0.0001 &&
        adjacent.every(q => q.z >= p.z - 0.00001)) {
      fail('stroke-narrower-than-tip', 'A medial stroke vanishes under the V tip');
    }
  }
  const tipRaise = tipDiameterMm / (2 * tan);
  const corrected = raw.map(line => splitAtZ(line, -tipRaise)
    .map(p => ({ ...p, z: Math.min(0, p.z + tipRaise) })));
  const negative = corrected.flat().filter(p => p.z <= -0.0001);
  const holes = outlines.filter(p => signedArea(p.points) < 0);
  for (const outer of outlines.filter(p => signedArea(p.points) > 0)) {
    const innerHoles = holes.filter(h => contains(outer.points, { x: h.points[0][0], y: h.points[0][1] }));
    if (!negative.some(p => contains(outer.points, p) && !innerHoles.some(h => contains(h.points, p)))) {
      fail('stroke-narrower-than-tip', 'A filled contour produces no cut below stock top');
    }
  }
  const floorDepth = Math.floor(limitMm * 1e4 + 1e-7) / 1e4;
  const floorRadius = floorDepth * tan + tipDiameterMm / 2;
  // Always the offset at this radius: an empty offset at a smaller radius does
  // not prove this one empty. See NOTES-PERFORMANCE.md.
  const floor = earlier ? earlier.floor : offset(toGrid(outlines), -floorRadius);
  let flatPocket;
  if (floor.length && !flatToolDiameterMm) fail('needs-flat-bit', 'A flat tool is required to clear the V-carve floor');
  if (floor.length && !floorCovered(floor, [], 0, floor, tipDiameterMm / 2)) {
    flatPocket = { geometry: fromGrid(floor), depthMm: floorDepth, diameterMm: flatToolDiameterMm };
  }
  // Split at each crossing before clamping so sloping edges keep their XY.
  const clipped = corrected.map(line => splitAtZ(line, -floorDepth)
    .map(p => ({ ...p, z: Math.max(p.z, -floorDepth) })));
  for (const path of fromGrid(floor)) {
    const line = path.points.map(([x, y]) => ({ x, y, z: -floorDepth }));
    clipped.push([...line, { ...line[0] }]);
  }
  // Clearance judges each line alone, and floor lines follow the raw lines.
  const known = clipped.map((_, i) => earlier?.repaired === repaired ?
    earlier.clearedLines.get(raw[i] ?? i - raw.length) : undefined);
  const fresh = clearSegments(clipped.filter((_, i) => !known[i]), outlines, tan, tipDiameterMm / 2, repaired);
  let used = 0;
  const cleared = known.map(line => line ?? fresh[used++]);
  let { vPaths, final } = roundedPasses(cleared, passDepthMm, tipRaise);
  let tree = coneTree(final, tan);
  const cuts = cornerCuts(groups, tree, tan, tipDiameterMm / 2, floorDepth);
  if (cuts.length) {
    ({ vPaths, final } = roundedPasses([...cleared,
      ...clearSegments(cuts, outlines, tan, tipDiameterMm / 2, repaired)], passDepthMm, tipRaise));
    tree = coneTree(final, tan);
  }
  let worst={gapMm:-Infinity}, covered=true;
  const refused=[];
  for(const [i,group] of groups.entries()) {
    const w={};
    if(!medialCovers(group.map(o=>o.points),final,tan,COVER_MM,w,tree)) { covered=false; refused.push(i); }
    if(w.gapMm>worst.gapMm) worst=w;
  }
  const gapMm=worst.gapMm;
  if(!covered) return { refused, repaired, floor, clearedLines: new Map(cleared.map((line, i) => [raw[i] ?? i - raw.length, line])),
    refusal: Object.assign(new Error(`vcarve-coverage-insufficient: final rounded passes cannot certify boundary coverage within 0.02 mm; worst witness gap=${worst.gapMm} mm at ${worst.at}`), {code:'vcarve-coverage-insufficient',at:worst.at}) };
  return { gapMm, carved: { vPaths, ...(flatPocket ? { flatPocket } : {}), limitMm, limitedBy } };
}

// Keep the original floor segments, but visit nearby row ends first. Join only
// short, constant-depth links proved inside the legal V-centre floor region.
// Clipping the whole open connector also rejects crossings through holes.
function linkFloorRows(lines, flatPocket, spacing) {
  const floor = toGrid(flatPocket.geometry);
  const result = [];
  const linkSafe = (a, b) => {
    if (a.x === b.x && a.y === b.y) return true;
    const clip = new Clipper.Clipper();
    clip.AddPath([a, b].map(p => ({ X: Math.round(p.x * scale), Y: Math.round(p.y * scale) })),
      Clipper.PolyType.ptSubject, false);
    clip.AddPaths(floor, Clipper.PolyType.ptClip, true);
    const tree = new Clipper.PolyTree();
    clip.Execute(Clipper.ClipType.ctDifference, tree, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
    return Clipper.Clipper.OpenPathsFromPolyTree(tree).length === 0;
  };
  const boundaryLink = (a, b) => {
    // Row endpoints from the integer clip lie on a floor edge. Locate both
    // on the same ring, then choose the shorter boundary walk. A chord on
    // the concave side of a ring could cross a retained island instead.
    const locate = (ring, p) => {
      for (let i = 0; i < ring.length; i++) {
        const u = ring[i], v = ring[(i + 1) % ring.length];
        if (edgeDistance(p, [u.X / scale, u.Y / scale], [v.X / scale, v.Y / scale]) <= 0.00015) return i;
      }
      return -1;
    };
    for (const ring of floor) {
      const i = locate(ring, a), j = locate(ring, b);
      if (i < 0 || j < 0) continue;
      const walks = [];
      for (const direction of [1, -1]) {
        const walk = [];
        let k = i;
        while (k !== j) {
          const vertex = ring[(k + (direction === 1 ? 1 : 0)) % ring.length];
          walk.push({x: vertex.X / scale, y: vertex.Y / scale, z: a.z});
          k = (k + direction + ring.length) % ring.length;
        }
        walk.push(b);
        let previous = a, length = 0;
        for (const p of walk) { length += Math.hypot(p.x - previous.x, p.y - previous.y); previous = p; }
        walks.push({walk, length});
      }
      const best = walks.sort((u,v) => u.length - v.length)[0];
      if (best.length <= 4 * spacing) return best.walk;
    }
  };
  // Keep depth batches in their original order: no joining later stepdowns
  // ahead of the earlier roughing passes, even when their XY ends coincide.
  for (let start = 0; start < lines.length;) {
    const z = lines[start][0].z;
    let end = start + 1;
    while (end < lines.length && lines[end].every(p => p.z === z)) end++;
    const remaining = lines.slice(start, end);
    let run;
    while (remaining.length) {
      const a = run?.at(-1);
      let best = 0, reverse = false, distance = Infinity;
      if (a) for (let i = 0; i < remaining.length; i++) {
        for (const flip of [false, true]) {
          const b = flip ? remaining[i].at(-1) : remaining[i][0];
          const d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
          if (d < distance) { best = i; reverse = flip; distance = d; }
        }
      }
      const next = remaining.splice(best, 1)[0].slice();
      if (reverse) next.reverse();
      let connector;
      if (a && distance <= (2 * spacing) ** 2 && next.every(p => p.z === z)) {
        connector = linkSafe(a, next[0]) ? [next[0]] : boundaryLink(a, next[0]);
      }
      if (connector) {
        run.push(...connector, ...next.slice(1));
      } else {
        run = next;
        result.push(run);
      }
    }
    start = end;
  }
  return result;
}

module.exports = { stripMedial, medialCovers, linkFloorRows, bundledVCarve, vCarveJob, verifyFloor, floorCorners, rowsClear };
