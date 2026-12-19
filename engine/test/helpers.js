// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const ClipperLib = require('../../lib/clipperjs/clipper_unminified.js');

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

function pointToSegmentDistance(p, [a, b]) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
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

function reachableCenterEdges(outer, hole, radius) {
  // Erode the region by the radius. Its remaining area is where a tool centre
  // can fit. Use much finer offset precision than the worker under test.
  const scale = 1000000;
  const paths = [outer, hole].filter(path => path.points.length).map(path =>
    path.points.map(([X, Y]) => ({ X, Y })));
  ClipperLib.JS.ScaleUpPaths(paths, scale);
  const offset = new ClipperLib.ClipperOffset(3, 100); // 0.0001 mm arc tolerance
  offset.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const centers = new ClipperLib.Paths();
  offset.Execute(centers, -radius * scale);
  ClipperLib.JS.ScaleDownPaths(centers, scale);
  return centers.flatMap(path => polygonEdges(path.map(({ X, Y }) => [X, Y])));
}

function uncoveredGridPoints(segs, outer, hole, radius, step) {
  const outerEdges = polygonEdges(outer.points);
  const holeEdges = polygonEdges(hole.points);
  const centerEdges = reachableCenterEdges(outer, hole, radius);
  const xs = outer.points.map(([x]) => x);
  const ys = outer.points.map(([, y]) => y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  let uncovered = 0;
  // Dilate the feasible centre region by testing distance to it. Together with
  // the erosion this samples the morphological opening, with round disc edges.
  for (let i = 0; minX + i * step <= maxX + EPSILON; i++) {
    for (let j = 0; minY + j * step <= maxY + EPSILON; j++) {
      const p = { x: minX + i * step, y: minY + j * step };
      if (pointInPolygon(p, outerEdges) && !pointInPolygon(p, holeEdges, false) &&
          (pointInPolygon(p, centerEdges) || centerEdges.some(edge => pointToSegmentDistance(p, edge) <= radius + EPSILON)) &&
          !segs.some(segment => pointToSegmentDistance(p, segment) <= radius + EPSILON)) {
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
