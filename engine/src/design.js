// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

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
      invalid(`${label}.${name} is invalid for format 0.1`);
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

function selfIntersects(segments, closed) {
  for (let i = 0; i < segments.length; i++) {
    for (let j = i + 1; j < segments.length; j++) {
      const first = segments[i], second = segments[j];
      if (j === i + 1 || closed && i === 0 && j === segments.length - 1) {
        // A shared endpoint is expected, but a collinear retrace is not.
        const adjacent = j === i + 1 ? [first, second] : [second, first];
        const [[a, b], [, c]] = adjacent;
        if (onSegment(a, b, c) || onSegment(b, c, a)) return true;
      } else if (segmentsIntersect(first, second)) return true;
    }
  }
  return false;
}

function readPath(value, area, report) {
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
  if (selfIntersects(segments, value.closed)) {
    report('geometry-self-intersects', 'Path crosses, touches or retraces itself');
    return null;
  }
  return { points, segments, closed: value.closed };
}

// The ray crossing for vertices on the document grid is exact.
function insidePolygon(point, segments) {
  let inside = false;
  for (const [a, b] of segments) {
    if ((a.xy[1] > point.xy[1]) === (b.xy[1] > point.xy[1])) continue;
    if ((cross(a, b, point) > 0n) === (b.xy[1] > a.xy[1])) inside = !inside;
  }
  return inside;
}

function checkContours(paths, area, report) {
  for (let i = 0; i < paths.length; i++) {
    const contour = paths[i];
    for (let j = i + 1; j < paths.length; j++) {
      if (contour.segments.some(first => paths[j].segments.some(second => segmentsIntersect(first, second)))) {
        report('geometry-overlaps', 'Contours in the same layer intersect or touch');
      }
    }
    if (area && contour.closed) {
      const depth = paths.filter(other => other !== contour && other.closed && insidePolygon(contour.points[0], other.segments)).length;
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
    const outline = readPath(blank.outline, true, report);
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
  function contains({ xy: [x, y] }, tolerance) {
    const [px, py, w, h, radius] = commonUnits([x, y, width, height, tolerance]);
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
  const area = layer.operation === 'pocket' || layer.operation === 'v-carve' || layer.operation === 'profile' && layer.side !== 'on';
  const paths = layer.geometry.map(path => readPath(path, area, report)).filter(Boolean);
  checkContours(paths, area, report);
  for (const path of paths) {
    const outside = path.points.filter(point => !checkPoint(point));
    if (region?.segmentInside && outside.length === 0) {
      for (const segment of path.segments) {
        if (!region.segmentInside(segment, tolerance)) report('geometry-outside-blank', 'Segment leaves the blank edge tolerance', segment[0].xy);
      }
    }
  }
}

function checkLayer(layer, index, ids, withinStock, region, tolerance, addCheck) {
  const id = nonempty(layer?.id) ? layer.id : undefined;
  const report = (code, message, at) => addCheck(code, message, id, at);
  const invalid = message => report('field-invalid', message);
  const label = `layers[${index}]`;
  const required = { id: nonempty, operation: oneOf('pocket', 'engrave', 'profile', 'drill', 'v-carve'), geometry: Array.isArray, tool: object };
  const optional = {};
  if (layer?.operation === 'profile' || layer?.operation === 'drill') {
    if (object(layer) && Object.hasOwn(layer, 'through')) {
      required.through = value => value === true;
      if (Object.hasOwn(layer, 'depthMm')) invalid('depthMm and through are mutually exclusive');
    } else required.depthMm = positive;
  }
  if (layer?.operation === 'pocket' || layer?.operation === 'engrave') required.depthMm = positive;
  if (layer?.operation === 'profile') {
    required.side = oneOf('inside', 'outside', 'on');
    optional.tabs = object;
  }
  if (layer?.operation === 'v-carve') Object.assign(optional, { depthLimitMm: positive, floorTool: object, startDepthMm: value => Number.isFinite(value) && value >= 0 });
  if (!fields(layer, label, required, optional, invalid)) return;
  if (ids.has(id)) invalid('Layer id must be unique');
  ids.add(id);
  checkTool(layer.tool, `${label}.tool`, invalid, layer.operation === 'v-carve' ? oneOf('v') : undefined);
  if (layer.floorTool) checkTool(layer.floorTool, `${label}.floorTool`, invalid, oneOf('flat'));
  if (layer.tabs) fields(layer.tabs, `${label}.tabs`, { spacingMm: positive, widthMm: positive, heightMm: positive }, {}, invalid);
  if (positive(layer.depthMm) && withinStock && !withinStock(layer.depthMm)) {
    report('depth-beyond-stock', 'Blind depth exceeds stock thickness minus minimum floor');
  }
  checkGeometry(layer, region, tolerance, report);
}

/**
 * Read a format 0.1 design and return its original parsed document on success.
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
  else if (doc.version !== '0.1') report('version-unsupported', 'Only design document version 0.1 is supported');
  if (checks.length) return { doc: null, checks };
  if (!allNumbersFinite(doc)) invalid('Every number in the document must be finite');
  const required = { format: oneOf('carveburn.design'), version: oneOf('0.1'), id: uuid, createdAt: utcDate,
    source: object, blank: object, geometryToleranceMm: value => positive(value) && value <= 0.02, layers: Array.isArray };
  if (!fields(doc, 'design', required, { limits: object, render: object }, invalid)) return { doc: null, checks };
  checkSource(doc.source, invalid);
  const region = blankRegion(doc.blank, report);
  if (doc.limits) fields(doc.limits, 'limits', {}, { minFloorMm: positive }, invalid);
  const floor = doc.limits?.minFloorMm ?? 3;
  if (positive(doc.blank.thicknessMm) && floor >= doc.blank.thicknessMm) invalid('Minimum floor must be less than stock thickness');
  function withinStock(depth) {
    const [cut, stock, remaining] = commonUnits([depth, doc.blank.thicknessMm, floor]);
    return cut <= stock - remaining;
  }
  const stockCheck = positive(doc.blank.thicknessMm) && positive(floor) ? withinStock : null;
  const ids = new Set();
  doc.layers.forEach((layer, index) => checkLayer(layer, index, ids, stockCheck, region, doc.geometryToleranceMm, report));
  if (doc.render) checkRender(doc.render, invalid);
  return { doc: checks.length ? null : doc, checks };
}

module.exports = { readDesign };
