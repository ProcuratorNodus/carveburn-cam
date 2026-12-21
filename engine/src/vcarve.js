// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Clipper = require('../../lib/clipperjs/clipper_unminified');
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

// Explicit 0.01 mm geometric tolerance includes integer and arc chord error.
// Unlike the ordinary pocket warning, substantial inaccessible corners refuse.
function floorCovered(floor, centrePaths, radius, contour, tipRadius) {
  const sweep = offset(centrePaths, radius + 0.0002, Clipper.EndType.etOpenRound);
  if (tipRadius > 0) sweep.push(...offset(contour, tipRadius + 0.0002, Clipper.EndType.etClosedLine));
  return difference(offset(floor, -0.01), sweep).length === 0;
}

function verifyFloor(flatPocket, lines, tipDiameterMm) {
  const floor = toGrid(flatPocket.geometry);
  const paths = lines.map(line => line.filter(p => Math.abs(p.z + flatPocket.depthMm) < 0.0001)
    .map(p => ({ X: Math.round(p.x * scale), Y: Math.round(p.y * scale) }))).filter(p => p.length >= 2);
  if (!floorCovered(floor, paths, flatPocket.diameterMm / 2, floor, tipDiameterMm / 2)) {
    fail('floor-not-cleared', 'The emitted flat paths and V tip leave floor material');
  }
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

function inside(points, p) {
  let result = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j], [bx, by] = points[i];
    if ((ay > p.y) !== (by > p.y) && p.x < (bx - ax) * (p.y - ay) / (by - ay) + ax) result = !result;
  }
  return result;
}

function vCarveJob(outlines, options) {
  const { angleDeg, bitDiameterMm, tipDiameterMm = 0, cutLengthMm,
    depthLimitMm, stockThicknessMm, minFloorMm, passDepthMm, flatToolDiameterMm } = options;
  if (![angleDeg, bitDiameterMm, cutLengthMm, stockThicknessMm, passDepthMm].every(n => Number.isFinite(n) && n > 0) ||
      angleDeg >= 180 || !Number.isFinite(tipDiameterMm) || tipDiameterMm < 0 || tipDiameterMm >= bitDiameterMm ||
      !Number.isFinite(minFloorMm) || minFloorMm < 0 || stockThicknessMm <= minFloorMm || passDepthMm < 0.0001 ||
      depthLimitMm !== undefined && !(Number.isFinite(depthLimitMm) && depthLimitMm > 0) ||
      flatToolDiameterMm !== undefined && !(Number.isFinite(flatToolDiameterMm) && flatToolDiameterMm > 0)) {
    fail('field-invalid', 'Invalid V-carve dimensions or pass depth');
  }
  const tan = Math.tan(angleDeg * Math.PI / 360);
  const reach = Math.min(cutLengthMm, (bitDiameterMm - tipDiameterMm) / (2 * tan));
  const limits = [[depthLimitMm ?? Infinity, 'look'], [stockThicknessMm - minFloorMm, 'stock'], [reach, 'bit']];
  const [limitMm, limitedBy] = limits.reduce((a, b) => b[0] < a[0] ? b : a);
  if (limitMm < 0.0001) fail('field-invalid', 'V-carve limit is below writer depth resolution');
  const points = outlines.flatMap(path => path.points);
  if (!points.length || points.some(p => p.length !== 2 || p.some(n => !Number.isFinite(n) || Math.abs(n) * units > 1e9))) {
    fail('field-invalid', 'V-carve outlines exceed the bundled coordinate range');
  }
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const maxDepth = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / tan + 1;
  if (maxDepth * units > 2e9) fail('field-invalid', 'V-carve angle and size exceed the bundled depth range');
  const raw = bundledVCarve(outlines.map(p => p.points), angleDeg, maxDepth);
  if (raw.flat().some(p => ![p.x, p.y, p.z].every(Number.isFinite) || p.z > 0)) fail('program-unsafe', 'Invalid bundle XYZ');
  const tipRaise = tipDiameterMm / (2 * tan);
  const corrected = raw.map(line => splitAtZ(line, -tipRaise)
    .map(p => ({ ...p, z: Math.min(0, p.z + tipRaise) })));
  const negative = corrected.flat().filter(p => p.z <= -0.0001);
  const holes = outlines.filter(p => signedArea(p.points) < 0);
  for (const outer of outlines.filter(p => signedArea(p.points) > 0)) {
    const innerHoles = holes.filter(h => inside(outer.points, { x: h.points[0][0], y: h.points[0][1] }));
    if (!negative.some(p => inside(outer.points, p) && !innerHoles.some(h => inside(h.points, p)))) {
      fail('stroke-narrower-than-tip', 'A filled contour produces no cut below stock top');
    }
  }
  const floor = offset(toGrid(outlines), -(limitMm * tan + tipDiameterMm / 2));
  let flatPocket;
  if (floor.length) {
    if (!flatToolDiameterMm) fail('needs-flat-bit', 'A flat tool is required to clear the V-carve floor');
    const centres = offset(floor, -flatToolDiameterMm / 2);
    const idealSweep = offset(centres, flatToolDiameterMm / 2);
    if (tipDiameterMm > 0) idealSweep.push(...offset(floor, tipDiameterMm / 2, Clipper.EndType.etClosedLine));
    if (difference(offset(floor, -0.01), idealSweep).length) fail('floor-not-cleared', 'Flat tool and V tip cannot reach the whole floor');
    flatPocket = { geometry: fromGrid(floor), depthMm: Math.floor(limitMm * 1e4) / 1e4, diameterMm: flatToolDiameterMm };
  }
  // Split at each crossing before clamping so sloping edges keep their XY.
  const clipped = corrected.map(line => splitAtZ(line, -limitMm)
    .map(p => ({ ...p, z: Math.max(p.z, -limitMm) })));
  for (const path of fromGrid(floor)) {
    const line = path.points.map(([x, y]) => ({ x, y, z: -limitMm }));
    clipped.push([...line, { ...line[0] }]);
  }
  const deepest = -Math.min(...clipped.flat().map(p => p.z));
  const step = Math.floor(passDepthMm * 1e4) / 1e4;
  const passes = Math.ceil(deepest / step);
  if (passes > 10000) fail('field-invalid', 'Too many V-carve passes');
  const vPaths = [];
  for (let pass = 1; pass <= passes; pass++) {
    const depth = Math.min(pass * step, deepest);
    for (const line of clipped) vPaths.push(line.map(p => ({ ...p,
      z: -Math.floor(Math.min(-p.z, depth) * 1e4 + 1e-7) / 1e4 })));
  }
  return { vPaths, ...(flatPocket ? { flatPocket } : {}), limitMm, limitedBy };
}

module.exports = { bundledVCarve, vCarveJob, verifyFloor };
