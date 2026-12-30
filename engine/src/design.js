// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const { DEPTH_GRID_MM, MIN_V_DEPTH_MM, PHYSICAL_MIN_FLOOR_MM, effectiveMinFloorMm } = require('./depth-grid');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => Number.isFinite(value) && value > 0;
const nonempty = value => typeof value === 'string' && value.length > 0;
const versionedName = value => typeof value === 'string' && /^[^@]+@[^@]+$/.test(value);
const oneOf = (...values) => value => values.includes(value);
const uuid = value => typeof value === 'string' && /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i.test(value);

function utcDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/.test(value)) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  // Date.parse normalizes impossible dates and 24:00 to the next day.
  return new Date(timestamp).toISOString().slice(0, 16) === value.slice(0, 16);
}

// Convert finite decimal values to integers with a shared scale. This keeps
// equality at a depth limit or a convex blank's tolerance exact.
function commonUnits(values) {
  const parts = values.map(value => {
    const [mantissa, exponent = '0'] = value.toString().split('e');
    const decimals = mantissa.split('.')[1]?.length ?? 0;
    return { integer: BigInt(mantissa.replace('.', '')), exponent: Number(exponent) - decimals };
  });
  const scale = Math.min(...parts.map(part => part.exponent));
  return parts.map(part => part.integer * 10n ** BigInt(part.exponent - scale));
}

// Admission shares the shop's 0.0001 mm grid. Round stock down and
// reserved floor/start depths up, never increasing the available wood.
function depthUnits(value, up = false) {
  const [length, quantum] = commonUnits([value, DEPTH_GRID_MM]);
  const whole = length / quantum;
  return whole + (up && length % quantum > 0n ? 1n : 0n);
}
function stockAllowanceUnits(stock, floor, start = 0) {
  return depthUnits(stock) - depthUnits(effectiveMinFloorMm(floor), true) - depthUnits(start, true);
}
function depthFitsStock(depth, stock, floor) {
  return depthUnits(depth, true) <= stockAllowanceUnits(stock, floor);
}

function allNumbersFinite(value) {
  const pending = [value];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === 'number' && !Number.isFinite(next)) return false;
    if (next !== null && typeof next === 'object') {
      for (const child of Object.values(next)) pending.push(child);
    }
  }
  return true;
}

// Validate the named fields and reject fields outside the listed version.
function fields(value, label, required, optional, invalid) {
  if (!object(value)) {
    invalid(`${label} must be an object`);
    return false;
  }
  let valid = true;
  for (const [name, check] of Object.entries(required)) {
    if (!Object.hasOwn(value, name) || !check(value[name])) {
      invalid(`${label}.${name} is missing or invalid`);
      valid = false;
    }
  }
  for (const name of Object.keys(value)) {
    if (Object.hasOwn(required, name)) continue;
    if (!Object.hasOwn(optional, name) || !optional[name](value[name])) {
      invalid(`${label}.${name} is invalid for this format`);
      valid = false;
    }
  }
  return valid;
}

function checkSource(source, invalid) {
  const required = { kind: oneOf('template', 'designer', 'upload', 'agent'), inputs: object, producer: versionedName };
  if (source?.kind === 'template') required.template = versionedName;
  fields(source, 'source', required, {}, invalid);
}

function checkTool(tool, label, invalid, kind = oneOf('flat', 'v', 'ball', 'drill')) {
  const required = { kind };
  if (tool?.kind === 'v') required.angleDeg = angle => positive(angle) && angle < 180;
  fields(tool, label, required, { diameterMm: positive, minDiameterMm: positive, maxDiameterMm: positive }, invalid);
}

function checkRender(render, invalid) {
  if (!fields(render, 'render', {}, { blank: object, layers: object }, invalid)) return;
  if (render.blank) fields(render.blank, 'render.blank', { finish: nonempty }, {}, invalid);
  if (render.layers) {
    for (const [id, hints] of Object.entries(render.layers)) {
      fields(hints, `render.layers.${id}`, { paint: value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) }, {}, invalid);
    }
  }
}

// Geometry uses a four-decimal millimetre grid. Integer predicates on this grid
// distinguish true collinearity and contacts from floating-point noise.
function gridCoordinate(value) {
  if (Math.abs(value) >= 1e21) return BigInt(value) * 10000n;
  return BigInt(value.toFixed(4).replace('.', ''));
}

function readPoint(value, invalid) {
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isFinite)) {
    invalid('A point must be a pair of finite numbers');
    return null;
  }
  const xy = value.map(number => Number(number.toFixed(4)));
  if (xy.some((number, index) => number !== value[index])) invalid('Point coordinates must have at most four decimals');
  return { xy, grid: xy.map(gridCoordinate) };
}

function samePoint(a, b) {
  return a.grid[0] === b.grid[0] && a.grid[1] === b.grid[1];
}

function cross(a, b, c) {
  const [ax, ay] = a.grid;
  const [bx, by] = b.grid;
  const [cx, cy] = c.grid;
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function signedAreaTwice(segments) {
  return segments.reduce((sum, [a, b]) => sum + a.grid[0] * b.grid[1] - a.grid[1] * b.grid[0], 0n);
}

function between(value, a, b) {
  return value >= Math.min(a, b) && value <= Math.max(a, b);
}

function onSegment(a, b, point) {
  return cross(a, b, point) === 0n && point.xy.every((value, axis) => between(value, a.xy[axis], b.xy[axis]));
}

function segmentsIntersect([a, b], [c, d]) {
  // Reject disjoint bounding boxes before computing exact cross products.
  for (const axis of [0, 1]) {
    if (Math.max(a.xy[axis], b.xy[axis]) < Math.min(c.xy[axis], d.xy[axis]) ||
        Math.max(c.xy[axis], d.xy[axis]) < Math.min(a.xy[axis], b.xy[axis])) return false;
  }
  const abC = cross(a, b, c), abD = cross(a, b, d);
  const cdA = cross(c, d, a), cdB = cross(c, d, b);
  if (abC === 0n && onSegment(a, b, c) || abD === 0n && onSegment(a, b, d) ||
      cdA === 0n && onSegment(c, d, a) || cdB === 0n && onSegment(c, d, b)) return true;
  return abC * abD < 0n && cdA * cdB < 0n;
}

// Charge only inclusive 2-D box hits, both subtree bounds and records.
// Disjoint branches, index construction and sorting do not consume the density
// budget. Truly overlapping bounds can still be quadratic and need a ceiling.
const ADMISSION_WORK_LIMIT = 50000000;
const ADMISSION_TOO_DENSE = Symbol('admission-too-dense');
function admissionWork() {
  return {
    used: 0,
    pairs: 0,
    indexes: new WeakMap(),
    visit() {
      if (++this.used > ADMISSION_WORK_LIMIT) throw ADMISSION_TOO_DENSE;
    },
    pair() {
      this.visit();
      this.pairs++;
    }
  };
}

function withAdmissionWork(report, verify) {
  try {
    return verify(admissionWork());
  } catch (error) {
    if (error !== ADMISSION_TOO_DENSE) throw error;
    report('geometry-too-dense', 'Geometry is too dense to verify within the admission work limit');
    return null;
  }
}

function boxesOverlap(a, b) {
  return a.left <= b.right && b.left <= a.right && a.low <= b.high && b.low <= a.high;
}

// One range index serves edges, contours and nesting queries. Bounds are
// inclusive, including zero-width edges and points. Build lazily so a path
// used only for its whole-contour bounds needs no second-level tree.
function boxIndex(entries) {
  entries = entries.slice().sort((a, b) => a.left - b.left);
  let right = -Infinity, low = Infinity, high = -Infinity;
  for (const entry of entries) {
    right = Math.max(right, entry.right);
    low = Math.min(low, entry.low);
    high = Math.max(high, entry.high);
  }
  return { entries, left: entries[0]?.left ?? Infinity, right, low, high };
}

function edgeIndex(segments, work) {
  if (!work.indexes.has(segments)) {
    work.indexes.set(segments, boxIndex(segments.map((segment, i) => {
      const [a, b] = segment;
      return { segment, i, left: Math.min(a.xy[0], b.xy[0]), right: Math.max(a.xy[0], b.xy[0]),
        low: Math.min(a.xy[1], b.xy[1]), high: Math.max(a.xy[1], b.xy[1]) };
    })));
  }
  return work.indexes.get(segments);
}

function rangeTree(index) {
  if (index.tree) return index.tree;
  function build(start, end) {
    if (end - start > 8) {
      const mid = Math.floor((start + end) / 2), a = build(start, mid), b = build(mid, end);
      return { left: a.left, right: Math.max(a.right, b.right), low: Math.min(a.low, b.low), high: Math.max(a.high, b.high), a, b };
    }
    let right = -Infinity, low = Infinity, high = -Infinity;
    for (let i = start; i < end; i++) {
      const entry = index.entries[i];
      right = Math.max(right, entry.right);
      low = Math.min(low, entry.low);
      high = Math.max(high, entry.high);
    }
    return { left: index.entries[start].left, right, low, high, start, end };
  }
  index.tree = build(0, index.entries.length);
  return index.tree;
}

// Every charged candidate comes through this query. A hit on an aggregate
// node is traversal work; only hits on individual records reach the callback.
// A true callback stops the query, allowing contact tests to short-circuit.
function queryBoxes(index, box, work, visit) {
  if (!index.entries.length || !boxesOverlap(index, box)) return false;
  work.visit(); // The whole-index bounds passed the same 2-D query.
  function query(node) {
    if (!boxesOverlap(box, node)) return false;
    work.visit();
    if (node.a) return query(node.a) || query(node.b);
    for (let i = node.start; i < node.end; i++) {
      const entry = index.entries[i];
      if (!boxesOverlap(box, entry)) continue;
      work.pair();
      if (visit(entry)) return true;
    }
    return false;
  }
  return query(rangeTree(index));
}

function selfIntersects(segments, closed, work) {
  const index = edgeIndex(segments, work);
  for (const first of index.entries) {
    if (queryBoxes(index, first, work, second => {
      if (second.i <= first.i) return false;
      const delta = second.i - first.i;
      if (delta === 1 || closed && delta === segments.length - 1) {
        // Adjacency is topological, independent of the index's sorting.
        const adjacent = delta === 1 ? [first, second] : [second, first];
        const [[a, b], [, c]] = adjacent.map(edge => edge.segment);
        return onSegment(a, b, c) || onSegment(b, c, a);
      }
      return segmentsIntersect(first.segment, second.segment);
    })) return true;
  }
  return false;
}

function contoursIntersect(first, second, work) {
  // Contact is symmetric. Query the smaller path so a large outer contour is
  // not traversed again in full for each of its small holes.
  if (first.entries.length > second.entries.length) [first, second] = [second, first];
  for (const edge of first.entries) {
    if (queryBoxes(second, edge, work, other => segmentsIntersect(edge.segment, other.segment))) return true;
  }
  return false;
}

function readPath(value, area, report, work) {
  const invalid = message => report('field-invalid', message);
  if (!fields(value, 'path', { closed: value => typeof value === 'boolean', points: Array.isArray }, {}, invalid)) return null;
  if (area && !value.closed) report('geometry-open', 'Area paths must be closed');
  if (value.points.length < (value.closed ? 3 : 2)) {
    invalid('A closed path needs at least three points and an open path at least two');
    return null;
  }
  const points = value.points.map(point => readPoint(point, invalid));
  if (points.includes(null)) return null;
  const segments = [];
  for (let i = 0; i < points.length - (value.closed ? 0 : 1); i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (samePoint(a, b)) {
      invalid('A path repeats consecutive points after rounding (including the closing edge)');
      return null;
    }
    segments.push([a, b]);
  }
  if (selfIntersects(segments, value.closed, work)) {
    report('geometry-self-intersects', 'Path crosses, touches or retraces itself');
    return null;
  }
  return { points, segments, closed: value.closed };
}

// The ray crossing for vertices on the document grid is exact. With a work
// budget, query the same 2-D index with the inclusive horizontal ray. Edges
// wholly to its left or outside its Y cannot change the original crossing.
function insidePolygon(point, segments, work) {
  let inside = false;
  function crossing([a, b]) {
    if ((a.xy[1] > point.xy[1]) !== (b.xy[1] > point.xy[1]) &&
        (cross(a, b, point) > 0n) === (b.xy[1] > a.xy[1])) inside = !inside;
  }
  if (work) {
    const [x, y] = point.xy;
    queryBoxes(edgeIndex(segments, work), { left: x, right: Infinity, low: y, high: y }, work,
      edge => { crossing(edge.segment); return false; });
  } else {
    for (const segment of segments) crossing(segment);
  }
  return inside;
}

function checkContours(paths, area, report, work) {
  const bounds = paths.map(path => edgeIndex(path.segments, work));
  const entries = bounds.map((b, i) => ({ left: b.left, right: b.right, low: b.low, high: b.high, i }));
  const contours = boxIndex(entries);
  const closed = area ? boxIndex(entries.filter(entry => paths[entry.i].closed)) : null;
  for (let i = 0; i < paths.length; i++) {
    const contour = paths[i], candidates = [];
    queryBoxes(contours, bounds[i], work, other => {
      if (other.i > i) candidates.push(other.i);
      return false;
    });
    // Tree order is spatial; checks retain the original (i, j) order, with
    // each contour's orientation check following its overlap reports.
    for (const j of candidates.sort((a, b) => a - b)) {
      if (contoursIntersect(bounds[i], bounds[j], work)) {
        report('geometry-overlaps', 'Contours in the same layer intersect or touch');
      }
    }
    if (area && contour.closed) {
      const [x, y] = contour.points[0].xy;
      let depth = 0;
      queryBoxes(closed, { left: x, right: x, low: y, high: y }, work, other => {
        if (other.i !== i && insidePolygon(contour.points[0], paths[other.i].segments, work)) depth++;
        return false;
      });
      const signedArea = signedAreaTwice(contour.segments);
      if (signedArea === 0n || (signedArea > 0n) !== (depth % 2 === 0)) {
        report('geometry-orientation', 'Outer boundaries must be counter-clockwise and holes clockwise by nesting depth');
      }
    }
  }
}

// Clip a segment parameter interval to the range in which a linear coordinate
// is between lo and hi. The values are measured at t=0 and t=1.
function clipInterval(interval, start, end, lo, hi) {
  if (start === end) return between(start, lo, hi) ? interval : null;
  const a = (lo - start) / (end - start), b = (hi - start) / (end - start);
  const first = Math.max(interval[0], Math.min(a, b)), last = Math.min(interval[1], Math.max(a, b));
  return first <= last ? [first, last] : null;
}

function gridDelta(a, b) {
  return [Number(a.grid[0] - b.grid[0]), Number(a.grid[1] - b.grid[1])];
}

function localCoordinates(point, origin, ux, uy) {
  const [x, y] = gridDelta(point, origin);
  return [x * ux + y * uy, y * ux - x * uy];
}

function diskInterval(start, end, center, radius) {
  const [dx, dy] = gridDelta(end, start);
  const length = Math.hypot(dx, dy);
  const [along, across] = localCoordinates(center, start, dx / length, dy / length);
  if (Math.abs(across) > radius) return null;
  const ratio = Math.abs(across) / radius;
  const half = radius * Math.sqrt(Math.max(0, (1 - ratio) * (1 + ratio)));
  const first = Math.max(0, (along - half) / length), last = Math.min(1, (along + half) / length);
  return first <= last ? [first, last] : null;
}

// The tolerance neighborhood of an outline edge is a strip with two round
// caps. Compute exactly which portions of the candidate segment it covers.
function edgeIntervals(start, end, a, b, tolerance) {
  const [dx, dy] = gridDelta(b, a);
  const length = Math.hypot(dx, dy);
  const [sAlong, sAcross] = localCoordinates(start, a, dx / length, dy / length);
  const [eAlong, eAcross] = localCoordinates(end, a, dx / length, dy / length);
  const along = clipInterval([0, 1], sAlong, eAlong, 0, length);
  const strip = along && clipInterval(along, sAcross, eAcross, -tolerance, tolerance);
  return [strip, diskInterval(start, end, a, tolerance), diskInterval(start, end, b, tolerance)].filter(Boolean);
}

function pointNearEdge(point, a, b, tolerance) {
  const [px, py, ax, ay, bx, by, radius] = commonUnits([...point.xy, ...a.xy, ...b.xy, tolerance]);
  const dx = bx - ax, dy = by - ay, x = px - ax, y = py - ay;
  const lengthSquared = dx * dx + dy * dy;
  const dot = dx * x + dy * y;
  const radiusSquared = radius * radius;
  if (dot <= 0n) return x * x + y * y <= radiusSquared;
  if (dot >= lengthSquared) return (px - bx) ** 2n + (py - by) ** 2n <= radiusSquared;
  const perpendicular = dx * y - dy * x;
  return perpendicular * perpendicular <= radiusSquared * lengthSquared;
}

// A midpoint of an uncovered interval need not lie on the coordinate grid.
function insideOutlineAt(x, y, segments) {
  let inside = false;
  for (const [a, b] of segments) {
    const [ax, ay] = a.xy, [bx, by] = b.xy;
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * ((y - ay) / (by - ay))) inside = !inside;
  }
  return inside;
}

function segmentInsideOutline([a, b], outline, tolerance) {
  const start = a.xy, end = b.xy;
  if (outline.segments.some(([c, d]) => onSegment(c, d, a) && onSegment(c, d, b))) return true;
  const intervals = outline.segments.flatMap(([c, d]) => edgeIntervals(a, b, c, d, tolerance * 10000));
  intervals.sort((first, second) => first[0] - second[0]);
  // Every gap between the covered intervals lies wholly on one side of the
  // outline: crossing the boundary would enter an edge's tolerance region.
  // One midpoint per gap therefore suffices, even for a deeply concave blank.
  function gapInside(first, last) {
    if (last <= first) return true;
    const t = first + (last - first) / 2;
    return insideOutlineAt(start[0] * (1 - t) + end[0] * t, start[1] * (1 - t) + end[1] * t, outline.segments);
  }
  let covered = 0;
  for (const [first, last] of intervals) {
    if (!gapInside(covered, first)) return false;
    covered = Math.max(covered, last);
  }
  return gapInside(covered, 1);
}

const origins = oneOf('center', 'bottom-left', 'bottom-right', 'top-left', 'top-right');

function blankRegion(blank, report) {
  const invalid = message => report('field-invalid', message);
  const required = { shape: oneOf('rect', 'circle', 'outline'), thicknessMm: positive, material: nonempty, origin: origins };
  if (blank?.shape === 'rect') Object.assign(required, { widthMm: positive, heightMm: positive });
  if (blank?.shape === 'circle') required.diameterMm = positive;
  if (blank?.shape === 'outline') required.outline = object;
  if (!fields(blank, 'blank', required, {}, invalid)) return null;
  if (blank.shape === 'outline') {
    const outline = withAdmissionWork(report, work => readPath(blank.outline, true, report, work));
    if (!outline || !outline.closed) return null;
    if (signedAreaTwice(outline.segments) === 0n) {
      invalid('Blank outline must enclose a positive area');
      return null;
    }
    return {
      contains: (point, tolerance) => insidePolygon(point, outline.segments) ||
        outline.segments.some(([a, b]) => pointNearEdge(point, a, b, tolerance)),
      segmentInside: (segment, tolerance) => segmentInsideOutline(segment, outline, tolerance)
    };
  }
  const width = blank.shape === 'circle' ? blank.diameterMm : blank.widthMm;
  const height = blank.shape === 'circle' ? blank.diameterMm : blank.heightMm;
  // Use doubled coordinates so a centered origin never needs fractional
  // integer units. The distance to a rectangle's corners is Euclidean.
  const centerX = blank.origin === 'center' ? 0n : blank.origin.endsWith('left') ? 1n : -1n;
  const centerY = blank.origin === 'center' ? 0n : blank.origin.startsWith('bottom') ? 1n : -1n;
  let cachedTolerance, cachedUnits;
  function contains({ xy: [x, y], grid }, tolerance) {
    let px, py, w, h, radius;
    if (grid && Math.abs(x) <= 1e9 && Math.abs(y) <= 1e9) {
      // Points already have exact four-decimal grid integers. Scale the blank
      // and tolerance once, including that quantum, instead of reparsing every
      // point and every constant as decimal strings. Up to 1e9 mm a Number's
      // spacing is much smaller than the grid, so the rounded decimal is
      // unambiguous. Larger toFixed/grid and toString values can differ:
      // retain commonUnits there, even below Number.MAX_SAFE_INTEGER.
      if (!cachedUnits || cachedTolerance !== tolerance) {
        cachedUnits = commonUnits([DEPTH_GRID_MM, width, height, tolerance]);
        cachedTolerance = tolerance;
      }
      const [unit, cw, ch, cr] = cachedUnits;
      px = grid[0] * unit;
      py = grid[1] * unit;
      w = cw;
      h = ch;
      radius = cr;
    } else {
      [px, py, w, h, radius] = commonUnits([x, y, width, height, tolerance]);
    }
    const dx = 2n * px - centerX * w, dy = 2n * py - centerY * h;
    if (blank.shape === 'circle') return dx * dx + dy * dy <= (w + 2n * radius) ** 2n;
    const outsideX = dx > w ? dx - w : dx < -w ? -dx - w : 0n;
    const outsideY = dy > h ? dy - h : dy < -h ? -dy - h : 0n;
    return outsideX * outsideX + outsideY * outsideY <= (2n * radius) ** 2n;
  }
  // Rectangles and circles expanded by a fixed edge tolerance are convex.
  // If both endpoints are inside, so is the full segment.
  return { contains };
}

function checkGeometry(layer, region, tolerance, report) {
  function checkPoint(point) {
    if (region && !region.contains(point, tolerance)) {
      report('geometry-outside-blank', 'Point is beyond the blank edge tolerance', point.xy);
      return false;
    }
    return true;
  }
  if (layer.operation === 'drill') {
    for (const value of layer.geometry) {
      const point = readPoint(value, message => report('field-invalid', message));
      if (point) checkPoint(point);
    }
    return;
  }
  const area = ['bowl-pocket', 'edge-roundover', 'perimeter-channel'].includes(layer.operation) || layer.operation === 'pocket' || layer.operation === 'v-carve' || layer.operation === 'profile' && layer.side !== 'on';
  withAdmissionWork(report, work => {
    const paths = layer.geometry.map(path => readPath(path, area, report, work)).filter(Boolean);
    checkContours(paths, area, report, work);
    for (const path of paths) {
      const outside = path.points.filter(point => !checkPoint(point));
      if (region?.segmentInside && outside.length === 0) {
        for (const segment of path.segments) {
          if (!region.segmentInside(segment, tolerance)) report('geometry-outside-blank', 'Segment leaves the blank edge tolerance', segment[0].xy);
        }
      }
    }
  });
}

function checkLayer(layer, index, ids, withinStock, region, tolerance, addCheck, v02 = false) {
  const id = nonempty(layer?.id) ? layer.id : undefined;
  const report = (code, message, at) => addCheck(code, message, id, at);
  const invalid = message => report('field-invalid', message);
  const label = `layers[${index}]`;
  const required = { id: nonempty, operation: oneOf('pocket', 'engrave', 'profile', 'drill', 'v-carve', ...(v02 ? ['bowl-pocket', 'edge-roundover', 'perimeter-channel'] : [])), geometry: Array.isArray, tool: object };
  const optional = v02 ? { after: value => Array.isArray(value) && value.every(nonempty) } : {};
  if (v02 && layer?.operation === 'pocket') optional.restOf = nonempty;
  if (v02 && (['pocket', 'bowl-pocket', 'perimeter-channel', 'edge-roundover'].includes(layer?.operation) ||
      layer?.operation === 'profile' && ['inside', 'outside'].includes(layer.side)))
    optional.direction = oneOf('climb', 'conventional');
  if (layer?.operation === 'profile' || layer?.operation === 'drill') {
    if (object(layer) && Object.hasOwn(layer, 'through')) {
      required.through = value => value === true;
      if (Object.hasOwn(layer, 'depthMm')) invalid('depthMm and through are mutually exclusive');
    } else required.depthMm = positive;
  }
  if (layer?.operation === 'pocket' || layer?.operation === 'engrave' || v02 && layer?.operation === 'bowl-pocket') required.depthMm = positive;
  if (layer?.operation === 'profile') {
    required.side = oneOf('inside', 'outside', 'on');
    optional.tabs = object;
  }
  if (layer?.operation === 'v-carve') Object.assign(optional, { depthLimitMm: positive, floorTool: object, startDepthMm: value => v02 ? Number.isFinite(value) && value >= 0 : value === 0 });
  if (v02 && ['v-carve', 'pocket', 'engrave'].includes(layer?.operation)) {
    optional.floorLayerId = nonempty;
    optional.startDepthMm = value => Number.isFinite(value) && value >= 0;
  }
  if (v02 && layer?.operation === 'edge-roundover') required.retainedSide = oneOf('inside');
  if (v02 && layer?.operation === 'perimeter-channel') required.widthMm = positive;
  if (!fields(layer, label, required, optional, invalid)) return;
  if (ids.has(id)) invalid('Layer id must be unique');
  ids.add(id);
  if (v02 && layer.operation === 'bowl-pocket') {
    fields(layer.tool, `${label}.tool`, { kind: oneOf('bowl'), diameterMm: positive,
      cornerRadiusMm: n => positive(n) && n < layer.tool.diameterMm / 2 }, {}, invalid);
  } else if (v02 && layer.operation === 'edge-roundover') {
    fields(layer.tool, `${label}.tool`, { kind: oneOf('roundover'), radiusMm: positive,
      tipDiameterMm: n => Number.isFinite(n) && n >= 0, datum: object }, {}, invalid);
    fields(layer.tool.datum, 'datum', { kind: oneOf('radius-bottom'), tipBelowDatumMm: n => Number.isFinite(n) && n >= 0 }, {}, invalid);
  } else checkTool(layer.tool, `${label}.tool`, invalid, layer.operation === 'v-carve' ? oneOf('v') : layer.operation === 'perimeter-channel' ? oneOf('flat') : undefined);
  if (v02 && ['bowl-pocket', 'edge-roundover', 'perimeter-channel'].includes(layer.operation) &&
      (layer.geometry.length < 1 || layer.operation !== 'bowl-pocket' && layer.geometry.length !== 1)) invalid('Invalid number of area contours');
  if (layer.floorTool) checkTool(layer.floorTool, `${label}.floorTool`, invalid, oneOf('flat'));
  if (layer.tabs) {
    if (v02 && Object.hasOwn(layer.tabs, 'placement')) {
      // Q2 A: all placement sizing is required; the engine supplies no default.
      const requiredPlacementSizing = { widthMm: positive, heightMm: positive, minPartWidthMm: positive };
      fields(layer.tabs, `${label}.tabs`, { placement: oneOf('auto', 'fixed'), ...requiredPlacementSizing,
        ...(layer.tabs.placement === 'fixed' ? { at: value => Array.isArray(value) && value.every(p =>
          Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) } : {}) }, {}, invalid);
      if (!layer.through || layer.tool.kind !== 'flat') invalid('tabs.placement requires a flat through profile');
    } else fields(layer.tabs, `${label}.tabs`, { spacingMm: positive, widthMm: positive, heightMm: positive }, {}, invalid);
  }
  if (positive(layer.depthMm) && withinStock && !withinStock(layer.depthMm)) {
    report('depth-beyond-stock', 'Blind depth exceeds stock thickness minus minimum floor');
  }
  checkGeometry(layer, region, tolerance, report);
}

// Document-only 0.2 admission; cutter geometry remains the job runner's responsibility.
function checkV02(doc, report) {
  const invalid = message => report('field-invalid', message);
  const layers = new Map(doc.layers.map(l => [l.id, l]));
  const byOp = op => doc.layers.filter(l => l.operation === op);
  const edges = byOp('edge-roundover'), channels = byOp('perimeter-channel');
  const releases = doc.layers.filter(l => l.through);
  const h = doc.holding;
  const legacyHolding = h && h.mode !== 'fixture';
  for (const layer of releases) {
    if (legacyHolding ? layer.operation !== 'profile' || layer.side !== 'outside' || layer.tool.kind !== 'flat' ||
        layer.geometry.length !== 1 || layer.tabs : layer.operation !== 'profile' ||
        !['outside', 'inside'].includes(layer.side) || layer.tool.kind !== 'flat' || !layer.geometry.length)
      report('operation-not-supported', legacyHolding ? 'Only one flat outside release is supported; inside through cuts, slugs and tabs need a later holding contract' :
        'Through cuts require closed inside or outside flat profiles', layer.id);
  }
  if (legacyHolding && releases.length > 1) report('operation-not-supported', 'Multiple releases need a later holding contract');
  if ((edges.length || channels.length) && !h) report('holding-required', 'Holding is required for edge, channel or release work');
  if (h?.mode === 'fixture' && (edges.length || channels.length)) report('operation-not-supported', 'Edge and channel work require precut-jig or channel-skin holding');
  const releaseDeps = legacyHolding ? new Map() : require('./holding').releaseDependencies(doc.layers);
  const dependencies = new Map();
  for (const layer of doc.layers) {
    const fail = code => report(code, code + ': ' + layer.id, layer.id);
    if (layer.restOf !== undefined) {
      const parent = layers.get(layer.restOf);
      if (!parent || parent.operation !== 'pocket' || layer.operation !== 'pocket' ||
          parent.tool.kind !== 'flat' || layer.tool.kind !== 'flat' ||
          parent.depthMm !== layer.depthMm || (parent.startDepthMm ?? 0) !== (layer.startDepthMm ?? 0) ||
          parent.floorLayerId !== layer.floorLayerId || require('./schedule').stageV02(parent) !== require('./schedule').stageV02(layer) ||
          JSON.stringify(parent.geometry.map(p => [p.closed, p.points])) !== JSON.stringify(layer.geometry.map(p => [p.closed, p.points])) ||
          doc.layers.filter(l => l.restOf === layer.restOf).length > 1) fail('field-invalid');
      if (parent && doc.layers.indexOf(parent) >= doc.layers.indexOf(layer)) fail('sequence-invalid');
    }
    if (layer.operation === 'bowl-pocket' && layer.depthMm < layer.tool.cornerRadiusMm) fail('bowl-depth-below-radius');
    if (['v-carve', 'pocket', 'engrave'].includes(layer.operation)) {
      const start = layer.startDepthMm ?? 0, parent = layers.get(layer.floorLayerId);
      if (start > 0 ? !parent || !['pocket', 'bowl-pocket'].includes(parent.operation) || start !== parent.depthMm : layer.floorLayerId !== undefined) fail('floor-reference-invalid');
      if (start > 0 && layer.operation !== 'v-carve' && layer.depthMm <= start) fail('floor-reference-invalid');
      if (stockAllowanceUnits(doc.blank.thicknessMm, doc.limits?.minFloorMm ?? 3, start) < depthUnits(MIN_V_DEPTH_MM, true)) {
        report('depth-beyond-stock', `Start depth must leave at least ${MIN_V_DEPTH_MM} mm of writable depth above the minimum floor`, layer.id);
      }
    }
    if (layer.operation === 'edge-roundover' && depthUnits(layer.tool.radiusMm, true) > stockAllowanceUnits(doc.blank.thicknessMm, doc.limits?.minFloorMm ?? 3)) {
      report('depth-beyond-stock', 'Roundover radius exceeds stock thickness minus minimum floor', layer.id);
    }
    const deps = [...(layer.after ?? []), ...(layer.restOf ? [layer.restOf] : []), ...(layer.floorLayerId ? [layer.floorLayerId] : []), ...(releaseDeps.get(layer.id) ?? [])];
    dependencies.set(layer.id, deps);
    if (new Set(layer.after).size !== (layer.after?.length ?? 0)) fail('sequence-invalid');
    for (const id of deps) {
      const parent = layers.get(id);
      if (!parent || id === layer.id || require('./schedule').stageV02(parent) > require('./schedule').stageV02(layer)) fail('sequence-invalid');
    }
  }
  const active = new Set(), done = new Set();
  function visit(id) {
    if (active.has(id)) { report('sequence-invalid', 'Cyclic layer dependencies'); return; }
    if (done.has(id)) return;
    active.add(id);
    for (const dep of dependencies.get(id) ?? []) visit(dep);
    active.delete(id); done.add(id);
  }
  for (const id of layers.keys()) visit(id);
  const fillIds = new Set(), regions = new Set();
  for (const fill of doc.fills ?? []) {
    const required = { id: nonempty, layerId: nonempty, outerPathIndex: n => Number.isInteger(n) && n >= 0, kind: oneOf('none', 'paint', 'epoxy') };
    if (fill?.kind !== 'none') Object.assign(required, { colour: s => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s), minCarveDepthMm: positive });
    if (!fields(fill, 'fill', required, {}, invalid)) continue;
    if (fillIds.has(fill.id)) invalid('Duplicate fill id');
    fillIds.add(fill.id);
    const parent = layers.get(fill.layerId), path = parent?.geometry[fill.outerPathIndex];
    const area = path?.points?.reduce((a, p, i, ps) => a + p[0] * ps[(i + 1) % ps.length][1] - p[1] * ps[(i + 1) % ps.length][0], 0);
    if (!parent || !['pocket', 'bowl-pocket', 'v-carve'].includes(parent.operation) || !path?.closed || !(area > 0)) report('fill-region-invalid', 'Fill must name an outer carve contour');
    const key = JSON.stringify([fill.layerId, fill.outerPathIndex]);
    if (regions.has(key)) report('fill-region-conflict', 'Multiple fills name the same region');
    regions.add(key);
  }
  if (doc.finish) fields(doc.finish, 'finish', { id: versionedName }, {}, invalid);
  if (!h) return;
  if (h.mode === 'fixture') {
    fields(h, 'holding', { mode: oneOf('fixture'), fixtureId: nonempty }, {}, invalid);
    return;
  }
  const required = { mode: oneOf('precut-jig', 'channel-skin'), fixtureRequirement: nonempty };
  if (h.mode === 'channel-skin') Object.assign(required, { channelLayerId: nonempty, edgeLayerId: nonempty, releaseLayerId: nonempty, skinMm: positive });
  if (!fields(h, 'holding', required, h.mode === 'precut-jig' ? { edgeLayerId: nonempty } : {}, invalid)) return;
  if (edges.length > 1 || releases.length > 1) report('operation-not-supported', 'holding supports only one edge and release');
  if (h.mode === 'precut-jig') {
    if (channels.length || releases.length) report('operation-not-supported', 'precut-jig holding cannot include channel or release');
    if (edges.length ? edges[0].id !== h.edgeLayerId : h.edgeLayerId !== undefined) report('holding-reference-invalid', 'Invalid precut edge reference');
  } else {
    const c = layers.get(h.channelLayerId), e = layers.get(h.edgeLayerId), r = layers.get(h.releaseLayerId);
    if (h.skinMm >= doc.blank.thicknessMm) report('holding-region-removed', 'Skin must be thinner than stock');
    else if (c?.operation === 'perimeter-channel' &&
        Math.round((doc.blank.thicknessMm - h.skinMm) * 1e4) > Number(depthUnits(doc.blank.thicknessMm) - depthUnits(PHYSICAL_MIN_FLOOR_MM, true))) {
      report('depth-beyond-stock', 'Channel skin must leave at least the physical minimum floor', c.id);
    }
    if (c?.operation !== 'perimeter-channel' || e?.operation !== 'edge-roundover' || r?.operation !== 'profile' || r.side !== 'outside' || !r.through || r.tool.kind !== 'flat' || channels.length !== 1 || edges.length !== 1 || releases.length !== 1) report('holding-reference-invalid', 'Invalid channel, edge or release reference');
    if (r?.tabs) report('operation-not-supported', 'channel-skin holding cannot use release tabs');
    if (c?.operation === 'perimeter-channel' && e?.operation === 'edge-roundover' && r?.operation === 'profile') {
      const { contoursMatch } = require('./roundover');
      const edge = e.geometry[0].points;
      if (!contoursMatch(c.geometry[0].points, edge, doc.geometryToleranceMm) ||
          r.geometry.length !== 1 || !contoursMatch(r.geometry[0].points, edge, doc.geometryToleranceMm))
        report('edge-boundary-mismatch', 'Channel, edge and release must follow the same retained contour');
    }
  }
}

/**
 * Read a format 0.1 or 0.2 design and return its original parsed document on success.
 * Every refusal uses a design-document section 8 check code.
 * @param {string} json
 * @returns {{doc: object | null, checks: object[]}}
 */
function readDesign(json) {
  const checks = [];
  function report(code, message, layer, at) {
    const check = { code, severity: 'error', message };
    if (layer !== undefined) check.layer = layer;
    if (at !== undefined) check.at = at;
    checks.push(check);
  }
  const invalid = message => report('field-invalid', message);
  let doc;
  try {
    if (typeof json !== 'string') throw new TypeError('Expected JSON string');
    doc = JSON.parse(json);
  } catch {
    invalid('Design must be valid JSON');
    return { doc: null, checks };
  }
  if (!object(doc)) {
    invalid('Design must be an object');
    return { doc: null, checks };
  }
  if (!Object.hasOwn(doc, 'format')) invalid('design.format is missing');
  else if (doc.format !== 'carveburn.design') report('format-unknown', 'Expected carveburn.design');
  if (!Object.hasOwn(doc, 'version')) invalid('design.version is missing');
  else if (!['0.1', '0.2'].includes(doc.version)) report('version-unsupported', 'Only design document versions 0.1 and 0.2 are supported');
  if (checks.length) return { doc: null, checks };
  if (!allNumbersFinite(doc)) invalid('Every number in the document must be finite');
  if (doc.version === '0.2') {
    if (object(doc.holding) && Object.hasOwn(doc.holding, 'mode') && !['precut-jig', 'channel-skin', 'fixture'].includes(doc.holding.mode)) report('operation-not-supported', 'Unsupported holding mode');
    for (const l of Array.isArray(doc.layers) ? doc.layers : []) {
      const kind = l?.tool?.kind, op = l?.operation;
      if ((kind === 'bowl' && op !== 'bowl-pocket') || (kind === 'roundover' && op !== 'edge-roundover') ||
          (op === 'bowl-pocket' && kind && kind !== 'bowl') || (op === 'edge-roundover' && kind && kind !== 'roundover') ||
          (op === 'perimeter-channel' && kind && kind !== 'flat')) report('operation-not-supported', 'Unsupported form tool pairing', l.id);
    }
    if (checks.length) return { doc: null, checks };
  }
  const required = { format: oneOf('carveburn.design'), version: oneOf('0.1', '0.2'), id: uuid, createdAt: utcDate,
    source: object, blank: object, geometryToleranceMm: value => positive(value) && value <= 0.02, layers: Array.isArray };
  const v02 = doc.version === '0.2';
  if (!fields(doc, 'design', required, { limits: object, render: object, ...(v02 ? { holding: object, fills: Array.isArray, finish: object } : {}) }, invalid)) return { doc: null, checks };
  checkSource(doc.source, invalid);
  const region = blankRegion(doc.blank, report);
  if (doc.limits) fields(doc.limits, 'limits', {}, { minFloorMm: positive, ...(v02 ? { minWebMm: positive } : {}) }, invalid);
  const floor = doc.limits?.minFloorMm ?? 3;
  if (positive(doc.blank.thicknessMm) && positive(floor) && stockAllowanceUnits(doc.blank.thicknessMm, floor) <= 0n) {
    if (floor >= doc.blank.thicknessMm) invalid('Minimum floor must be less than stock thickness');
    report('depth-beyond-stock', 'Effective minimum floor leaves no writable depth in the stock');
  }
  function withinStock(depth) {
    return depthFitsStock(depth, doc.blank.thicknessMm, floor);
  }
  const stockCheck = positive(doc.blank.thicknessMm) && positive(floor) ? withinStock : null;
  const ids = new Set();
  doc.layers.forEach((layer, index) => checkLayer(layer, index, ids, stockCheck, region, doc.geometryToleranceMm, report, v02));
  if (doc.render) checkRender(doc.render, invalid);
  if (v02 && !checks.length) checkV02(doc, report);
  return { doc: checks.length ? null : doc, checks };
}

module.exports = { readDesign, stockAllowanceUnits, depthFitsStock, MIN_V_DEPTH_MM };
