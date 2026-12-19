// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Only the cutting lines are traversed; the preview is stored in userData.pretty.
function inflatedLines(out) {
  const lines = [];
  const inflated = out.userData.inflated;
  inflated.updateMatrixWorld(true);
  inflated.traverse((object) => {
    if (object.type === 'Line') {
      lines.push(Array.from(object.geometry.vertices, vertex => object.localToWorld(vertex.clone())));
    }
  });
  return lines;
}

function inflatedVertices(out) {
  return inflatedLines(out).flat();
}

function bboxOfInflated(out) {
  const bbox = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { x, y } of inflatedVertices(out)) {
    bbox.minX = Math.min(bbox.minX, x);
    bbox.minY = Math.min(bbox.minY, y);
    bbox.maxX = Math.max(bbox.maxX, x);
    bbox.maxY = Math.max(bbox.maxY, y);
  }
  return bbox;
}

function zLevels(out) {
  return [...new Set(inflatedVertices(out).map(vertex => vertex.z))].sort((a, b) => b - a);
}

// Each pair contains consecutive world-space Vector3 endpoints of the same line.
function cutSegments(out) {
  const segments = [];
  for (const line of inflatedLines(out)) {
    for (let i = 1; i < line.length; i++) {
      segments.push([line[i - 1], line[i]]);
    }
  }
  return segments;
}

function finalPass(out) {
  const lines = inflatedLines(out);
  const deepestZ = lines.reduce((min, line) => Math.min(min, ...line.map(p => p.z)), Infinity);
  // Keep all vertices of the deepest lines, including raised tab vertices.
  return lines.filter(line => line.some(p => p.z === deepestZ)).flat();
}

const EPSILON = 1e-9;

function polygonEdges(pts) {
  const vertices = pts.map(([x, y]) => ({ x, y }));
  return vertices.map((point, i) => [point, vertices[(i + 1) % vertices.length]]);
}

function closestOnSegment(p, [a, b]) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return a;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function pointToSegmentDistance(p, segment) {
  const q = closestOnSegment(p, segment);
  return Math.hypot(p.x - q.x, p.y - q.y);
}

function cross(a, b, p) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function segmentDistance(first, second) {
  const [a, b] = first;
  const [c, d] = second;
  // Proper crossings have zero distance even when neither endpoint is near an edge.
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) {
    return 0;
  }
  // This also handles collinear overlap, endpoint contact and zero-length segments.
  return Math.min(
    pointToSegmentDistance(a, second), pointToSegmentDistance(b, second),
    pointToSegmentDistance(c, first), pointToSegmentDistance(d, first)
  );
}

function pointInPolygon(p, edges, includeBoundary = true) {
  let inside = false;
  for (const edge of edges) {
    const [a, b] = edge;
    if (pointToSegmentDistance(p, edge) <= EPSILON) {
      return includeBoundary;
    }
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)) {
      inside = !inside;
    }
  }
  return inside;
}

function minDistanceToPolygonEdge(segs, pts) {
  const edges = polygonEdges(pts);
  let min = Infinity;
  for (const segment of segs) {
    for (const edge of edges) {
      min = Math.min(min, segmentDistance(segment, edge));
    }
  }
  return min;
}

function minDistanceToPolygon(segs, pts) {
  const edges = polygonEdges(pts);
  if (segs.some(segment => segment.some(point => pointInPolygon(point, edges)))) {
    return 0;
  }
  return minDistanceToPolygonEdge(segs, pts);
}

// Feasible tool centres lie on the retained side of every boundary and at
// least one radius from every edge. Their boundary consists of translated
// segments and circular arcs around vertices, including point/line collapses.
function translatedEdge([a, b], radius) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const dx = -(b.y - a.y) * radius / length;
  const dy = (b.x - a.x) * radius / length;
  return [{ x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy }];
}

function segmentIntersection([a, b], [c, d]) {
  const ux = b.x - a.x, uy = b.y - a.y;
  const vx = d.x - c.x, vy = d.y - c.y;
  const denominator = ux * vy - uy * vx;
  if (denominator === 0) return [];
  const x = c.x - a.x, y = c.y - a.y;
  const t = (x * vy - y * vx) / denominator;
  const u = (x * uy - y * ux) / denominator;
  if (t < -EPSILON || t > 1 + EPSILON || u < -EPSILON || u > 1 + EPSILON) return [];
  return [{ x: a.x + t * ux, y: a.y + t * uy }];
}

function segmentCircleIntersections([a, b], center, radius) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  const ux = dx / length, uy = dy / length;
  const projection = (center.x - a.x) * ux + (center.y - a.y) * uy;
  const normal = (center.x - a.x) * uy - (center.y - a.y) * ux;
  const discriminant = radius * radius - normal * normal;
  if (discriminant < -EPSILON) return [];
  const offset = Math.sqrt(Math.max(0, discriminant));
  return [projection - offset, projection + offset]
    .filter(distance => distance >= -EPSILON && distance <= length + EPSILON)
    .map(distance => ({ x: a.x + distance * ux, y: a.y + distance * uy }));
}

function circleIntersections(a, b, radius) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const distance = Math.hypot(dx, dy);
  if (distance <= EPSILON || distance > 2 * radius + EPSILON) return [];
  const offset = Math.sqrt(Math.max(0, radius * radius - distance * distance / 4));
  const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
  return [-offset, offset].map(h => ({ x: x - h * dy / distance, y: y + h * dx / distance }));
}

function reachableFromGrid(outerEdges, holeEdges, radius) {
  const edges = [...outerEdges, ...holeEdges].filter(([a, b]) => a.x !== b.x || a.y !== b.y);
  const feasible = p => pointInPolygon(p, outerEdges) && !pointInPolygon(p, holeEdges, false) &&
    edges.every(edge => pointToSegmentDistance(p, edge) >= radius - EPSILON);
  // Outer paths are CCW and holes CW, so the centre region is on the left.
  const shifted = edges.map(edge => translatedEdge(edge, radius));
  const corners = edges.map(([a]) => a);
  // Arc/segment endpoints and intersections can be the closest feasible
  // point to a grid sample. Keep feasible points even if no polygon encloses them.
  const candidates = shifted.flat();
  for (let i = 0; i < shifted.length; i++) {
    for (let j = i + 1; j < shifted.length; j++) {
      candidates.push(...segmentIntersection(shifted[i], shifted[j]));
      candidates.push(...circleIntersections(corners[i], corners[j], radius));
    }
    for (const corner of corners) candidates.push(...segmentCircleIntersections(shifted[i], corner, radius));
  }
  const fixed = candidates.filter(feasible);
  return p => {
    const withinReach = q => Math.hypot(p.x - q.x, p.y - q.y) <= radius + EPSILON;
    if (feasible(p) || fixed.some(withinReach)) return true;
    // An interior closest point of a boundary primitive is its projection.
    for (const segment of shifted) {
      const q = closestOnSegment(p, segment);
      if (withinReach(q) && feasible(q)) return true;
    }
    for (const corner of corners) {
      const dx = p.x - corner.x, dy = p.y - corner.y;
      const distance = Math.hypot(dx, dy);
      const q = distance === 0 ? { x: corner.x + radius, y: corner.y } :
        { x: corner.x + radius * dx / distance, y: corner.y + radius * dy / distance };
      if (withinReach(q) && feasible(q)) return true;
    }
    return false;
  };
}

function uncoveredGridPoints(segs, outer, hole, radius, step) {
  const outerEdges = polygonEdges(outer.points);
  const holeEdges = polygonEdges(hole.points);
  const reachable = reachableFromGrid(outerEdges, holeEdges, radius);
  const xs = outer.points.map(([x]) => x);
  const ys = outer.points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  let uncovered = 0;
  // Test whether a disc at any feasible centre could sweep the sample.
  for (let i = 0; minX + i * step <= maxX + EPSILON; i++) {
    for (let j = 0; minY + j * step <= maxY + EPSILON; j++) {
      const p = { x: minX + i * step, y: minY + j * step };
      if (pointInPolygon(p, outerEdges) && !pointInPolygon(p, holeEdges, false) &&
          !segs.some(segment => pointToSegmentDistance(p, segment) <= radius + EPSILON) && reachable(p)) {
        uncovered++;
      }
    }
  }
  return uncovered;
}

module.exports = {
  bboxOfInflated, zLevels, cutSegments, finalPass,
  minDistanceToPolygon, minDistanceToPolygonEdge, uncoveredGridPoints
};
