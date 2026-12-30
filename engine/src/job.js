// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const fs = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { readDesign, stockAllowanceUnits, depthFitsStock, MIN_V_DEPTH_MM } = require('./design');
const { validateToolModel, isFormTool, validateCutter, validateCutterRecipe, stockCuttingRadius, cutterGeometry } = require('./cutters');
const { validateProfile, jobClearance, mostStockMm, writtenAbove, loadTools, matchTool, checkProgram, placeFootprint } = require('./profile');
const { loadLegacy } = require('./legacy');
const { pathsToToolpathObject } = require('./shapes');
const { toolpathGcode, assembleProgram } = require('./gcode');
const { schedule, stageV02 } = require('./schedule');
const { traverseGroup } = require('./direction');
const direction = require('./direction');
const { planBowl, bowlGroup } = require('./bowl');
const { contactMargin, cutterRadiusAtU } = require('./floorClearance');
const { planRoundover, roundoverGroup, roundoverBody } = require('./roundover');
const { channelDepth, planChannel, planRelease, holdingBody, checkHolding, releaseDependencies, releaseCells, cellDependencies, freedRegions } = require('./holding');
const { planTabs, liftTabs } = require('./tabs');
const { vCarveJob, floorCorners, linkFloorRows, rowsClear } = require('./vcarve');

const sha256 = value => createHash('sha256').update(value).digest('hex');
// Canonical execution bytes: recursive key order, compact JSON, no numeric
// rounding or trailing newline. Hash and publication use this same string.
function executionJson(value) {
  if (Array.isArray(value)) return '[' + value.map(executionJson).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + executionJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
// Written Z has 4 decimals, so the checker's bound must use the same value.
const round4 = value => Math.round(value * 1e4) / 1e4;
const stageNames = ['clear', 'carve', 'blind', 'channel', 'edge', 'release'];
const hasErrors = result => result.checks.some(check => check.severity === 'error');
const vCarveErrors = new Set(['vcarve-coverage-insufficient', 'field-invalid', 'program-unsafe', 'needs-flat-bit',
  'floor-not-cleared', 'stroke-narrower-than-tip', 'depth-beyond-tool-reach', 'depth-beyond-stock',
  'floor-carve-outside-flat', 'floor-reference-invalid', 'operation-not-supported', 'sequence-invalid',
  'feature-narrower-than-tool', 'floor-coverage-insufficient', 'bowl-depth-below-radius', 'tool-reach-insufficient',
  'tool-envelope-collision', 'edge-inaccessible', 'edge-boundary-mismatch', 'tool-recipe-incomplete', 'tool-geometry-incomplete',
  'holding-region-removed', 'geometry-outside-blank', 'part-unretained', 'tab-place-unsound', 'outside-work-area', 'stock-over-safe-z']);
const generationErrorCode = error => vCarveErrors.has(error.code) ? error.code : 'program-unsafe';

function report(result, code, message, layer, severity = 'error', at) {
  const check = { code, severity, message };
  if (layer !== undefined) check.layer = layer;
  if (at !== undefined) check.at = at;
  result.checks.push(check);
}

// A refused version may still have a valid document UUID for publication.
function inputId(bytes) {
  try {
    const id = JSON.parse(bytes).id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

function destinationFor(outDir, id) {
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return join(outDir, id.slice(0, 8));
}

function exists(path) {
  // A dangling symbolic link is also an existing destination.
  try {
    fs.lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function refuseDestination(result) {
  report(result, 'destination-exists', 'The job directory already exists');
  result.ok = false;
  delete result.holding;
  delete result.placement;
  delete result.inputs.executionSha256;
  result.files = [];
  result.toolpaths = [];
  result.estimateMin = 0;
  for (const layer of result.layers) layer.uses = [];
  return result;
}

function publish(outDir, destination, result, programs, executionBytes) {
  if (exists(destination)) return refuseDestination(result);
  fs.mkdirSync(outDir, { recursive: true });
  const temp = fs.mkdtempSync(join(outDir, '.cb-job-'));
  try {
    if (result.ok) {
      for (const { name, text } of programs) fs.writeFileSync(join(temp, name), text);
      fs.writeFileSync(join(temp, 'preview.svg'), preview(result.toolpaths));
      if (executionBytes !== undefined) fs.writeFileSync(join(temp, 'execution.json'), executionBytes);
    }
    fs.writeFileSync(join(temp, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    if (exists(destination)) return refuseDestination(result);
    try {
      // Concurrent jobs publish nonempty directories, so a competing rename
      // cannot replace the first publication.
      fs.renameSync(temp, destination);
    } catch (error) {
      if (exists(destination)) return refuseDestination(result);
      throw error;
    }
    return result;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function operationFor(layer) {
  if (layer.operation === 'bowl-pocket') return 'CNC: Bowl pocket';
  if (layer.operation === 'v-carve') return 'CNC: V-carve';
  if (layer.operation === 'pocket') return 'CNC: Pocket';
  if (layer.operation === 'drill') return 'Drill: Peck (Centered)';
  if (layer.operation === 'profile' && layer.side !== 'on') return 'CNC: Vector (path ' + layer.side + ')';
  return 'CNC: Vector (no offset)';
}

function drillSquare([x, y]) {
  const d = 0.001;
  return { closed: true, points: [[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d]] };
}

function camFor(layer, tool, recipe, profile, safeZ, depth, tabTop) {
  return {
    camOperation: operationFor(layer),
    camToolDia: tool.diameterMm,
    camUnion: layer.operation === 'pocket' ? 'Yes' : 'No',
    camStepover: recipe.stepover * 100,
    camZStep: recipe.stepdownMm,
    camZDepth: depth, // The worker takes positive depth and emits negative Z.
    camFeedrate: recipe.feed,
    camPlungerate: recipe.plunge,
    camZClearance: isFormTool(tool) ? Math.max(safeZ.min, recipe.clearanceMm) : safeZ.min,
    camSpindleRpm: isFormTool(tool) || profile.spindle.mode === 'recipe' ? recipe.rpm : profile.spindle.rpm ?? 0,
    tRampPlunge: 'No',
    // The legacy worker measures tab depth upward from the final pass.
    camTabDepth: layer.tabs && !layer.tabs.placement ? depth + tabTop : 0,
    camTabSpace: layer.tabs?.placement ? 0 : layer.tabs?.spacingMm ?? 0,
    camTabWidth: layer.tabs?.placement ? 0 : layer.tabs?.widthMm ?? 0
  };
}

function cuttingLines(group) {
  const lines = [];
  group?.traverse(object => {
    if (object.type === 'Line' && object.geometry.vertices.length >= 2) lines.push(object);
  });
  return lines;
}

function contains(points, { x, y }) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [ax, ay] = points[j], [bx, by] = points[i];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

function area(points) {
  return points.reduce((sum, [x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length];
    return sum + x * ny - y * nx;
  }, 0);
}

function pocketChecks(result, layer, group, radius, tolerance, deferEntry = false) {
  // Each CCW contour is a separate area to clear. A clockwise hole is
  // material to leave in place, and must not be mistaken for a lost pocket.
  group.updateMatrixWorld(true);
  const vertices = cuttingLines(group).flatMap(line =>
    line.geometry.vertices.map(vertex => line.localToWorld(vertex.clone())));
  const holes = layer.geometry.filter(path => area(path.points) < 0);
  for (const { points } of layer.geometry.filter(path => area(path.points) > 0)) {
    const innerHoles = holes.filter(hole => contains(points, { x: hole.points[0][0], y: hole.points[0][1] }));
    if (!deferEntry && !vertices.some(vertex => contains(points, vertex) &&
        !innerHoles.some(hole => contains(hole.points, vertex)))) {
      report(result, 'feature-narrower-than-tool', 'Pocket contour produced no toolpath', layer.id, 'error', points[0]);
    }
  }
  // A positive turn is an inside corner of the region being cleared (outer
  // and hole paths both have the region on their left). Compare the cutter
  // fillet's missed distance to the flattening tolerance, and the sampled
  // curvature to the bit radius.
  for (const { points } of layer.geometry) {
    for (const [i, b] of points.entries()) {
      const a = points[(i + points.length - 1) % points.length];
      const c = points[(i + 1) % points.length];
      const ux = b[0] - a[0], uy = b[1] - a[1];
      const vx = c[0] - b[0], vy = c[1] - b[1];
      const cross = ux * vy - uy * vx;
      if (cross <= 0) continue;
      const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
      const turn = Math.atan2(cross, ux * vx + uy * vy);
      const miss = radius * (1 / Math.cos(turn / 2) - 1);
      const curvatureRadius = u * v * Math.hypot(c[0] - a[0], c[1] - a[1]) / (2 * cross);
      if (miss > tolerance || curvatureRadius < radius) {
        report(result, 'inside-corner-tighter-than-tool', 'The bit rounds an inside pocket corner', layer.id, 'warning', b);
        return;
      }
    }
  }
}

function tabTopFor(layer, thickness) {
  // Round toward stock top at the writer's four-decimal Z precision so a
  // positive requested holding height cannot round down into breakthrough.
  return Math.ceil((layer.tabs.heightMm - thickness) * 10000) / 10000;
}

function validateTabs(result, layer, thickness, depth, tabTop) {
  if (!layer.tabs) return true;
  const { heightMm, widthMm } = layer.tabs;
  if (heightMm <= 0 || heightMm > thickness || !(Number((-depth).toFixed(4)) < tabTop)) {
    report(result, 'field-invalid', 'tabs.heightMm must place the tab top within stock and above the cut depth', layer.id);
    return false;
  }
  for (const path of layer.geometry) {
    const perimeter = path.points.reduce((length, [x, y], i) => {
      const [nx, ny] = path.points[(i + 1) % path.points.length];
      return length + Math.hypot(nx - x, ny - y);
    }, 0);
    if (!path.closed || perimeter <= widthMm) {
      report(result, 'field-invalid', 'tabs.widthMm needs a closed part longer than one tab', layer.id, 'error', path.points[0]);
      return false;
    }
  }
  return true;
}

function hasTabInterval(vertices, top, width, diameter) {
  let raisedTravel = 0;
  let emittedTravel = 0;
  const rounded = value => Number(value.toFixed(4));
  for (let i = 1; i < vertices.length; i++) {
    const a = vertices[i - 1], b = vertices[i];
    if (Math.abs(a.z - top) <= 1e-9 && Math.abs(b.z - top) <= 1e-9) {
      raisedTravel += Math.hypot(b.x - a.x, b.y - a.y);
      emittedTravel += Math.hypot(rounded(b.x) - rounded(a.x), rounded(b.y) - rounded(a.y));
      // A raised interval that rounds down to at most the cutter diameter
      // leaves no holding width in the final program.
      if (raisedTravel >= width - 1e-6 && emittedTravel > diameter + 1e-9) return true;
    } else {
      raisedTravel = 0;
      emittedTravel = 0;
    }
  }
  return false;
}

const clipScale = 10000;
const gridPoint = ({ x, y }) => ({ X: Math.round(Number(x.toFixed(4)) * clipScale),
  Y: Math.round(Number(y.toFixed(4)) * clipScale) });

function offsetPaths(paths, distance, endType) {
  // One offset over all paths, as at 747380c: splitting open sweeps into independent groups and re-uniting them moved
  // vertices that the web proof measures (REVIEW-PERF1 R-01, both readers), so the partition is gone.

  // One grid unit of arc tolerance, with a sweep radius padded below for
  // the maximum chord and coordinate rounding error.
  const offset = new Clipper.ClipperOffset(3, 1);
  offset.AddPaths(paths, Clipper.JoinType.jtRound, endType);
  const output = new Clipper.Paths();
  offset.Execute(output, distance);
  return output;
}

function clipRegions(subject, clip, type, output = new Clipper.Paths()) {
  const clipper = new Clipper.Clipper();
  clipper.AddPaths(subject, Clipper.PolyType.ptSubject, true);
  clipper.AddPaths(clip, Clipper.PolyType.ptClip, true);
  clipper.Execute(type, output, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  return output;
}

// Filled-region booleans include holes and whole edges, not just vertices.
function regionGrid(geometry) {
  return geometry.map(path => path.points.map(([x, y]) => gridPoint({ x, y })));
}

// A layer's whole floor chain: its floor parent, that parent's parent, and so
// on to the stock top. Stops on a missing reference or a repeated id.
function floorChain(doc, id) {
  const chain = [], seen = new Set([id]);
  for (let at = doc.layers.find(l => l.id === id)?.floorLayerId; at !== undefined && !seen.has(at); ) {
    chain.push(at); seen.add(at);
    at = doc.layers.find(l => l.id === at)?.floorLayerId;
  }
  return chain;
}

function startPocket(doc, layer) {
  if (!(layer.startDepthMm > 0)) return [];
  const pocket = doc.layers.find(p => p.id === layer.floorLayerId);
  if (!pocket || !(pocket.operation === 'pocket' && pocket.tool.kind === 'flat' ||
      pocket.operation === 'bowl-pocket' && pocket.tool.kind === 'bowl') ||
      pocket.depthMm !== layer.startDepthMm) {
    throw Object.assign(new Error('Floor reference must name a pocket or bowl pocket at exactly the start depth'), { code: 'floor-reference-invalid' });
  }
  // Engrave geometry is a centreline, possibly open. Its complete cutter
  // sweep is checked after generation instead of treating it as a filled area.
  if (layer.operation !== 'engrave' && clipRegions(regionGrid(layer.geometry), regionGrid(pocket.geometry), Clipper.ClipType.ctDifference).length) {
    throw Object.assign(new Error(`${layer.operation === 'v-carve' ? 'V-carve' : 'Pocket'} region leaves the referenced flat floor`), { code: 'floor-carve-outside-flat' });
  }
  return [pocket.id];
}

// Cutting segments at writer precision, including vertical plunges and tab lifts.
function emittedCuts(body) {
  const read = motionState(), cuts = [];
  for (const line of body.split('\n')) {
    const move = read(line);
    if (move?.motion === 1) cuts.push([move.from, move.to]);
  }
  return cuts;
}

// The same plane-radius rule serves sweep construction and its analytic proof.
function cuttingRadiusRule(tool, plane) {
  const form = isFormTool(tool) ? cutterGeometry(tool) : null;
  return depth => {
    const h = depth - plane - (tool.kind === 'roundover' ? tool.datum.tipBelowDatumMm : 0);
    if (form) return form.cuttingRadiusAtHeight(Math.min(h, tool.cutLengthMm));
    if (tool.kind === 'v') return Math.min(tool.diameterMm / 2,
      (tool.tipDiameterMm ?? 0) / 2 + h * Math.tan(tool.angleDeg * Math.PI / 360));
    if (tool.kind === 'ball') {
      const r = tool.diameterMm / 2;
      return h >= r ? r : Math.sqrt(Math.max(0, 2 * r * h - h * h));
    }
    return tool.diameterMm / 2;
  };
}

function radiallyDominated(tool, section, a, b, plane) {
  // Clipping an endpoint would leave part of the section without its own air.
  if (-a[2] < plane || -b[2] < plane) return false;
  const radius = cuttingRadiusRule(tool, plane);
  // Ten grid units cover section +2, air -2, arc tolerance and rounding.
  const required = section.diameterMm / 2 + 0.001;
  return radius(-a[2]) >= required && radius(-b[2]) >= required;
}

// Cross-section of the removed volume at a horizontal plane. Clip each
// segment in Z first: a deep cut elsewhere cannot widen a shallow crossing.
// Variable-radius pieces reserve at most 0.001 mm radial excess plus the
// Clipper grid reserve. Constant-depth runs retain their exact tool radius.
function cutSweep(job, plane, { strict = true, reserve = 2, inner = false } = {}) {
  // A floor consumer may ask before this layer has been generated.
  if (!job.cuts?.length) return [];
  let cacheKey = `${plane}:${strict}:${reserve}:${inner}`;
  job.sweeps ??= new Map();
  if (job.sweeps.has(cacheKey)) return job.sweeps.get(cacheKey);
  const radii = new Map(), tapered = [];
  const radius = cuttingRadiusRule(job.tool, plane);
  // Below a saturated V, every moving segment has the same full-radius
  // inputs at every plane. A stationary plunge may be clipped in Z without
  // changing its XY or its deeper endpoint radius. Keep all proof modes apart.
  if (job.tool.kind === 'v' && job.cuts?.length) {
    const minimum = job.cuts.reduce((depth, [a, b]) => Math.min(depth,
      a[0] === b[0] && a[1] === b[1] ? Math.max(-a[2], -b[2]) : Math.min(-a[2], -b[2])), Infinity);
    if (minimum > plane && radius(minimum) === job.tool.diameterMm / 2) {
      cacheKey = `full-v:${strict}:${reserve}:${inner}`;
      if (job.sweeps.has(cacheKey)) return job.sweeps.get(cacheKey);
    }
  }
  const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
  function add(a, b, level = 0) {
    const ra = radius(-a[2]), rb = radius(-b[2]);
    // Inner sweeps use inscribed endpoint discs. Their convex hull is
    // contained in the linear cone sweep (and concave bowl sections).
    if ((a[0] !== b[0] || a[1] !== b[1]) && Math.abs(ra - rb) > 0.001) {
      const mid = mix(a, b, 0.5), rm = radius(-mid[2]);
      // Curved tool sections are concave. Reserve the chord error by
      // subdivision; a V section is linear and needs no subdivision.
      if (rm - (ra + rb) / 2 > 0.0001 && level < 24) {
        add(a, mid, level + 1); add(mid, b, level + 1); return;
      }
      // The convex hull of endpoint discs is the exact linear-radius sweep.
      // Collision bounds circumscribe; eligibility bounds inscribe and reserve
      // four grid units for coordinate/boolean rounding.
      const n = Math.max(16, Math.ceil(Math.PI / Math.acos(1 - 0.0001 / Math.max(ra, rb))));
      const pts = [];
      for (const [p, radius] of [[a, ra], [b, rb]]) {
        if (inner && radius <= 0.0004) continue;
        const r = inner ? Math.max(0, radius - 0.0004) : (radius + 0.0002) / Math.cos(Math.PI / n);
        for (let i = 0; i < n; i++) {
          const theta = 2 * Math.PI * i / n;
          pts.push(gridPoint({ x: p[0] + r * Math.cos(theta), y: p[1] + r * Math.sin(theta) }));
        }
      }
      pts.sort((p, q) => p.X - q.X || p.Y - q.Y);
      const turn = (a, b, c) => (b.X-a.X)*(c.Y-a.Y)-(b.Y-a.Y)*(c.X-a.X);
      const hull = list => {
        const h = [];
        for (const p of list) {
          while (h.length > 1 && turn(h.at(-2), h.at(-1), p) <= 0) h.pop();
          h.push(p);
        }
        h.pop(); return h;
      };
      tapered.push([...hull(pts), ...hull([...pts].reverse())]);
      return;
    }
    const innerRadius = a[0] === b[0] && a[1] === b[1] ? Math.max(ra, rb) : Math.min(ra, rb);
    const r = inner ? Math.floor(innerRadius * clipScale) - 4 : Math.ceil(Math.max(ra, rb) * clipScale) + reserve;
    if (r <= 0) return;
    const points = [a, b].map(([x, y]) => gridPoint({ x, y }));
    // Clipper drops zero-length open paths; represent a stationary plunge
    // by a one-grid segment, covered by the conservative grid reserve.
    if (points[0].X === points[1].X && points[0].Y === points[1].Y) points[1].X++;
    if (!radii.has(r)) radii.set(r, new Map());
    radii.get(r).set(JSON.stringify(points), points);
  }
  for (let [a, b] of job.cuts ?? []) {
    const deepest = Math.max(-a[2], -b[2]);
    if (strict ? deepest <= plane : deepest < plane) continue;
    if (-a[2] < plane) a = mix(a, b, (-plane - a[2]) / (b[2] - a[2]));
    if (-b[2] < plane) b = mix(b, a, (-plane - b[2]) / (a[2] - b[2]));
    add(a, b);
  }
  const regions = tapered;
  for (const [r, paths] of radii) {
    const runs = [];
    for (const points of paths.values()) {
      const last = runs.at(-1);
      if (last && last.at(-1).X === points[0].X && last.at(-1).Y === points[0].Y) last.push(points[1]);
      else runs.push([...points]);
    }
    regions.push(...offsetPaths(runs, r, Clipper.EndType.etOpenRound));
  }
  const sweep = clipRegions(regions, [], Clipper.ClipType.ctUnion);
  job.sweeps.set(cacheKey, sweep);
  return sweep;
}

// Each selected outer owns only its immediate holes; nested islands are
// independent carve components. Only this layer's chain supplies its depth.
function checkFillDepths(doc, profile, jobs, result, chainMembers = id => [id]) {
  const removedByLayer = new Map();
  for (const fill of doc.fills ?? []) {
    if (fill.kind === 'none') continue;
    const layer = doc.layers.find(l => l.id === fill.layerId);
    const outer = layer.geometry[fill.outerPathIndex];
    const holes = layer.geometry.filter(p => area(p.points) < 0 &&
      contains(outer.points, { x: p.points[0][0], y: p.points[0][1] }) &&
      !layer.geometry.some(q => q !== outer && area(q.points) > 0 &&
        Math.abs(area(q.points)) < Math.abs(area(outer.points)) &&
        contains(q.points, { x: p.points[0][0], y: p.points[0][1] })));
    const minimum = Math.max(fill.minCarveDepthMm, profile.fillPolicy[fill.kind + 'MinDepthMm']);
    const start = jobs.get(layer.id)?.startDepth ?? 0;
    // Cuts carry four decimal places. Round the required plane upward to
    // that grid, allowing holding.js's 1e-9 mm slack for floating-point ties.
    // A fractional-grid minimum still needs the next deeper written plane;
    // the measuring plane must never be shallower than the starting floor.
    const plane = Math.max(start, Math.ceil((start + minimum - 1e-9) * 1e4) / 1e4);
    if (!removedByLayer.has(layer.id)) removedByLayer.set(layer.id,new Map());
    const planes=removedByLayer.get(layer.id);
    if (!planes.has(plane)) {
      const members = new Set(chainMembers(layer.id));
      const sweeps = [...jobs.values()].filter(j => members.has(j.parentId ?? j.layer.id))
        .flatMap(j => cutSweep(j, plane, { strict: false, inner: true }));
      planes.set(plane,clipRegions(sweeps, [], Clipper.ClipType.ctUnion));
    }
    const removed=planes.get(plane);
    const qualified = clipRegions(removed, regionGrid([outer, ...holes]), Clipper.ClipType.ctIntersection);
    const eroded = offsetPaths(qualified, -Math.ceil(doc.geometryToleranceMm * clipScale), Clipper.EndType.etClosedPolygon);
    if (!eroded.some(p => Math.abs(Clipper.Clipper.Area(p)) > 0)) {
      report(result, 'fill-depth-insufficient', `Fill ${fill.id} component ${fill.outerPathIndex} has no tolerance-eroded recess at least ${minimum} mm below its starting surface`, layer.id, 'error', outer.points[0]);
    }
  }
}

// Euclidean boundary distance over complete polygon edges, including holes.
function boundaryGap(a, b) {
  const pointSegment = (p, q, r) => {
    const dx = r.X-q.X, dy = r.Y-q.Y;
    const u = Math.max(0, Math.min(1, ((p.X-q.X)*dx+(p.Y-q.Y)*dy)/(dx*dx+dy*dy || 1)));
    return Math.hypot(p.X-q.X-u*dx, p.Y-q.Y-u*dy);
  };
  let best = Infinity;
  for (const p of a) for (let i=0; i<p.length; i++) {
    const x=p[i], y=p[(i+1)%p.length];
    for (const q of b) for (let j=0; j<q.length; j++) {
      const z=q[j], w=q[(j+1)%q.length];
      const dx=Math.max(0,Math.min(x.X,y.X)-Math.max(z.X,w.X),Math.min(z.X,w.X)-Math.max(x.X,y.X));
      const dy=Math.max(0,Math.min(x.Y,y.Y)-Math.max(z.Y,w.Y),Math.min(z.Y,w.Y)-Math.max(x.Y,y.Y));
      if(Math.hypot(dx,dy)>=best) continue;
      best=Math.min(best, pointSegment(x,z,w),pointSegment(y,z,w),pointSegment(z,x,y),pointSegment(w,x,y));
    }
  }
  return best / clipScale;
}
function productRegion(doc) {
  const edge = doc.layers.find(l => l.operation === 'edge-roundover');
  const releases = doc.layers.filter(l => l.operation === 'profile' && l.through && l.side === 'outside');
  const release = releases[0];
  if (!edge && (releases.some(l => l.geometry.length > 1) || releases.length > 1)) {
    const paths = releases.flatMap(l => regionGrid(l.geometry)).map(p => Clipper.Clipper.Area(p)<0 ? p.reverse() : p);
    return clipRegions(paths,[],Clipper.ClipType.ctUnion);
  }
  if (edge || release) return regionGrid((edge ?? release).geometry);
  const b=doc.blank;
  if (b.shape === 'outline') return regionGrid([b.outline]);
  if (b.shape === 'circle') {
    // Inscribed boundary is conservative for remaining rims.
    return regionGrid([{points:Array.from({length:720},(_,i)=>[b.diameterMm/2*(Math.cos(i*Math.PI/360)+(b.origin==='center'?0:b.origin.endsWith('left')?1:-1)),b.diameterMm/2*(Math.sin(i*Math.PI/360)+(b.origin==='center'?0:b.origin.startsWith('bottom')?1:-1))])}]);
  }
  const cx=b.origin==='center'?0:b.origin.endsWith('left')?b.widthMm/2:-b.widthMm/2;
  const cy=b.origin==='center'?0:b.origin.startsWith('bottom')?b.heightMm/2:-b.heightMm/2;
  return regionGrid([{points:[[-b.widthMm/2,-b.heightMm/2],[b.widthMm/2,-b.heightMm/2],[b.widthMm/2,b.heightMm/2],[-b.widthMm/2,b.heightMm/2]].map(([x,y])=>[x+cx,y+cy])}]);
}
// Outside profiles used to be excluded because there could be only one.
// Compare independent products, including disjoint contours in the SAME job.
// Crossing nominal outlines describe an arrangement of cells, proved by the
// holding graph; disjoint or nested outlines promise intact product walls.
function checkReleaseNeighbours(doc, profile, jobs) {
  const checks = [], products = [];
  const minimum = Math.max(doc.limits?.minWebMm ?? 3,profile?.minWebMm ?? 0);
  for (const job of jobs.values()) {
    const l = job.layer;
    if (l.operation !== 'profile' || !l.through) continue;
    for (const p of l.geometry) {
      const positive = area(p.points) > 0, outward = (l.side === 'outside') === positive;
      const path = regionGrid([p])[0];
      const extent = [positive ? path : path.reverse()];
      const diameter = job.tool.diameterMm*clipScale;
      // An inward cut's slug is smaller than its nominal counter by one
      // cutter diameter. Its complete sweep still has to preserve the web to
      // an enclosing product, even when it clears the whole slug away.
      const wall = outward ? extent : offsetPaths(extent,-diameter,Clipper.EndType.etClosedPolygon);
      const holes = outward ? l.geometry.filter(h => (area(h.points)>0) !== positive &&
        contains(p.points,{x:h.points[0][0],y:h.points[0][1]})).map(h => {
          const path = regionGrid([h])[0];
          return Clipper.Clipper.Area(path)>0 ? path : path.reverse();
        }) : [];
      const product = clipRegions(wall,holes,Clipper.ClipType.ctDifference);
      const centre = offsetPaths(extent,(outward ? 1 : -1)*diameter/2,Clipper.EndType.etClosedPolygon);
      products.push({job,extent,wall,product,centre:centre.length ? centre : extent});
    }
  }
  if (products.length < 2) return checks;
  // A multi-contour job has one emitted body. Associate its cutting segments
  // with the nearest compensated centre contour so web distances use the
  // actual written sweep, without including the neighbour's own outside cut.
  for (const job of new Set(products.map(p => p.job))) {
    const local = products.filter(p => p.job === job);
    if (local.length === 1) { local[0].sweep = cutSweep(job,0); continue; }
    const cuts = new Map(local.map(p => [p,[]]));
    for (const segment of job.cuts ?? []) {
      const [a,b] = segment, mid = gridPoint({x:(a[0]+b[0])/2,y:(a[1]+b[1])/2});
      let owner, distance = Infinity;
      for (const p of local) {
        const gap = boundaryGap([[mid]],p.centre);
        if (gap < distance) { distance = gap; owner = p; }
      }
      cuts.get(owner).push(segment);
    }
    for (const p of local) p.sweep = cutSweep({...job,cuts:cuts.get(p),sweeps:new Map()},0);
  }
  const erode = region => offsetPaths(region,-Math.ceil(doc.geometryToleranceMm*clipScale),Clipper.EndType.etClosedPolygon);
  const inside = (a,b) => !clipRegions(a,b,Clipper.ClipType.ctDifference).length;
  const thin = (a,b,gap) => {
    if (gap+0.001 < minimum) checks.push({code:'edge-web-too-thin',severity:'error',layer:a,
      message:`Layers ${a} and ${b}: measured web ${gap.toFixed(4)} mm; minimum ${minimum} mm`});
  };
  for (let i=0;i<products.length;i++) for (let j=i+1;j<products.length;j++) {
    const a = products[i], b = products[j], aid = a.job.layer.id, bid = b.job.layer.id;
    const aInB = inside(a.extent,b.extent), bInA = inside(b.extent,a.extent);
    if (aInB || bInA) {
      const inner = aInB ? a : b, outer = aInB ? b : a;
      const sweep = inner.sweep;
      const leaves = clipRegions(sweep,outer.wall,Clipper.ClipType.ctDifference).length;
      thin(outer.job.layer.id,inner.job.layer.id,leaves ? 0 : boundaryGap(sweep,outer.wall));
      continue;
    }
    if (clipRegions(a.extent,b.extent,Clipper.ClipType.ctIntersection).length) continue;
    const sa = a.sweep, sb = b.sweep;
    if (clipRegions(sa,erode(b.product),Clipper.ClipType.ctIntersection).length ||
        clipRegions(sb,erode(a.product),Clipper.ClipType.ctIntersection).length) {
      checks.push({code:'layer-conflict',severity:'error',layer:aid,
        message:`Through profiles ${aid} and ${bid}: emitted cutter sweep enters the neighbouring product`});
    } else {
      const gapA = boundaryGap(sa,b.product), gapB = boundaryGap(sb,a.product);
      thin(aid,bid,Math.min(gapA,gapB));
    }
  }
  return checks;
}
function checkClearanceWebs(doc, profile, jobs) {
  if (doc.version !== '0.2' || !jobs) return [];
  const checks=checkReleaseNeighbours(doc,profile,jobs);
  const add=(code,message,layer)=>checks.push({code,severity:'error',message,layer});
  if (doc.layers.filter(l => !l.restOf).length > 1 && !(profile?.minWebMm > 0)) {
    add('clearance-policy-missing','Multiple removal layers require the maker minWebMm');
    return checks;
  }
  const minimum=Math.max(doc.limits?.minWebMm ?? 3,profile?.minWebMm ?? 0);
  const outside=productRegion(doc);
  const edge=doc.layers.find(l=>l.operation==='edge-roundover');
  const retained=edge ? offsetPaths(outside,-edge.tool.radiusMm*clipScale,Clipper.EndType.etClosedPolygon) : outside;
  const actors=doc.layers.filter(l=>!['edge-roundover','perimeter-channel'].includes(l.operation) && !(l.operation==='profile' && l.through && l.side==='outside'));
  const actorJobs=new Map(actors.map(l=>[l.id,[...jobs.values()].filter(j=>(j.parentId ?? j.layer.id)===l.id)]));
  const sweepCache=new Map();
  const sweep = (list, depth, inner = false) => {
    if (!sweepCache.has(list)) sweepCache.set(list,new Map());
    const levels=sweepCache.get(list), key=`${depth}:${inner}`;
    if (!levels.has(key)) levels.set(key,clipRegions(list.flatMap(job =>
      cutSweep(job, depth, {strict:false, inner})), [], Clipper.ClipType.ctUnion));
    return levels.get(key);
  };
  const regions=new Map(actors.map(l=> {
    const emitted=actorJobs.get(l.id);
    const r=clipRegions(emitted.flatMap(j=>cutSweep(j,l.startDepthMm ?? 0)),[],Clipper.ClipType.ctUnion);
    return [l.id,r];
  }));
  const thin=(a,b,gap)=>{ if(gap+0.001 < minimum) add('edge-web-too-thin',`Layers ${a} and ${b}: measured web ${gap.toFixed(4)} mm; minimum ${minimum} mm`,a); };
  for (const l of actors) {
    const r=regions.get(l.id);
    if (!r.length) continue;
    // Only the outside through profile defines the product edge (excluded
    // above). Every other removal must preserve its rim, including profiles.
    const leaves=clipRegions(r,retained,Clipper.ClipType.ctDifference).length;
    thin(l.id,edge?.id ?? 'product-outside',leaves ? 0 : boundaryGap(r,retained));
    if(l.floorLayerId) {
      const parent=doc.layers.find(p=>p.id===l.floorLayerId);
      thin(l.id,parent.id,boundaryGap(r,regionGrid(parent.geometry)));
    }
  }
  const rootOf = layer => {
    while (layer.restOf) layer = doc.layers.find(l => l.id === layer.restOf);
    return layer.id;
  };
  for(let i=0;i<actors.length;i++) for(let j=i+1;j<actors.length;j++) {
    const a=actors[i], b=actors[j];
    if(rootOf(a)===rootOf(b) || a.floorLayerId===b.id || b.floorLayerId===a.id) continue;
    const ra=regions.get(a.id), rb=regions.get(b.id);
    if (!ra.length || !rb.length) continue;
    const aj = actorJobs.get(a.id), bj = actorJobs.get(b.id);
    const substantive = (x,y) => offsetPaths(clipRegions(x,y,Clipper.ClipType.ctIntersection),
      -Math.ceil(doc.geometryToleranceMm*clipScale),Clipper.EndType.etClosedPolygon).length;
    const inside = (x,y) => x.length && !clipRegions(x,y,Clipper.ClipType.ctDifference).length;
    const depthOf = list => Math.max(...list.map(job=>job.depth));
    // A transverse intersection of emitted centre segments below the band's
    // bottom proves connection throughout the band, even when a pointed
    // groove's horizontal bottom section has zero area. Require substantive
    // overlap of the full swept sections as well; merely touching corners
    // and near-parallel strips do not earn this certificate.
    const crossing = (hi, ar, br) => {
      const segments = list => list.flatMap(job => (job.cuts ?? []).flatMap(([a,b]) => {
        if (Math.max(-a[2],-b[2]) < hi) return [];
        const mix = (a,b,t) => a.map((v,k)=>v+(b[k]-v)*t);
        if (-a[2] < hi) a=mix(a,b,(-hi-a[2])/(b[2]-a[2]));
        if (-b[2] < hi) b=mix(b,a,(-hi-b[2])/(a[2]-b[2]));
        return [[a,b]];
      }));
      if (!substantive(ar,br)) return false;
      for (const [p,q] of segments(aj)) for (const [r,s] of segments(bj)) {
        const ux=q[0]-p[0], uy=q[1]-p[1], vx=s[0]-r[0], vy=s[1]-r[1];
        const det=ux*vy-uy*vx;
        if (Math.abs(det)<1e-12) continue;
        const dx=r[0]-p[0],dy=r[1]-p[1];
        const t=(dx*vy-dy*vx)/det, u=(dx*uy-dy*ux)/det;
        const margin=doc.geometryToleranceMm;
        if (Math.min(t,1-t)*Math.hypot(ux,uy)<=margin ||
            Math.min(u,1-u)*Math.hypot(vx,vy)<=margin) continue;
        const point=gridPoint({x:p[0]+t*ux,y:p[1]+t*uy});
        const containsPoint = region => {
          const hits=region.map(poly=>({hit:Clipper.Clipper.PointInPolygon(point,poly),sign:Math.sign(Clipper.Clipper.Area(poly))}));
          return !hits.some(p=>p.hit===-1) && hits.reduce((w,p)=>w+(p.hit===1?p.sign:0),0)>0;
        };
        if (containsPoint(ar) && containsPoint(br)) return true;
      }
      return false;
    };
    // These cutting sections grow monotonically with height above the tip.
    // Deeper inner sweeps bound overlap throughout a band; shallower outer
    // sweeps bound separation. Containment uses opposite bounds, so a narrow
    // removal wholly in another cannot create a fictitious zero-width web.
    const band = (lo,hi,ac,bc) => {
      const local = (list,depth,component,inner=false) => clipRegions(sweep(list,depth,inner),component,Clipper.ClipType.ctIntersection);
      const al=local(aj,lo,ac), bl=local(bj,lo,bc);
      const shared=clipRegions(al,bl,Clipper.ClipType.ctIntersection);
      const gap=shared.length ? 0 : boundaryGap(al,bl);
      if(gap+0.001>=minimum) return;
      const ah=local(aj,hi,ac,true), bh=local(bj,hi,bc,true);
      if(substantive(ah,bh) || inside(al,bh) || inside(bl,ah) || crossing(hi,al,bl)) return;
      if(!shared.length || hi-lo<=0.0001) {
        add('edge-web-too-thin',`Layers ${a.id} and ${b.id}: measured web ${gap.toFixed(4)} mm at depth ${lo.toFixed(4)} mm; minimum ${minimum} mm`,a.id);
        return;
      }
      const mid=(lo+hi)/2;
      const count=checks.length;
      band(lo,mid,ac,bc);
      if(checks.length===count) band(mid,hi,ac,bc);
    };
    if(Math.min(depthOf(aj),depthOf(bj)) <= Math.max(a.startDepthMm ?? 0,b.startDepthMm ?? 0)) continue;
    // Pair disconnected removals independently, retaining each outer's holes.
    const components = region => region.filter(p=>Clipper.Clipper.Area(p)>0).map(p=>[p,
      ...region.filter(h=>Clipper.Clipper.Area(h)<0 && Clipper.Clipper.PointInPolygon(h[0],p)!==0)]);
    for (const ac of components(ra)) for (const bc of components(rb))
      band(Math.max(a.startDepthMm ?? 0,b.startDepthMm ?? 0),Math.min(depthOf(aj),depthOf(bj)),ac,bc);

  }
  return checks;
}
// Pocket children share the nearest writer-grid datum, without binary floor bias.
function emittedFloorDepth(layer) {
  return round4(layer.depthMm);
}
function toolClearance(doc, jobs, result) {
  for(const job of jobs.values()) {
    const {tool,layer}=job, id=job.parentId ?? layer.id;
    const reach=tool.kind==='v' ? Math.min(tool.cutLengthMm,(tool.diameterMm-(tool.tipDiameterMm ?? 0))/(2*Math.tan(tool.angleDeg*Math.PI/360))) : tool.cutLengthMm;
    const datumOffset=tool.kind==='roundover' ? tool.datum.tipBelowDatumMm : 0;
    // A bowl may cut deeper than its cutting length: bowl.js planBowl proves its
    // reach, and its envelope below the stock top, against earlier passes.
    if(!job.bowl && round4(job.depth-(job.startDepth ?? 0)) > round4(reach+datumOffset)) report(result,'tool-reach-insufficient',`Tool ${tool.id} depth ${job.depth} mm exceeds cutting reach ${reach} mm`,id);
    if(tool.usableReachMm !== undefined && round4(job.depth) > round4(tool.usableReachMm)) report(result,'tool-reach-insufficient',`Tool ${tool.id} exceeds installed usable reach`,id);
    if(job.depth <= tool.cutLengthMm+datumOffset && !tool.envelope) continue;
    const e=tool.envelope;
    const valid=(s,allowZero=false)=>s && Number.isFinite(s.diameterMm) && s.diameterMm>0 && Number.isFinite(s.bottomMm) && s.bottomMm>=0 && Number.isFinite(s.topMm) && (allowZero ? s.topMm>=s.bottomMm : s.topMm>s.bottomMm);
    if(!valid(e?.shank,true) || !valid(e?.holder) || e.shank.bottomMm!==tool.cutLengthMm || e.holder.bottomMm!==e.shank.topMm || e.holder.diameterMm<e.shank.diameterMm) {
      report(result,'tool-geometry-incomplete',`Tool ${tool.id} needs a coherent installed shank and holder envelope`,id); continue;
    }
    for(const section of [e.shank,e.holder]) {
      if(job.depth<section.bottomMm+datumOffset) continue;
      // The bottom of a cylindrical section is its deepest contact. Use the
      // full segment at its deepest Z: a conservative bound on a sloping move.
      // Contact exactly at the stock top counts (REVIEW-BOWLV2 R-02).
      for(const [a,b] of job.cuts ?? []) {
        const plane=Math.max(-a[2],-b[2])-section.bottomMm-datumOffset;
        if(plane<0) continue;
        // At a level pass (or stationary plunge), a section no wider than
        // the cutting section below it occupies the very same cleared sweep.
        // Prove that analytically before applying polygon reserve rings.
        const ownRadius = isFormTool(tool) ? cutterGeometry(tool).cuttingRadiusAtHeight(Math.min(section.bottomMm,tool.cutLengthMm)) :
          tool.kind==='v' ? Math.min(tool.diameterMm/2,(tool.tipDiameterMm ?? 0)/2+section.bottomMm*Math.tan(tool.angleDeg*Math.PI/360)) :
          tool.kind==='ball' ? (section.bottomMm>=tool.diameterMm/2 ? tool.diameterMm/2 : Math.sqrt(Math.max(0,tool.diameterMm*section.bottomMm-section.bottomMm**2))) : tool.diameterMm/2;
        if((a[2]===b[2] || a[0]===b[0] && a[1]===b[1]) && section.diameterMm/2<=ownRadius) continue;
        if (radiallyDominated(tool, section, a, b, plane)) continue;
        const sectionEnd = a[0]===b[0] && a[1]===b[1] ? [b[0]+0.0001,b[1]] : b;
        const sweep=offsetPaths([[gridPoint({x:a[0],y:a[1]}),gridPoint({x:sectionEnd[0],y:sectionEnd[1]})]],Math.ceil(section.diameterMm/2*clipScale)+2,Clipper.EndType.etOpenRound);
        const parent=job.supportingPocketIds?.length ? floorChain(doc,id).map(cid=>jobs.get(cid)).filter(Boolean) : [];
        const air=[...parent,job].flatMap(j=>cutSweep(j,plane,{strict:false,reserve:-2}));
        const stock=clipRegions(sweep,productRegion(doc),Clipper.ClipType.ctIntersection);
        if(clipRegions(stock,air,Clipper.ClipType.ctDifference).length) {
          report(result,'tool-envelope-collision',`Tool ${tool.id} non-cutting envelope hits surviving stock at depth ${plane.toFixed(4)} mm`,id); break;
        }
      }
    }
  }
}

// A cutter on a bowl floor. Below the floor plane every cut keeps the cutter's
// real radius at the plane (its radius where it crosses the plane, for a V the
// cone, never the full diameter) inside the proved flat floor. Above it, at
// every height up to the stock top, the cutter must stay clear of the bowl's
// surface at that height by the geometry tolerance: its centre lies inside
// the bit-centre region eroded by the largest (cutter radius - bowl radius)
// of floorClearance. A segment is checked whole, with the radius and the
// inset of its deeper end, which a shallower point never exceeds.
// `floorStart` is the depth of the floor plane in the group's own z.
const stepMm = 0.02;
// Reserve one emitted coordinate quantum at non-cutting contacts. A section
// one grid unit above the rim cannot be certified as separated from stock.
function guardedEnvelope(tool) {
  const envelope = { ...tool.envelope };
  for (const name of ['shank', 'holder']) {
    if (envelope[name]) envelope[name] = { ...envelope[name], bottomMm: envelope[name].bottomMm - 0.0001 };
  }
  return { ...tool, envelope };
}
function bowlFloorClear(runs, sweep, support, tool, floorStart, toleranceMm) {
  // Split a sloping segment so that no piece drops more than stepMm: each piece
  // then takes the radius and inset of its deeper end.
  const pieces = [];
  const addPiece = (a, b) => pieces.push([a, b]);
  for (const run of runs) {
    if (run.length === 1) addPiece(run[0], run[0]);
    for (let i = 1; i < run.length; i++) {
      const a = run[i - 1], b = run[i], n = Math.max(1, Math.ceil(Math.abs(b.z - a.z) / stepMm - 1e-9));
      for (let k = 0; k < n; k++) addPiece(a.clone().lerp(b, k / n), a.clone().lerp(b, (k + 1) / n));
    }
  }
  const buckets = (key, joinRuns = false) => {
    const groups = new Map();
    for (const [a, b] of pieces) {
      const k = key(-Math.max(-a.z - floorStart, -b.z - floorStart)); // height of the deeper end above the floor plane
      if (!groups.has(k)) groups.set(k, []);
      const paths = groups.get(k), points = [gridPoint(a), gridPoint(b)];
      const last = joinRuns && paths.at(-1);
      if (last && last.at(-1).X === points[0].X && last.at(-1).Y === points[0].Y) last.push(points[1]);
      else paths.push(points);
    }
    return groups;
  };
  // Floor plane: a cut that reaches it. The tip is rounded down, never up.
  // Keep continuous floor runs continuous: separate round caps on every
  // piece repeat work inside the same radius bucket. Upper reach stays as pieces.
  for (const [tip, segments] of buckets(t => Math.floor(Math.min(t, 0) / stepMm) * stepMm, true)) {
    if (tip >= 0) continue;
    const radius = cutterRadiusAtU(tool, -tip);
    const envelope = offsetPaths(segments, Math.ceil((radius + toleranceMm) * clipScale) + 2, Clipper.EndType.etOpenRound);
    if (!envelope.length || clipRegions(envelope, sweep, Clipper.ClipType.ctDifference).length) return false;
  }
  const centre = support.bowl.centre.map(path => path.map(([x, y]) => gridPoint({ x, y })));
  const topMm = support.depth;
  const insets = new Map();
  for (const [tip, segments] of buckets(t => Math.floor(t / stepMm) * stepMm)) {
    const { marginMm } = contactMargin(tool, support.tool, tip, topMm, support.bowl.levels);
    const units = Math.ceil((marginMm + toleranceMm) * clipScale);
    // Erode by a positive margin (plus the grid reserve); grow only by what the
    // cutter is narrower than the cavity (less the reserve).
    const delta = units >= 0 ? -(units + 2) : Math.max(0, -units - 2);
    if (!insets.has(delta)) insets.set(delta, delta === 0 ? centre : offsetPaths(centre, delta, Clipper.EndType.etClosedPolygon));
    const allowed = insets.get(delta);
    const reach = offsetPaths(segments, 2, Clipper.EndType.etOpenRound);
    if (!allowed.length || !reach.length || clipRegions(reach, allowed, Clipper.ClipType.ctDifference).length) return false;
  }
  return true;
}

// Broad phase only: cutSweep's rounded caps and circumscribed hulls extend
// less than 0.001 mm beyond the maximum cutting radius (including its grid
// reserve). This deliberately loose box never certifies a nearby contact.
function cutBoxes(list, plane) {
  return list.flatMap(job => {
    const radius=(isFormTool(job.tool) ? cutterGeometry(job.tool).maxRadiusMm : job.tool.diameterMm/2)+0.001;
    return (job.cuts ?? []).filter(([a,b])=>Math.max(-a[2],-b[2])>plane).map(([a,b])=>({
      minX:Math.min(a[0],b[0])-radius, maxX:Math.max(a[0],b[0])+radius,
      minY:Math.min(a[1],b[1])-radius, maxY:Math.max(a[1],b[1])+radius
    }));
  });
}
function floorConflicts(doc, jobs) {
  const conflicts = [];
  for (const job of jobs.values()) {
    if ((job.parentId && job.role !== 'v') || !job.supportingPocketIds?.length) continue;
    // The parent surface is the emitted floor, never the upward-rounded V start.
    const surface = jobs.get(job.supportingPocketIds[0]).depth;
    // The layer's own chain (ancestors and every layer stacked on it) is its floor, not a rival.
    const chain = new Set(floorChain(doc, job.layer.id));
    const others = doc.layers.filter(other => other.id !== job.layer.id && !chain.has(other.id) && !floorChain(doc, other.id).includes(job.layer.id));
    if (!others.length) continue;
    const children = [...jobs.values()].filter(j => (j.parentId ?? j.layer.id) === job.layer.id);
    // Protect the floor under the child's entire in-stock cutting envelope,
    // including the wider V sides above the floor. Other actors must actually
    // remove material below the supporting surface to invalidate that support.
    const boxes=cutBoxes(children,0);
    if (!boxes.length) continue;
    const bounds=boxes.reduce((b,p)=>({minX:Math.min(b.minX,p.minX),maxX:Math.max(b.maxX,p.maxX),
      minY:Math.min(b.minY,p.minY),maxY:Math.max(b.maxY,p.maxY)}));
    let region;
    for (const other of others) {
      const actors=[...jobs.values()].filter(j => (j.parentId ?? j.layer.id) === other.id);
      if (!cutBoxes(actors,surface).some(b=>b.minX<=bounds.maxX && b.maxX>=bounds.minX &&
          b.minY<=bounds.maxY && b.maxY>=bounds.minY)) continue;
      region ??= children.flatMap(j => cutSweep(j, 0));
      const removal = actors.flatMap(j => cutSweep(j, surface));
      if (region.length && removal.length && clipRegions(region, removal, Clipper.ClipType.ctIntersection).length) {
        conflicts.push({ layer: job.layer.id, other: other.id });
      }
    }
  }
  return conflicts;
}

function deepCenterRuns(lines, tabTop) {
  const runs = new Map();
  for (const line of lines) {
    const vertices = line.geometry.vertices;
    let run = [];
    function finishRun() {
      if (run.length) runs.set(JSON.stringify(run), run);
      run = [];
    }
    for (let i = 1; i < vertices.length; i++) {
      const a = vertices[i - 1], b = vertices[i];
      // Include the ends of every deep segment, including stationary
      // plunges at tab boundaries, at the precision of the emitted G-code.
      if (Number(a.z.toFixed(4)) < tabTop || Number(b.z.toFixed(4)) < tabTop) {
        if (!run.length) run.push(gridPoint(a));
        run.push(gridPoint(b));
      } else {
        finishRun();
      }
    }
    finishRun();
  }
  return [...runs.values()];
}

function holdingTabsRemain(group, layer, tool, depth, tabTop, tolerance) {
  const lines = cuttingLines(group);
  const finalContours = lines.filter(line => line.geometry.vertices.some(p => Number(p.z.toFixed(4)) === -depth))
    .map(line => line.geometry.vertices.map(gridPoint));
  if (!finalContours.length) return false;
  const radius = tool.diameterMm / 2 * clipScale;
  // A bridge should retain the requested width within the document's
  // flattening tolerance. Eroding the remaining material by half that
  // width tests connectivity through the tab rather than raised travel.
  const margin = layer.tabs.widthMm / 2 - Math.min(tolerance, layer.tabs.widthMm / 4);
  const sweepRadius = Math.ceil(radius + margin * clipScale) + 2;
  const sweep = offsetPaths(deepCenterRuns(lines, tabTop), sweepRadius, Clipper.EndType.etOpenRound);
  if (!sweep.length) return false;

  // Work within a rectangle large enough to contain every cutter sweep.
  // The design's nominal blank can be the finished outline (the scrap cut
  // may have surrounding stock), so this measures the profile's own tabs.
  const bounds = Clipper.Clipper.GetBounds([...sweep, ...finalContours]);
  const padding = Math.ceil(radius) + 1;
  const box = [{ X: bounds.left - padding, Y: bounds.top - padding },
    { X: bounds.right + padding, Y: bounds.top - padding },
    { X: bounds.right + padding, Y: bounds.bottom + padding },
    { X: bounds.left - padding, Y: bounds.bottom + padding }];
  const remaining = clipRegions([box], sweep, Clipper.ClipType.ctDifference, new Clipper.PolyTree());
  const components = [];
  for (let node = remaining.GetFirst(); node; node = node.GetNext()) {
    if (!node.IsHole()) components.push([node.Contour(), ...node.Childs().map(hole => hole.Contour())]);
  }

  // Each final contour needs a remaining connected region reaching from
  // the part inside its ordinary cutter sweep to stock beyond the sweep.
  // Material isolated by another deep cut, or left only in a tab-shaped
  // sliver, does not establish a holding connection.
  return finalContours.every(contour => {
    const inner = offsetPaths([contour], -radius, Clipper.EndType.etClosedPolygon);
    const outer = offsetPaths([contour], radius, Clipper.EndType.etClosedPolygon);
    return inner.length > 0 && outer.length > 0 && components.some(component =>
      clipRegions(component, inner, Clipper.ClipType.ctIntersection).length > 0 &&
      clipRegions(component, outer, Clipper.ClipType.ctDifference).length > 0);
  });
}

function contourChecks(result, layer, group, tabTop, tool) {
  // Non-union vector output has one group per depth pass per input contour.
  // Drilling instead has one group per input point.
  const groupsPerContour = group.children.length / layer.geometry.length;
  for (const [i, path] of layer.geometry.entries()) {
    const groups = group.children.slice(i * groupsPerContour, (i + 1) * groupsPerContour);
    const lines = groups.flatMap(cuttingLines);
    if (!lines.length) {
      report(result, 'feature-narrower-than-tool', 'Contour produced no toolpath', layer.id, 'error',
        layer.operation === 'drill' ? path : path.points[0]);
    }
    if (layer.tabs && lines.length) {
      const deep = lines.filter(line => line.geometry.vertices.some(p => p.z < tabTop - 1e-9));
      const width = layer.tabs.widthMm + tool.diameterMm;
      if (!deep.length || deep.some(line => !hasTabInterval(line.geometry.vertices, tabTop, width, tool.diameterMm))) {
        report(result, 'field-invalid', 'tabs.widthMm cannot be made on the offset contour', layer.id, 'error', path.points[0]);
      }
    }
    if (operationFor(layer) === 'CNC: Vector (no offset)' && !path.closed) {
      // The legacy worker closes every polyline with >2 vertices. Drop only
      // the synthetic closing edge from open engravings and on-line profiles.
      const [x, y] = path.points.at(-1);
      for (const line of lines) {
        const vertices = line.geometry.vertices;
        const end = vertices.findIndex(vertex => vertex.x === x && vertex.y === y);
        if (end < 0) {
          report(result, 'program-unsafe', 'Open contour endpoint vanished in worker output', layer.id);
        } else {
          vertices.splice(end + 1);
        }
      }
    }
  }
}

// The checker accepts compact words and comments. Read the same modal words
// for the estimate and preview, including motion in custom post snippets.
function words(line) {
  const code = line.replace(/\([^()]*\)|;.*/g, '').replace(/\s/g, '').toUpperCase();
  return Array.from(code.matchAll(/([A-Z])([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g),
    ([, letter, value]) => [letter, Number(value)]);
}

function motionState() {
  let position = [0, 0, 0];
  let motion;
  let feed;
  return line => {
    const block = words(line);
    const next = [...position];
    let axes = false;
    for (const [letter, value] of block) {
      if (letter === 'G' && (value === 0 || value === 1)) motion = value;
      if (letter === 'F') feed = value;
      const axis = 'XYZ'.indexOf(letter);
      if (axis >= 0) {
        next[axis] = value;
        axes = true;
      }
    }
    if (!axes) return null;
    const previous = position;
    position = next;
    return { motion, feed, from: previous, to: next };
  };
}

function adaptBody(body, recipe, maxVerticalFeed) {
  const readMotion = motionState();
  let emittedFeed;
  // The parity writer emits RPM inline and a per-layer M3 and fixed dwell.
  // Its CNC feed also stays modal across tab lifts. Set the plunge feed on
  // Z-only cuts, then restore the recipe's XY feed at the next XY cut.
  return body.split('\n').map(line => {
    const [code, ...comment] = line.split(';');
    if (/^\s*(?:M[35]\b|G4\s+P8\b)/.test(code)) return '';
    let adapted = code.replace(/\s*S[+-]?[\d.]+(?:e[+-]?\d+)?/gi, '');
    const move = readMotion(adapted);
    const explicitFeed = words(adapted).find(([letter]) => letter === 'F')?.[1];
    if (move?.motion === 1) {
      const vertical = move.from[0] === move.to[0] && move.from[1] === move.to[1] && move.from[2] !== move.to[2];
      let desiredFeed = vertical ? recipe.plunge : move.feed;
      const dz = Math.abs(move.to[2] - move.from[2]);
      if (!vertical && maxVerticalFeed !== undefined && dz > 0) {
        const length = Math.hypot(...move.to.map((p, i) => p - move.from[i]));
        desiredFeed = Math.floor(Math.min(desiredFeed, maxVerticalFeed * length / dz) * 1e4) / 1e4;
      }
      if (desiredFeed !== (explicitFeed ?? emittedFeed)) {
        adapted = adapted.replace(/\s*F[+-]?[\d.]+(?:e[+-]?\d+)?/gi, '').trimEnd() + ' F' + desiredFeed;
      }
      emittedFeed = desiredFeed;
    } else if (explicitFeed !== undefined) {
      emittedFeed = explicitFeed;
    }
    return [adapted, ...comment].join(';');
  }).join('\n');
}

function parseFinal(text, rapidSpeed) {
  const readMotion = motionState();
  const moves = [];
  let estimateMin = 0;
  for (const line of text.split(/\r\n|\n|\r/)) {
    const move = readMotion(line);
    if (!move) continue;
    const kind = move.motion === 0 ? 'rapid' : 'cut';
    estimateMin += Math.hypot(...move.to.map((value, i) => value - move.from[i])) /
      (kind === 'rapid' ? rapidSpeed : move.feed);
    // Points are motion targets, starting from the previous run's final
    // target (initially the logical origin). A retract may start below zero.
    const previous = moves.at(-1);
    if (previous?.kind === kind) previous.points.push(move.to);
    else moves.push({ kind, points: [move.to] });
  }
  return { moves, estimateMin };
}

function preview(toolpaths) {
  const all = toolpaths.flatMap(path => path.moves.flatMap(move => move.points));
  const min = [0, 0], max = [0, 0];
  for (const [x, y] of all) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
  }
  const viewBox = [min[0] - 1, -max[1] - 1, max[0] - min[0] + 2, max[1] - min[1] + 2].join(' ');
  const lines = [];
  for (const path of toolpaths) {
    let previous = [0, 0, 0];
    for (const { kind, points } of path.moves) {
      const positions = [previous, ...points].map(([x, y]) => x + ',' + -y).join(' ');
      const color = kind === 'rapid' ? '#999' : '#235d86';
      lines.push('  <polyline fill="none" stroke="' + color + '" stroke-width="0.15" points="' + positions + '"/>');
      previous = points.at(-1);
    }
  }
  return ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + viewBox + '">', ...lines, '</svg>', ''].join('\n');
}

function toolSummary(tool, version) {
  const { id, kind, diameterMm, angleDeg, tipDiameterMm } = tool;
  const summary = { id, kind,
    diameterMm: kind === 'roundover' ? 2 * tool.radiusMm + tipDiameterMm : diameterMm };
  if (angleDeg !== undefined) summary.angleDeg = angleDeg;
  if (tipDiameterMm !== undefined) summary.tipDiameterMm = tipDiameterMm;
  if (version === '0.2' || isFormTool(tool)) {
    summary.model = { id: tool.model?.id, version: tool.model?.version };
  }
  if (isFormTool(tool)) {
    if (kind === 'bowl') summary.cornerRadiusMm = tool.cornerRadiusMm;
    else Object.assign(summary, { radiusMm: tool.radiusMm, datum: tool.datum, zFrame: 'tip' });
  }
  return summary;
}

// A bowl removes its whole region: it may not overlap another bowl, a flat
// pocket or a V-carve that is not its own floor carve (design 0.2 section 4).
function layerConflicts(doc, result) {
  const bowls = doc.layers.filter(l => l.operation === 'bowl-pocket');
  for (const bowl of bowls) {
    for (const other of doc.layers) {
      if (other === bowl || other.operation === 'bowl-pocket' && doc.layers.indexOf(other) < doc.layers.indexOf(bowl)) continue;
      if (!['bowl-pocket', 'pocket', 'v-carve'].includes(other.operation) || other.floorLayerId === bowl.id) continue;
      // Floor parents use the emitted, depth-resolved proof below.
      if (other.operation !== 'bowl-pocket' && doc.layers.some(l => l.floorLayerId === bowl.id)) continue;
      const shared = clipRegions(regionGrid(bowl.geometry), regionGrid(other.geometry), Clipper.ClipType.ctIntersection);
      if (offsetPaths(shared, -2, Clipper.EndType.etClosedPolygon).length) {
        report(result, 'layer-conflict', `Layers ${bowl.id} and ${other.id} remove the same material`, bowl.id);
      }
    }
  }
}

async function runDesign({ designPath, profilePath, toolsPath, outDir, stamp }) {
  const designBytes = fs.readFileSync(designPath);
  const profileBytes = fs.readFileSync(profilePath);
  const toolsBytes = fs.readFileSync(toolsPath);
  const { doc, checks } = readDesign(designBytes.toString('utf8'));
  // Invalid documents remain disabled; only a recognized wire version is recovered.
  let wireVersion = doc?.version;
  if (!wireVersion) {
    try { const v = JSON.parse(designBytes).version; if (['0.1', '0.2'].includes(v)) wireVersion = v; } catch {}
  }
  const result = {
    format: 'carveburn.result', version: wireVersion === '0.2' ? '0.2' : '0.1',
    documentId: doc?.id ?? inputId(designBytes), profileId: inputId(profileBytes),
    engine: { name: 'cb-engine', version: '0.1.0' },
    inputs: { documentSha256: sha256(designBytes), profileSha256: sha256(profileBytes), toolsSha256: sha256(toolsBytes) },
    ok: false, checks, layers: [], files: [], toolpaths: [], estimateMin: 0
  };
  // The 0.2 result shape carries the document's own production metadata.
  if (wireVersion === '0.2') result.production = { fills: structuredClone(doc?.fills ?? []), ...(doc?.finish ? { finish: structuredClone(doc.finish) } : {}) };
  if (doc?.layers.some(l => l.tabs?.placement)) result.tabs = [];
  const destination = destinationFor(outDir, result.documentId);
  let profile, tools, unverified = false, retainingFixture, fixtureUnverified = false;
  try {
    // Read the state even when TODO markers prevent loading the machine limits.
    const snapshot = JSON.parse(profileBytes);
    unverified = snapshot.verified === false;
    profile = validateProfile(snapshot);
    tools = loadTools(toolsPath, { allowIncomplete: true });
    if (!toolsBytes.equals(fs.readFileSync(toolsPath))) {
      throw new Error('Tools changed while being read');
    }
  } catch (error) {
    report(result, 'field-invalid', error.message);
  }
  if (destination && exists(destination)) {
    if (unverified) report(result, 'profile-unverified', 'Machine profile is unverified; confirm it on the machine before publishing a program');
    return refuseDestination(result);
  }
  if (doc) result.layers = doc.layers.map(({ id }) => ({ id, uses: [] }));
  const safeZ = profile && doc ? jobClearance(profile, doc.blank.thicknessMm) : undefined;
  const stockTooThick = safeZ !== undefined && safeZ.max < safeZ.min;
  if (stockTooThick) {
    report(result, 'stock-over-safe-z', `Stock ${doc.blank.thicknessMm} mm thick leaves no safe Z; this machine profile allows at most ${mostStockMm(profile)} mm`);
  }
  const execution = {};
  if (doc?.version === '0.2') {
    for (const layer of doc.layers) if (['bowl-pocket', 'edge-roundover', 'perimeter-channel'].includes(layer.operation)) {
      let admitted;
      if (isFormTool(layer.tool) && tools) {
        const tool = matchTool(layer.tool, tools, doc.blank.material);
        if (!tool) {
          const datumMismatch = layer.tool.kind === 'roundover' && tools.some(t => t.kind === 'roundover' && t.radiusMm === layer.tool.radiusMm && t.tipDiameterMm === layer.tool.tipDiameterMm);
          report(result, datumMismatch ? 'tool-geometry-incomplete' : 'no-matching-tool', datumMismatch ? 'Installed roundover datum disagrees with the required radius-bottom datum' : 'No tool meets the requirement', layer.id);
          continue;
        }
        try {
          validateCutter(tool);
          admitted = validateCutterRecipe(tool, doc.blank.material);
          // Fixed program mode still authorizes only its one machine RPM.
          // Recipe mode checks every planned tool against its range below.
          if (profile && ((!stockTooThick && admitted.clearanceMm > safeZ.max) ||
              (profile.spindle.mode === 'program' && admitted.rpm !== profile.spindle.rpm))) {
            throw Object.assign(new Error('Recipe clearance or RPM conflicts with the machine profile'), { code: 'tool-recipe-incomplete' });
          }
        } catch (error) {
          report(result, error.code, error.message, layer.id);
          continue;
        }
      }
      if (layer.operation === 'bowl-pocket') {
        // Only plunge entry is planned: there is no roughing pass to open a cleared space.
        if (admitted && admitted.entry !== 'plunge') {
          report(result, 'operation-not-supported', 'Not implemented: cleared-space entry for a bowl pocket (no roughing pass opens the space)', layer.id);
        }
        continue;
      }
    }
    layerConflicts(doc, result);
    if (profile && doc.layers.filter(l=>!l.restOf).length>1 && !(profile.minWebMm>0) && !result.checks.some(c=>c.code==='clearance-policy-missing')) report(result,'clearance-policy-missing','Multiple removal layers require the maker minWebMm');
    if (doc.holding?.mode === 'fixture') {
      const fixture = profile?.fixtures?.find(f => f.id === doc.holding.fixtureId && f.verified && f.retainsAfterRelease === true);
      if (!fixture) fixtureUnverified = true;
      else {
        retainingFixture = fixture;
        result.holding = { mode:'fixture',fixtureRecordId:fixture.id,verified:true };
        execution.fixture = fixture;
      }
    } else if (doc.holding) {
      const fixture = profile?.fixtures?.find(f => f.id === doc.holding.fixtureRequirement && f.verified);
      if (!fixture) report(result, 'holding-unverified', 'Required fixture has no verified profile record');
      else if (doc.holding.mode === 'channel-skin' && (!fixture.minSkinMm || fixture.retainsAfterRelease !== true)) {
        report(result, 'holding-unverified', 'Channel fixture requires a maker minSkinMm and retention after release');
      } else if (doc.holding.mode === 'channel-skin' && doc.holding.skinMm < fixture.minSkinMm) {
        report(result, 'holding-region-removed', 'Skin is below the verified fixture minimum');
      } else {
        result.holding = { mode: doc.holding.mode, fixtureRecordId: fixture.id, verified: true };
        execution.fixture = fixture;
        if (fixture.retainsAfterRelease === true) retainingFixture = fixture;
      }
    }
    if (profile && !profile.fillPolicy && doc.fills?.some(f => f.kind !== 'none')) {
      report(result, 'fill-policy-missing', 'Epoxy and paint fills require the maker fillPolicy');
    }
  }
  const programs = [];
  // One zero serves every file, so the job's footprint is their union.
  const footprint = {};
  const flatStartRefusals = [];
  if (!hasErrors(result)) {
    const rapidSpeed = profile.post.rapidSpeed ?? 1000; // parity writer default
    if (!Number.isFinite(rapidSpeed) || rapidSpeed <= 0) report(result, 'field-invalid', 'post.rapidSpeed must be positive');
    if (stamp !== undefined && (typeof stamp !== 'string' || /[\r\n]/.test(stamp))) {
      report(result, 'field-invalid', 'stamp must be single-line text');
    }
    const jobs = new Map();
    const throughLayers = doc.layers.filter(l => l.operation === 'profile' && l.through);
    const newThroughAdmission = doc.version === '0.2' && (doc.holding?.mode === 'fixture' ||
      throughLayers.length > 1 || throughLayers.some(l => l.side === 'inside' || l.tabs || l.geometry.length > 1));
    for (const layer of doc.layers) {
      const tool = matchTool(layer.tool, tools, doc.blank.material);
      if (!tool) {
        report(result, 'no-matching-tool', 'No tool meets the requirement with a material recipe', layer.id);
        continue;
      }
      if (layer.operation === 'v-carve') {
        try {
          const supportingPocketIds = startPocket(doc, layer);
          if (layer.startDepthMm > 0 && (tool.tipDiameterMm ?? 0) !== 0) throw Object.assign(new Error('Floor V-carve requires an actual zero tip'), { code: 'operation-not-supported' });
          // Resolve the emitted pocket floor independently of document order.
          // All pocket children use the same nearest-quantum floor;
          // exact declared-depth equality is checked above.
          const parentFloor = doc.layers.find(p => p.id === layer.floorLayerId);
          const startDepth = parentFloor ? emittedFloorDepth(parentFloor) : round4(layer.startDepthMm ?? 0);
          // A flat-floor label may not start above its declared surface.
          // Refuse a fractional declaration rounded shallower rather than
          // inventing a deeper datum than the pocket actually emitted.
          if (parentFloor?.operation === 'pocket' && startDepth + 1e-9 < layer.startDepthMm) flatStartRefusals.push(layer.id);
          const material = tool.materials[doc.blank.material];
          const recipe = { ...material, stepdownMm: Math.floor(material.stepdownMm * 1e4 + 1e-7) / 1e4 };
          const floorTool = layer.floorTool ? matchTool(layer.floorTool, tools, doc.blank.material) : undefined;
          if (layer.floorTool && !floorTool) {
            report(result, 'no-matching-tool', 'No flat floor tool meets the requirement', layer.id);
            continue;
          }
          for (const candidate of [tool, floorTool].filter(Boolean)) {
            const r = candidate.materials[doc.blank.material];
            if (![candidate.diameterMm, candidate.cutLengthMm, r.feed, r.plunge, Math.floor(r.stepdownMm * 1e4 + 1e-7) / 1e4].every(n => Number.isFinite(n) && n > 0) ||
                !candidate.id || /[\\/\r\n\0]/.test(candidate.id) || tools.filter(t => t.id === candidate.id).length !== 1) {
              throw Object.assign(new Error('Invalid V-carve tool or recipe'), { code: 'field-invalid' });
            }
          }
          const floor = doc.limits?.minFloorMm ?? 3;
          const stockRoom = Number(stockAllowanceUnits(doc.blank.thicknessMm, floor,
            Math.max(startDepth, layer.startDepthMm ?? 0))) / 1e4;
          if (stockRoom < MIN_V_DEPTH_MM) {
            throw Object.assign(new Error(`Start depth must leave at least ${MIN_V_DEPTH_MM} mm of writable depth above the minimum floor`), { code: 'depth-beyond-stock' });
          }
          // Supply the already reserved, grid-sized room as virtual stock.
          // Subtracting physical stock and floor again would lose exact fits.
          const carved = vCarveJob(layer.geometry, {
            angleDeg: tool.angleDeg, bitDiameterMm: tool.diameterMm, tipDiameterMm: tool.tipDiameterMm ?? 0,
            cutLengthMm: tool.cutLengthMm, depthLimitMm: layer.depthLimitMm,
            stockThicknessMm: stockRoom, minFloorMm: 0,
            passDepthMm: recipe.stepdownMm, flatToolDiameterMm: floorTool?.diameterMm
          });
          const summary = result.layers.find(l => l.id === layer.id);
          Object.assign(summary, { ...(parentFloor ? { startDepthMm: startDepth } : {}), limitMm: carved.limitedBy === 'stock'
            ? stockRoom
            : carved.limitMm, limitedBy: carved.limitedBy });
          if (carved.limitedBy !== 'look') report(result, 'depth-limited', 'V-carve depth is limited by ' + carved.limitedBy, layer.id, 'warning');
          const depth = carved.vPaths.reduce((d, line) => line.reduce((m, p) => Math.max(m, -p.z), d), 0);
          const totalDepth = round4(startDepth + Math.max(depth, carved.flatPocket?.depthMm ?? 0));
          if (!depthFitsStock(totalDepth, doc.blank.thicknessMm, floor)) {
            throw Object.assign(new Error('Start depth plus V-carve and flat floor depth exceeds stock thickness minus minimum floor'), { code: 'depth-beyond-stock' });
          }
          jobs.set(layer.id, { layer, tool, recipe, depth: round4(startDepth + depth), startDepth, supportingPocketIds,
            vPaths: carved.vPaths, parentId: layer.id, role: 'v' });
          if (carved.flatPocket) {
            const floor = carved.flatPocket;
            if (round4(startDepth + floor.depthMm) > floorTool.cutLengthMm) {
              if (doc.version === '0.2') report(result, 'tool-reach-insufficient', 'Floor exceeds flat tool cutting length', layer.id);
              throw Object.assign(new Error('Floor exceeds flat tool cutting length'), { code: 'depth-beyond-tool-reach' });
            }
            let floorId = 'floor:' + layer.id;
            while (doc.layers.some(l => l.id === floorId) || jobs.has(floorId)) floorId = 'floor:' + floorId;
            const floorLayer = { id: floorId, operation: 'pocket', geometry: floor.geometry };
            const r = floorTool.materials[doc.blank.material];
            jobs.set(floorLayer.id, { layer: floorLayer, tool: floorTool, recipe: { ...r, stepdownMm: Math.floor(r.stepdownMm * 1e4 + 1e-7) / 1e4 },
              depth: round4(startDepth + floor.depthMm), startDepth, supportingPocketIds, flatPocket: floor, tipDiameterMm: tool.tipDiameterMm ?? 0, parentId: layer.id, role: 'floor' });
          }
        } catch (error) {
          report(result, generationErrorCode(error), error.message, layer.id, 'error', error.at);
        }
        continue;
      }
      if (layer.operation === 'edge-roundover') {
        try {
          const recipe = tool.materials[doc.blank.material];
          if (!tool.id || /[\\/\r\n\0]/.test(tool.id) || tools.filter(t => t.id === tool.id).length !== 1) throw Object.assign(new Error('Invalid roundover tool ID'), { code: 'field-invalid' });
          const roundover = planRoundover({ layer, tool, recipe, blank: doc.blank, toleranceMm: doc.geometryToleranceMm,
            ...(doc.holding?.mode === 'channel-skin' ? { channelDepthMm: channelDepth(doc) } : {}) });
          jobs.set(layer.id, { layer, tool, recipe, depth: round4(tool.radiusMm + tool.datum.tipBelowDatumMm), roundover });
        } catch (error) { report(result, generationErrorCode(error), error.message, layer.id); }
        continue;
      }
      const requestedDepth = layer.operation === 'perimeter-channel' ? channelDepth(doc) :
        layer.through ? doc.blank.thicknessMm + profile.breakthroughMm : layer.depthMm;
      const depth = layer.operation === 'bowl-pocket' ? emittedFloorDepth(layer) : round4(requestedDepth);
      const material = tool.materials[doc.blank.material];
      const release = doc.holding?.mode === 'channel-skin' && layer.id === doc.holding.releaseLayerId;
      const recipe = { ...material, stepdownMm: layer.operation === 'perimeter-channel' || release ? Math.floor(material.stepdownMm*1e4+1e-8)/1e4 : round4(material.stepdownMm) };
      const bowl = layer.operation === 'bowl-pocket';
      // The profile loader checks finiteness. Prevent zero or negative
      // increments from reaching the worker's depth loops.
      if (![depth, tool.diameterMm, recipe.feed, recipe.plunge, recipe.stepdownMm].every(value => Number.isFinite(value) && value > 0) ||
          !tool.id || /[\\/\r\n\0]/.test(tool.id) || tools.filter(other => other.id === tool.id).length !== 1) {
        report(result, 'field-invalid', 'Invalid depth, tool ID, diameter or recipe for this layer', layer.id);
        continue;
      }
      if (bowl) {
        try {
          if (requestedDepth > tool.usableReachMm) throw Object.assign(new Error('Requested bowl depth exceeds usable reach'), { code: 'tool-reach-insufficient' });
          if (!depthFitsStock(depth, doc.blank.thicknessMm, doc.limits?.minFloorMm ?? 3)) {
            throw Object.assign(new Error('Written bowl depth leaves less than the minimum stock floor'), { code: 'depth-beyond-stock' });
          }
          const plan = planBowl({ layer: { ...layer, depthMm: depth }, tool, recipe, toleranceMm: doc.geometryToleranceMm });
          Object.assign(result.layers.find(l => l.id === layer.id), { flatFloor: plan.flatFloor });
          jobs.set(layer.id, { layer, tool, depth, recipe, bowl: plan });
        } catch (error) {
          report(result, generationErrorCode(error), error.message, layer.id, 'error', error.at);
        }
        continue;
      }
      if (depth > tool.cutLengthMm) {
        report(result, doc.version === '0.2' ? 'tool-reach-insufficient' : 'depth-beyond-tool-reach', 'Resolved depth ' + depth + ' mm exceeds the cutting length ' + tool.cutLengthMm + ' mm of ' + tool.id, layer.id);
        continue;
      }
      if (layer.operation === 'perimeter-channel') {
        try {
          const channel = planChannel({ layer, tool, recipe, doc });
          jobs.set(layer.id, { layer, tool, recipe, depth: channel.depth, channel });
        } catch (error) { report(result, generationErrorCode(error), error.message, layer.id); }
        continue;
      }
      if (release) {
        try {
          jobs.set(layer.id, { layer, tool, recipe, depth, release: planRelease({ layer, tool, recipe, depth }) });
        } catch (error) { report(result, generationErrorCode(error), error.message, layer.id); }
        continue;
      }
      let floorStart = {};
      if (layer.startDepthMm > 0) {
        try {
          const supportingPocketIds = startPocket(doc, layer);
          const parentFloor = doc.layers.find(p => p.id === layer.floorLayerId);
          const startDepth = emittedFloorDepth(parentFloor);
          if (parentFloor.operation === 'pocket' && startDepth + 1e-9 < layer.startDepthMm) flatStartRefusals.push(layer.id);
          if (!(depth > startDepth)) throw Object.assign(new Error('Written final depth must be below the starting floor'), { code: 'floor-reference-invalid' });
          if (!depthFitsStock(depth, doc.blank.thicknessMm, doc.limits?.minFloorMm ?? 3)) {
            throw Object.assign(new Error('Written final depth leaves less than the minimum stock floor'), { code: 'depth-beyond-stock' });
          }
          floorStart = { startDepth, supportingPocketIds };
          result.layers.find(l => l.id === layer.id).startDepthMm = startDepth;
        } catch (error) {
          report(result, generationErrorCode(error), error.message, layer.id);
          continue;
        }
      }
      let plannedLayer = layer;
      if (doc.version === '0.2' && layer.operation === 'profile' && layer.through && layer.geometry.length > 1) {
        // Within one release layer, cut every nested counter before the
        // enclosing outline. Keep disjoint contours in the producer's order.
        const depth = p => layer.geometry.filter(q => q !== p && contains(q.points,{x:p.points[0][0],y:p.points[0][1]})).length;
        plannedLayer = { ...layer, geometry:[...layer.geometry].sort((a,b) => depth(b)-depth(a)) };
      }
      jobs.set(layer.id, { layer:plannedLayer, tool, depth, recipe, ...floorStart });
    }
    if (profile.spindle.mode === 'recipe') {
      // Include generated flat-floor jobs as well as declared layers. Only
      // selected recipes need an RPM; never substitute a default or clamp.
      for (const { tool, recipe, layer, parentId } of jobs.values()) {
        if (!Number.isFinite(recipe.rpm) || !(recipe.rpm > 0)) {
          report(result, 'tool-recipe-incomplete', `Tool ${tool.id}: materials.${doc.blank.material}.rpm must be a positive finite number`, parentId ?? layer.id);
        } else if (recipe.rpm < profile.spindle.minRpm || recipe.rpm > profile.spindle.maxRpm) {
          report(result, 'tool-recipe-incomplete', `Tool ${tool.id}: recipe rpm ${recipe.rpm} outside spindle range ${profile.spindle.minRpm}-${profile.spindle.maxRpm}`, parentId ?? layer.id);
        }
      }
    }
    if (doc.version === '0.2') {
      for (const { tool, layer, parentId } of jobs.values()) {
        try {
          validateToolModel(tool);
        } catch (error) {
          report(result, error.code, `Tool ${tool.id}: ${error.message}`, parentId ?? layer.id);
        }
      }
    }
    for (const job of jobs.values()) if (job.layer.restOf) {
      const parent = jobs.get(job.layer.restOf);
      if (!parent || job.tool.kind !== 'flat' || parent.tool.kind !== 'flat' ||
          job.tool.diameterMm >= parent.tool.diameterMm) {
        report(result, 'field-invalid', 'Rest pocket requires a strictly smaller flat than its parent', job.layer.id);
      }
    }
    if (!hasErrors(result) && jobs.size) {
      // Published SVGs and proofs use emitted moves, not browser stroke meshes.
      const legacy = loadLegacy({ preview: false });
      const clearedPockets = new Map();
      const chainIds = id => {
        const ids = [];
        for (let at = id; at; at = jobs.get(at)?.layer.restOf) ids.unshift(at);
        return ids;
      };
      const chainSweep = ids => clipRegions(ids.flatMap(id => {
        const j = jobs.get(id);
        return j.cuts?.length ? cutSweep(j, j.depth, { strict: false, reserve: -2 }) : [];
      }), [], Clipper.ClipType.ctUnion);
      const openedPocket = job => {
        const r = job.tool.diameterMm / 2 * clipScale;
        return offsetPaths(offsetPaths(regionGrid(job.layer.geometry), -r, Clipper.EndType.etClosedPolygon), r, Clipper.EndType.etClosedPolygon);
      };
      // Index only rest chains: ordinary floor checks retain constant-time
      // support lookup without scanning unrelated jobs for every carve.
      const restChains = new Map();
      for (const job of jobs.values()) if (job.layer.restOf) {
        const root = chainIds(job.layer.id)[0];
        if (!restChains.has(root)) restChains.set(root, [root]);
        restChains.get(root).push(job.layer.id);
      }
      const memberChains = new Map([...restChains.values()].flatMap(ids => ids.map(id => [id, ids])));
      const chainMembers = id => memberChains.get(id) ?? [id];
      const supportingPockets = new Set([...jobs.values()].flatMap(job => job.supportingPocketIds ?? []));
      const post = { rapidSpeed, hasSpindle: true, startGcode: profile.post.startGcode, endGcode: profile.post.endGcode };
      let scheduled, plan = [];
      const fileLayers = new Map();
      try {
        plan = [...jobs.values()].map(({ layer, tool, flatPocket, parentId }) => {
          if (doc.version !== '0.2') return { ...layer, toolId: tool.id };
          const parent = flatPocket ? jobs.get(parentId).layer : layer;
          const floor = [...jobs.values()].find(j => j.flatPocket && j.parentId === layer.id);
          return { ...layer, toolId: tool.id, internalVFloor: !!flatPocket,
            after: [...(parent.after ?? []), ...(parent.restOf ? [parent.restOf] : []), ...(floor ? [floor.layer.id] : [])],
            ...(parent.floorLayerId ? { floorLayerId: parent.floorLayerId } : {}) };
        });
        const releaseDeps = doc.version === '0.2' ? releaseDependencies(plan) : new Map();
        if (doc.version === '0.2') for (const layer of plan) {
          // Stage order also belongs in the manifest, even when the producer
          // omitted every optional after. Internal floor jobs stay in carve.
          layer.after = [...new Set([...layer.after, ...plan.filter(p => stageV02(p) < stageV02(layer)).map(p => p.id), ...(releaseDeps.get(layer.id) ?? [])])];
        }
        scheduled = schedule(plan, doc.version);
      } catch (error) {
        report(result, generationErrorCode(error), error.message);
        scheduled = [];
      }
      const bodies = new Map(), generatedFiles = [];
      let topology;
      const needsCellOrder = doc.version === '0.2' && throughLayers.length &&
        (!doc.holding || doc.holding.mode === 'fixture');
      const assembleFile = (file,writtenIds) => {
        const parts = writtenIds.map(id => bodies.get(id));
        const minZ = Math.min(0,...writtenIds.map(id => -jobs.get(id).depth));
        const recipeSpindle = profile.spindle.mode === 'recipe';
        const rpm = recipeSpindle ? jobs.get(writtenIds[0]).recipe.rpm : profile.spindle.rpm;
        if (profile.spindle.mode === 'program' || recipeSpindle) {
          let start = 'M3 S' + rpm + '\n';
          if (profile.spindle.spinUpSec !== undefined) start += 'G4 P' + profile.spindle.spinUpSec + '\n';
          parts.unshift(start);
          parts.push('M5\n');
        }
        const text = assembleProgram(parts, post, stamp ?? doc.createdAt);
        const checked = checkProgram(text, profile, { minZ, clearance: safeZ, footprint, tool: jobs.get(file.layerIds[0]).tool, ...(recipeSpindle ? { rpm } : {}) });
        if (!checked.ok) {
          for (const message of checked.errors) report(result, 'program-unsafe', 'File ' + file.file + ': ' + message);
          return;
        }
        const { moves, estimateMin } = parseFinal(text, rapidSpeed);
        const fileNumber = result.files.length + 1;
        const name = fileNumber + '-' + file.toolId + '.nc';
        programs.push({ name, text });
        const entry = { name, tool: toolSummary(jobs.get(file.layerIds[0]).tool, doc.version), estimateMin, sha256: sha256(text) };
        if (recipeSpindle) entry.rpm = rpm;
        if (doc.version === '0.2') {
          // Stage and prerequisites from the same plan the schedule followed.
          const byId = new Map(plan.map(l => [l.id, l]));
          const needs = new Set(file.layerIds.flatMap(id => [...(byId.get(id).after ?? []), ...(byId.get(id).floorLayerId ? [byId.get(id).floorLayerId] : [])]));
          entry.stage = stageNames[stageV02(byId.get(file.layerIds[0])) - 1];
          entry.dependsOn = [...new Set(result.files.filter(f => fileLayers.get(f.name).some(id => needs.has(id))).map(f => f.name))];
        }
        fileLayers.set(name, [...writtenIds]);
        result.files.push(entry);
        result.toolpaths.push({ file: fileNumber, moves });
        for (const id of writtenIds) {
          const job = jobs.get(id);
          result.layers.find(layer => layer.id === (job.parentId ?? id)).uses.push({ file: fileNumber, toolId: file.toolId, role: job.role ?? 'cut' });
        }
      };
      for (const file of scheduled) {
        const writtenIds = [];
        const firstCheck = result.checks.length;
        const fileHasErrors = () => result.checks.slice(firstCheck).some(check => check.severity === 'error');
        for (const id of file.layerIds) {
          const { layer, tool, recipe, depth, vPaths, flatPocket, tipDiameterMm, parentId, startDepth = 0, supportingPocketIds, bowl, roundover, channel, release } = jobs.get(id);
          const index = doc.layers.findIndex(l => l.id === (parentId ?? id));
          try {
            if (supportingPocketIds?.length && layer.operation !== 'engrave') {
              const region = regionGrid(jobs.get(parentId ?? id).layer.geometry);
              const covered = supportingPocketIds.some(pocketId => {
                const sweep = chainMembers(pocketId).length > 1 ? chainSweep(chainMembers(pocketId)) : clearedPockets.get(pocketId);
                return sweep && clipRegions(region, sweep, Clipper.ClipType.ctDifference).length === 0;
              });
              if (!covered) {
                report(result, 'floor-carve-outside-flat', `${parentId ? 'V-carve' : 'Pocket'} region leaves the actual cleared flat pocket floor`, parentId ?? id);
                continue;
              }
            }
            // Generate floor clearing relative to its own surface, then translate.
            const relativeDepth = flatPocket ? flatPocket.depthMm : !vPaths && startDepth > 0 ? round4(depth - startDepth) : depth;
            const tabTop = layer.tabs ? tabTopFor(layer, doc.blank.thicknessMm) : 0;
            if (!validateTabs(result, layer, doc.blank.thicknessMm, depth, tabTop)) continue;
            let paths = layer.operation === 'drill' ? layer.geometry.map(drillSquare) : layer.geometry;
            if (layer.restOf) {
              const opened = openedPocket(jobs.get(id));
              // Match the existing floor sweep's explicit 0.01 mm tolerance;
              // writer/chord slivers must not grow into entire extra passes.
              const cleared = offsetPaths(chainSweep(chainIds(layer.restOf)), 0.01 * clipScale, Clipper.EndType.etClosedPolygon);
              const residual = clipRegions(opened, cleared, Clipper.ClipType.ctDifference);
              const remaining = residual.length ? clipRegions(opened, chainSweep(chainIds(layer.restOf)), Clipper.ClipType.ctDifference) : [];
              // FreeCAD's shape in words: grow remaining by the NEW diameter,
              // then clip to the new tool's opened pocket. No design sweep.
              const rest = clipRegions(opened, offsetPaths(remaining, tool.diameterMm * clipScale,
                Clipper.EndType.etClosedPolygon), Clipper.ClipType.ctIntersection);
              const restAreaMm2 = Math.abs(rest.reduce((a,p) => a + Clipper.Clipper.Area(p), 0)) / clipScale ** 2;
              Object.assign(result.layers.find(l => l.id === id), { toolId: tool.id, restAreaMm2 });
              paths = rest.map(r => ({ closed: true, points: r.map(p => [p.X / clipScale, p.Y / clipScale]) }));
              if (!paths.length) {
                jobs.get(id).cuts = [];
                continue;
              }
            }
            const request = pathsToToolpathObject(paths, camFor(layer, tool, recipe, profile, safeZ, relativeDepth, tabTop), legacy.THREE);
            let output;
            if (roundover) {
              request.userData.inflated = roundoverGroup(roundover, legacy.THREE);
              output = request;
            } else if (channel || release) {
              request.userData.inflated = bowlGroup(channel ?? release, legacy.THREE);
              output = request;
            } else if (bowl) {
              request.userData.inflated = bowlGroup(bowl, legacy.THREE);
              output = request;
            } else if (vPaths) {
              const group = new legacy.THREE.Group();
              group.userData.toolDia = tool.diameterMm;
              for (const points of vPaths) {
                const geometry = new legacy.THREE.Geometry();
                geometry.vertices = points.map(p => new legacy.THREE.Vector3(p.x, p.y, round4(p.z - startDepth)));
                group.add(new legacy.THREE.Line(geometry, new legacy.THREE.LineBasicMaterial()));
              }
              request.userData.inflated = group;
              output = request;
            } else {
              try {
                output = await legacy.runWorker(JSON.stringify(request.toJSON()), index);
              } catch (error) {
                if (layer.operation !== 'pocket' || error.message !==
                  'Pocket has a reachable centre region that collapses at the tool radius') throw error;
                request.userData.inflated = require('./pocket').collapsedPocket(paths,
                  tool.diameterMm / 2, recipe.stepover, relativeDepth, recipe.stepdownMm, legacy.THREE);
                output = request;
              }
              // The worker returns normally when its very first inset vanishes.
              // Use the same reserved erosion as the collapsed-region remedy.
              if (layer.operation === 'pocket' && !cuttingLines(output.userData.inflated).length) {
                request.userData.inflated = require('./pocket').collapsedPocket(paths,
                  tool.diameterMm / 2, recipe.stepover, relativeDepth, recipe.stepdownMm, legacy.THREE);
                output = request;
              }
            }
            let profileTabsProved;
            if (doc.version === '0.2' && layer.operation === 'profile' && layer.through && layer.tabs && !layer.tabs.placement) {
              // The worker measures raised travel, while the contract asks
              // for surviving bridge width. Curvature can shorten that bridge.
              // Widen only the raised interval, with a bounded re-plan, and
              // keep the existing physical-width proof as the acceptance gate.
              for (let attempt=0; attempt<=8; attempt++) {
                if (output.userData.inflated.userData.profileOffsetFailed) break;
                profileTabsProved = holdingTabsRemain(output.userData.inflated,layer,tool,depth,tabTop,doc.geometryToleranceMm);
                if (profileTabsProved || attempt === 8) break;
                request.userData.camTabWidth *= 1.25;
                output = await legacy.runWorker(JSON.stringify(request.toJSON()),index);
              }
            }
            const group = output.userData.inflated;
            // Placement chooses an entry before conventional reverses the lifted XYZ walk.
            const deferDirection = layer.tabs?.placement && direction.directionFor(layer) === 'conventional';
            if (!bowl && !roundover && !channel && !release && !vPaths && !deferDirection) traverseGroup(group, layer);
            if (group.userData.profileOffsetFailed) {
              report(result, 'feature-narrower-than-tool', 'Profile boundaries interfere at the tool radius', id);
              continue;
            }
            if (flatPocket) {
              const parent = jobs.get(parentId);
              const corners = floorCorners(flatPocket, cuttingLines(group).map(l => l.geometry.vertices), {
                angleDeg: parent.tool.angleDeg, tipDiameterMm, passDepthMm: parent.recipe.stepdownMm
              });
              // Floor jobs run before their V job, so append after its contours.
              const spacing = 0.1 * Math.tan(parent.tool.angleDeg * Math.PI / 360) + tipDiameterMm;
              // The coverage proof has run: only ever add to the paths it certified.
              const rows = linkFloorRows(corners, flatPocket, spacing);
              if (!rowsClear(rows, parent.layer.geometry, parent.tool.angleDeg, tipDiameterMm)) {
                report(result, 'program-unsafe', 'A V floor cleanup row leaves the contour', parentId);
                continue;
              }
              for (const line of rows) parent.vPaths.push(line);
              if (!cuttingLines(group).length) continue;
            } else if (!cuttingLines(group).length) {
              report(result, 'feature-narrower-than-tool', 'Layer produced no toolpath', parentId ?? id);
              continue;
            }
            if (layer.operation === 'pocket' && !flatPocket) pocketChecks(result, parentId ? { ...layer, id: parentId } : layer.restOf ? { ...layer, geometry: paths } : layer, group, tool.diameterMm / 2, doc.geometryToleranceMm, chainMembers(id).length > 1);
            else if (!vPaths && !flatPocket && !bowl && !roundover && !channel && !release)
              contourChecks(result, layer.tabs?.placement ? { ...layer, tabs:undefined } : layer, group, tabTop, tool);
            // Pocket and engrave passes are generated relative to the floor.
            // Translate before proving the physical sweep, just like V paths.
            if (startDepth > 0 && !vPaths && !flatPocket) {
              for (const line of cuttingLines(group)) for (const p of line.geometry.vertices) p.z = round4(p.z - startDepth);
            }
            if (supportingPocketIds?.length) {
              group.updateMatrixWorld(true);
              const runs = cuttingLines(group).map(line => line.geometry.vertices.map(vertex => line.localToWorld(vertex.clone())));
              let failure = 'floor';
              const proved = supportingPocketIds.some(pocketId => {
                const sweep = chainMembers(pocketId).length > 1 ? chainSweep(chainMembers(pocketId)) : clearedPockets.get(pocketId), support = jobs.get(pocketId);
                if (!sweep) return false;
                // A bowl floor is checked against the cutter's real radius at
                // each height; a flat pocket keeps the complete cutter disc.
                if (support?.bowl) {
                  const floorStart = flatPocket ? 0 : support.depth, cutting = { ...tool, envelope: undefined };
                  if (!bowlFloorClear(runs, sweep, support, cutting, floorStart, doc.geometryToleranceMm)) return false;
                  if (tool.envelope && !bowlFloorClear(runs, sweep, support, guardedEnvelope(tool), floorStart, doc.geometryToleranceMm)) { failure = 'envelope'; return false; }
                  return true;
                }
                const grid = runs.map(run => run.map(gridPoint));
                const envelope = offsetPaths(grid, Math.ceil((tool.diameterMm / 2 + doc.geometryToleranceMm) * clipScale) + 2, Clipper.EndType.etOpenRound);
                return envelope.length > 0 && !clipRegions(envelope, sweep, Clipper.ClipType.ctDifference).length;
              });
              if (!proved && failure === 'envelope') report(result, 'tool-envelope-collision', `Tool ${tool.id} shank or holder meets the bowl surface above the label floor`, parentId ?? id);
              else if (!proved) report(result, 'floor-carve-outside-flat', 'Cutter swept envelope leaves the proved flat floor', parentId ?? id);
            }
            if (doc.version === '0.2') {
              // Use generated paths for every removal, including open engraving,
              // drilling and compensated profiles. A floor child is intentional.
              group.updateMatrixWorld(true);
              const owner = doc.layers.find(l => l.id === parentId) ?? layer;
              const ownChain = floorChain(doc, owner.id);
              const others = doc.layers.filter(b => b.operation === 'bowl-pocket' && b.id !== id && !ownChain.includes(b.id));
              for (const b of others) {
                let conflict = false;
                for (const line of cuttingLines(group)) {
                  const pts = line.geometry.vertices.map(v => line.localToWorld(v.clone()));
                  for (let k = 1; k < pts.length && !conflict; k++) {
                    const a = pts[k - 1], c = pts[k];
                    const radius = stockCuttingRadius(tool, Math.min(a.z, c.z));
                    if (!radius) continue;
                    const sweep = offsetPaths([[gridPoint(a), gridPoint(c)]], Math.ceil(radius * clipScale) + 2, Clipper.EndType.etOpenRound);
                    conflict = clipRegions(sweep, regionGrid(b.geometry), Clipper.ClipType.ctIntersection).length > 0;
                  }
                  if (conflict) break;
                }
                if (conflict) report(result, 'layer-conflict', `Layer ${id} cuts across bowl ${b.id}`, id);
              }
            }
            if (fileHasErrors()) continue;
            if (layer.through && layer.tabs && !layer.tabs.placement && !(profileTabsProved ?? holdingTabsRemain(group, layer, tool, depth, tabTop, doc.geometryToleranceMm))) {
              report(result, 'feature-narrower-than-tool', 'Full-depth cutter sweep leaves no adequate holding tab', id);
              continue;
            }
            if (flatPocket && startDepth > 0) {
              for (const line of cuttingLines(group)) {
                for (const p of line.geometry.vertices) p.z = round4(p.z - startDepth);
              }
            }
            let body;
            if (channel || release || roundover) {
              // These writers state four decimals. Round the entire required
              // height upward, including the roundover's own recipe clearance.
              const minimum = roundover ? Math.max(safeZ.min, recipe.clearanceMm) : safeZ.min;
              const clearance = writtenAbove(minimum);
              if (clearance > safeZ.max) {
                const message = roundover && recipe.clearanceMm > safeZ.min
                  ? `The bit's recipe clearance ${minimum} mm and ceiling ${safeZ.max} mm above stock top leave no height on the 4-decimal grid (0.0001 mm)`
                  : `The profile's safe height window (minimum ${minimum} mm and ceiling ${safeZ.max} mm above stock top) leaves no height on the 4-decimal grid (0.0001 mm)`;
                report(result, 'program-unsafe', message, parentId ?? id);
                continue;
              }
              body = roundover ? roundoverBody(roundover, recipe, clearance) : holdingBody(channel ?? release, recipe, clearance);
            } else {
              body = adaptBody(toolpathGcode(output, index, post), recipe,
                vPaths ? Math.min(recipe.plunge, profile.maxFeed.z) : undefined);
            }
            if (startDepth > 0 && !vPaths && !flatPocket) {
              // Retain the checker's ban on subzero rapids. Feed through the
              // proved air to the floor before plunging the first depth step.
              body = body.replace(/^G0 Z0$/gm, `G0 Z0\nG1 F${recipe.plunge} Z${(-startDepth).toFixed(4)}; Approach cleared floor`);
            }
            const emitted = jobs.get(id);
            emitted.cuts = emittedCuts(body);
            emitted.sweeps = new Map();
            if (layer.tabs?.placement) emitted.tabOutput = {output,index,tabTop};
            if (supportingPocketIds?.length && layer.operation !== 'engrave') {
              // Bound the emitted below-floor footprint, including one writer
              // Z quantum. Wide cones amplify that quantum beyond XY tolerance.
              const owner = parentId ? jobs.get(parentId) : emitted;
              const guarded = { ...emitted, sweeps: new Map(), tool: tool.kind === 'v' ?
                { ...tool, tipDiameterMm: (tool.tipDiameterMm ?? 0) + 2 * 0.0001 * Math.tan(tool.angleDeg * Math.PI / 360) } : tool };
              const removal = cutSweep(guarded, startDepth, { strict: false });
              const allowed = offsetPaths(regionGrid(owner.layer.geometry), Math.floor(doc.geometryToleranceMm * clipScale) - 4, Clipper.EndType.etClosedPolygon);
              if (clipRegions(removal, allowed, Clipper.ClipType.ctDifference).length) {
                report(result, 'floor-carve-outside-flat', 'Emitted below-floor footprint cannot be proved inside the label at writer precision', parentId ?? id);
              }
            }
            if (supportingPockets.has(id)) {
              // Prove only the physical flat cross-section of emitted parent
              // cuts. The bowl's published floor additionally excludes fillets.
              const sweep = cutSweep(emitted, depth, { strict: false, reserve: -2 });
              clearedPockets.set(id, bowl ? clipRegions(sweep, regionGrid(bowl.flatFloor), Clipper.ClipType.ctIntersection) : sweep);
            }
            if (body) bodies.set(id,body);
          } catch (error) {
            report(result, generationErrorCode(error), 'Toolpath generation failed: ' + error.message, parentId ?? id);
          }
        }
        writtenIds.push(...file.layerIds.filter(id => bodies.has(id)));
        if (fileHasErrors() || !writtenIds.length) continue;
        // Keep legacy generation/program diagnostics interleaved exactly as
        // before. Only through work needs assembly deferred for cell ordering.
        if (needsCellOrder) generatedFiles.push({...file,layerIds:writtenIds});
        else assembleFile(file,writtenIds);
      }
      // Prove a completed chain against what its smallest cutter can reach.
      for (const job of jobs.values()) if (job.layer.restOf &&
          ![...jobs.values()].some(j => j.layer.restOf === job.layer.id)) {
        const ids = chainIds(job.layer.id);
        const root = jobs.get(ids[0]).layer;
        const vertices = ids.flatMap(id => (jobs.get(id).cuts ?? []).flatMap(([a,b]) => [a,b])).map(p=>({x:p[0],y:p[1]}));
        const holes = root.geometry.filter(p=>area(p.points)<0);
        for (const {points} of root.geometry.filter(p=>area(p.points)>0)) {
          const innerHoles = holes.filter(h=>contains(points,{x:h.points[0][0],y:h.points[0][1]}));
          if (!vertices.some(v=>contains(points,v)&&!innerHoles.some(h=>contains(h.points,v))))
            report(result,'feature-narrower-than-tool','Pocket contour produced no toolpath',root.id,'error',points[0]);
        }
        const sweep = offsetPaths(chainSweep(ids), 0.01 * clipScale, Clipper.EndType.etClosedPolygon);
        if (clipRegions(openedPocket(job), sweep, Clipper.ClipType.ctDifference).length) {
          report(result, 'floor-not-cleared', 'Emitted rest chain leaves reachable floor material', ids[0]);
        }
      }
      // New placement sees every complete cutter cell and every other cut
      // below its top. Plan all layers before applying any lift, so neither
      // generation order nor a worker's start/direction can affect positions.
      if (!hasErrors(result) && doc.layers.some(l => l.tabs?.placement)) {
        result.tabs = [];
        try {
          const completeTopology = releaseCells(doc,jobs,cutSweep);
          const placement = planTabs(doc,jobs,cutSweep,completeTopology,retainingFixture);
          result.tabs = placement.tabs;
          result.checks.push(...placement.checks);
          if (!hasErrors(result)) for (const [id,footprints] of placement.plans) {
            const job = jobs.get(id), { output,index,tabTop } = job.tabOutput;
            const group = output.userData.inflated;
            try {
              liftTabs(group,footprints,tabTop);
              if (direction.directionFor(job.layer) === 'conventional') traverseGroup(group,job.layer);
            }
            catch (error) { report(result,generationErrorCode(error),error.message,id); continue; }
            // Auto may leave whole contours untabbed when the verified fixture
            // retains them. The final freed-region proof records that holding.
            if (footprints.length && !(retainingFixture && job.layer.tabs.placement === 'auto') &&
                !holdingTabsRemain(group,job.layer,job.tool,job.depth,tabTop,doc.geometryToleranceMm)) {
              report(result,'feature-narrower-than-tool','Full-depth cutter sweep leaves no adequate holding tab',id);
              continue;
            }
            const body = adaptBody(toolpathGcode(output,index,post),job.recipe);
            bodies.set(id,body); job.cuts = emittedCuts(body); job.sweeps = new Map();
          }
        } catch (error) { report(result,generationErrorCode(error),error.message); }
      }
      scheduled = generatedFiles;
      if (!hasErrors(result) && needsCellOrder) {
        try {
          topology = releaseCells(doc,jobs,cutSweep);
          const deps = cellDependencies(plan,topology,jobs,cutSweep);
          for (const layer of plan) layer.after = [...new Set([...layer.after,...(deps.get(layer.id) ?? [])])];
          scheduled = schedule(plan,doc.version).map(file => ({...file,layerIds:file.layerIds.filter(id=>bodies.has(id))})).filter(file=>file.layerIds.length);
        } catch (error) {
          report(result,generationErrorCode(error),error.message);
          scheduled = [];
        }
      }
      // Generate each body once, then assemble in the order proved from the
      // actual compensated, emitted cells. No file is published before proof.
      for (const file of scheduled) assembleFile(file,file.layerIds);
      if (!hasErrors(result) && doc.version === '0.2') {
        try { checkHolding(doc, jobs, cutSweep); }
        catch (error) { report(result, generationErrorCode(error), error.message); }
        if (topology) {
          try {
            const regions = freedRegions(doc,jobs,cutSweep,retainingFixture,topology);
            if (newThroughAdmission) result.freedRegions = regions;
            for (const region of regions) if (!region.heldBy)
              report(result,'part-unretained','Through cut frees a region without surviving tabs to stock or a verified retaining fixture',region.layer,'error',region.at);
          } catch (error) { report(result,generationErrorCode(error),error.message); }
        }
        checkFillDepths(doc,profile,jobs,result,chainMembers);
        result.checks.push(...checkClearanceWebs(doc,profile,jobs));
        for (const { layer, other } of floorConflicts(doc, jobs)) {
          report(result, 'layer-conflict', 'Layer ' + other + ' removes material the floor label depends on', layer);
        }
      }
      if (!hasErrors(result)) toolClearance(doc, jobs, result);
    }
  }
  // Keep all ordinary diagnostics, including generated-program checks, before
  // refusing publication. Programs are held in memory until publish sees ok.
  for (const id of flatStartRefusals) report(result, 'floor-reference-invalid', 'Declared V start is below the emitted flat-pocket floor; use its writer-grid datum', id);
  // Keep the legacy missing-holding diagnostic on refused bare releases,
  // alongside the precise region or tool error. Do not reject a retained
  // region merely because one of its boundary profiles has no tabs itself.
  if (doc?.version === '0.2' && !doc.holding && hasErrors(result) &&
      doc.layers.some(l => l.operation === 'profile' && l.through && !l.tabs))
    report(result,'holding-required','Holding is required for unretained through work');
  if (fixtureUnverified) report(result,'holding-unverified','Declared fixture must have a verified profile record with retainsAfterRelease');
  let placement;
  if (footprint.minX !== undefined) {
    const placed = placeFootprint(footprint, profile);
    placement = placed.placement;
    for (const { axis, span, travel, overshoot, unstatable } of placed.tooWide) {
      report(result, 'outside-work-area', unstatable
        ? `The job fits in ${axis} only with its zero from ${unstatable[0]} to ${unstatable[1]} mm, closer than any position the engine can state`
        : `The job is ${overshoot} mm wider than the travel in ${axis} (footprint ${span} mm, travel ${travel} mm)`);
    }
  }
  if (unverified) report(result, 'profile-unverified', 'Machine profile is unverified; confirm it on the machine before publishing a program');
  result.ok = !hasErrors(result);
  let executionBytes;
  if (result.ok) {
    if (placement) result.placement = placement;
    result.estimateMin = result.files.reduce((sum, file) => sum + file.estimateMin, 0);
    if (doc.version === '0.2') {
      if (doc.fills?.some(fill => fill.kind !== 'none')) execution.fillPolicy = profile.fillPolicy;
      if (doc.layers.filter(l => !l.restOf).length > 1) execution.minWebMm = Math.max(doc.limits?.minWebMm ?? 3, profile.minWebMm);
      if (Object.keys(execution).length) {
        executionBytes = executionJson(execution);
        result.inputs.executionSha256 = sha256(executionBytes);
      }
    }
  } else {
    delete result.holding;
    result.files = [];
    result.toolpaths = [];
    for (const layer of result.layers) layer.uses = [];
  }
  // Without a usable UUID there is no job directory to name. The caller
  // still receives the refusal and exact input digests.
  return destination ? publish(outDir, destination, result, programs, executionBytes) : result;
}

module.exports = { runDesign };
