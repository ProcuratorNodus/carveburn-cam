// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// The bowl pocket: a flat floor with a rounded floor-to-wall corner, cut with
// a bowl bit (diameter D, corner radius R, flat radius a = D/2 - R). Design
// geometry is the straight wall. The bit centre stays D/2 inside every wall
// and island, so the wall lands where the geometry says, and the corner
// fillet is the bit's own profile. Concentric tracks on the eroded region,
// pitched no wider than the flat width D - 2R, make the floor; the wall
// contour is cut last at every depth. Every depth uses the same tracks.
// The shape of the idea (offset the region by the radius, pitch the floor by
// what the tool flattens) follows the OpenBuilds pocket worker and
// Kiri:Moto's tool-radius offsetting. No code is copied.

const { traverseClosed } = require('./direction');
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { cutterGeometry } = require('./cutters');

const scale = 10000;
// Two grid units reserve rounding error toward retained material.
const reserve = 2;

function fail(code, message, at) {
  throw Object.assign(new Error(message), { code, ...(at ? { at } : {}) });
}

const toGrid = paths => paths.map(points => points.map(([x, y]) => ({ X: Math.round(x * scale), Y: Math.round(y * scale) })));
const toMm = path => path.map(p => [p.X / scale, p.Y / scale]);

function offset(paths, units, endType = Clipper.EndType.etClosedPolygon) {
  const co = new Clipper.ClipperOffset(3, 1);
  co.AddPaths(paths, Clipper.JoinType.jtRound, endType);
  const result = new Clipper.Paths();
  co.Execute(result, units);
  return result;
}

function difference(subject, clip) {
  const clipper = new Clipper.Clipper();
  clipper.AddPaths(subject, Clipper.PolyType.ptSubject, true);
  clipper.AddPaths(clip, Clipper.PolyType.ptClip, true);
  const result = new Clipper.Paths();
  clipper.Execute(Clipper.ClipType.ctDifference, result, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  return result;
}

const centreUnits = radiusMm => Math.ceil(radiusMm * scale) + reserve;

// Closed tracks, outermost first: the region eroded by the bit radius and then
// again by each pitch until nothing is left. `region` is arrays of [x, y].
function bowlRings(region, { radiusMm, pitchMm }) {
  const grid = toGrid(region);
  const pitch = Math.floor(pitchMm * scale);
  if (pitch < 1) fail('field-invalid', 'Bowl pitch is below grid precision');
  const rings = [];
  for (let i = 0; ; i++) {
    if (i > 10000) fail('field-invalid', 'Too many bowl tracks');
    const level = offset(grid, -(centreUnits(radiusMm) + i * pitch));
    if (!level.length) break;
    for (const ring of level) rings.push([...toMm(ring), toMm(ring)[0]]);
  }
  return rings;
}

// The part of the reachable centre region that no flat disc of radius
// flatRadiusMm (less the tolerance and a grid reserve) around a track reaches. An empty list is
// the proof that the promised flat floor, the centre region dilated by the
// flat radius, is fully machined: its outer ring is a track.
function coverageRemainder(region, rings, { radiusMm, flatRadiusMm, toleranceMm }) {
  const centre = offset(toGrid(region), -centreUnits(radiusMm));
  if (!centre.length) return [];
  const tracks = toGrid(rings);
  const covered = tracks.length ? offset(tracks, Math.max(0, Math.floor((flatRadiusMm - toleranceMm) * scale) - 2 * reserve), Clipper.EndType.etOpenRound) : new Clipper.Paths();
  const left = covered.length ? difference(centre, covered) : centre;
  // Remove grid slivers only after reserving twice this distance in the disc.
  return offset(left, -reserve).map(toMm);
}

// Nested offsets leave the middle of a region (or a pocket between lobes of a
// non-convex one) more than a flat radius from every track. Close each
// remainder with a track along its own boundary until the proof is empty.
function coverFloor(region, rings, opts) {
  const all = [...rings];
  for (let i = 0; i < (opts.maxPasses ?? 200); i++) {
    const left = coverageRemainder(region, all, opts);
    if (!left.length) return all;
    for (const piece of left) all.push([...piece, piece[0]]);
  }
  fail('floor-coverage-insufficient', 'The flat floor would be left with an unmachined remainder', coverageRemainder(region, all, opts)[0]?.[0]);
}

function pathArea(points) {
  return points.reduce((sum, [x, y], i) => {
    const [nx, ny] = points[(i + 1) % points.length];
    return sum + x * ny - y * nx;
  }, 0) / 2;
}

// v0 area paths: counter-clockwise outer boundaries, clockwise holes.
function areaPaths(paths) {
  const mm = paths.map(toMm).filter(points => points.length >= 3);
  const outerSign = Math.sign(mm.reduce((best, p) => Math.abs(pathArea(p)) > Math.abs(best) ? pathArea(p) : best, 0));
  return mm.map(points => {
    const outer = Math.sign(pathArea(points)) === outerSign;
    const wantPositive = outer;
    const reversed = (pathArea(points) > 0) !== wantPositive;
    const ordered = reversed ? [...points].reverse() : points;
    return { closed: true, points: ordered };
  });
}

// Depth passes: every stepdown, the last one exactly the full depth.
function depthLevels(depthMm, stepdownMm) {
  const levels = [];
  for (let k = 1; k * stepdownMm < depthMm - 1e-9; k++) levels.push(Math.round(k * stepdownMm * 1e4) / 1e4);
  levels.push(Math.round(depthMm * 1e4) / 1e4);
  return levels;
}

// The bit's non-cutting parts (shank, holder) may only sit in space an
// earlier, shallower pass has already cleared. At world height w the cleared
// radius around the tracks is the widest cutting radius an earlier pass had
// there; a part is clear when its radius fits.
function envelopeChecks(tool, geometry, levels) {
  for (const part of geometry.envelope.filter(e => e.kind !== 'cutting')) {
    const radius = part.diameterMm / 2;
    levels.forEach((z, k) => {
      const bottom = part.bottomMm - z, top = Math.min(part.topMm - z, 0);
      if (bottom >= 0) return; // above the stock, or on its top: job.js toolClearance judges that contact
      const heights = new Set([bottom, top, ...levels.slice(0, k).map(j => -j + tool.cutLengthMm)].filter(w => w >= bottom && w <= top));
      for (const w of heights) {
        const cleared = Math.max(0, ...levels.slice(0, k).map(j => geometry.cuttingRadiusAtHeight(w + j)));
        if (radius > cleared + 1e-6) {
          fail('tool-envelope-collision', `The ${part.kind} (diameter ${part.diameterMm} mm) meets uncut stock at ${(-w).toFixed(2)} mm depth`);
        }
      }
    });
  }
}

// layer: a validated bowl-pocket layer. tool/recipe: the admitted installed
// tool and its material recipe. Returns the plan or throws a coded error.
function planBowl({ layer, tool, recipe, toleranceMm }) {
  const geometry = cutterGeometry(tool);
  const D = tool.diameterMm, R = tool.cornerRadiusMm, radius = D / 2, a = radius - R, flatWidth = D - 2 * R;
  const depth = layer.depthMm;
  if (depth < R) fail('bowl-depth-below-radius', `Depth ${depth} mm is below the bit corner radius ${R} mm`);
  if (Math.round(depth * 1e4) > Math.round(tool.usableReachMm * 1e4)) fail('tool-reach-insufficient', `Depth ${depth} mm exceeds the usable reach ${tool.usableReachMm} mm of ${tool.id}`);
  const region = layer.geometry.map(path => path.points);
  const grid = toGrid(region);

  const centre = offset(grid, -centreUnits(radius));
  if (!centre.length) fail('feature-narrower-than-tool', 'The bowl bit cannot enter this region', region[0][0]);
  // What the bit cannot reach would silently round the specified wall.
  // The reachable wall is the centre region grown back by the radius; every
  // wall point must lie within the document tolerance of it.
  const opened = offset(centre, centreUnits(radius) + Math.max(Math.round(toleranceMm * scale), reserve));
  const missed = difference(grid, opened).filter(path => Math.abs(Clipper.Clipper.Area(path)) > reserve * reserve);
  if (missed.length) {
    const [point] = toMm(missed[0]);
    fail('feature-narrower-than-tool', 'A wall or inside corner is tighter than the bowl bit and would be rounded', point);
  }

  const pitch = Math.min(recipe.stepover * D, flatWidth);
  const opts = { radiusMm: radius, flatRadiusMm: a, toleranceMm };
  const rings = coverFloor(region, bowlRings(region, { radiusMm: radius, pitchMm: pitch }), opts);

  const levels = depthLevels(depth, recipe.stepdownMm);
  envelopeChecks(tool, geometry, levels);
  const flat = offset(centre, Math.max(0, Math.round(a * scale) - 2 * reserve));
  return { rings: rings.map(ring => traverseClosed(ring, layer)), levels, pitchMm: pitch, flatFloor: areaPaths(flat), centre: centre.map(toMm), toolDiameterMm: D };
}

// One THREE line per track and depth. Inner tracks first, so the wall contour
// is the last cut at every depth and the last cut of the program.
function bowlGroup(plan, THREE) {
  const group = new THREE.Group();
  group.userData.toolDia = plan.toolDiameterMm;
  for (const z of plan.levels) {
    for (const ring of [...plan.rings].reverse()) {
      const geometry = new THREE.Geometry();
      geometry.vertices = ring.map(([x, y]) => new THREE.Vector3(x, y, -z));
      group.add(new THREE.Line(geometry, new THREE.LineBasicMaterial()));
    }
  }
  return group;
}

module.exports = { planBowl, bowlGroup, bowlRings, coverFloor, coverageRemainder, depthLevels };
