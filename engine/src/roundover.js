// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const { traverseClosed } = require('./direction');
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { depthLevels, bowlGroup } = require('./bowl');
const { cutterGeometry } = require('./cutters');
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
function segmentDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
const distance = (p, ring) => Math.min(...ring.map((a, i) => segmentDistance(p, a, ring[(i + 1) % ring.length])));
// Certify each whole segment using the distance function's Lipschitz bound.
// The tiny terminal uncertainty is refused, rather than accepted by sampling.
function follows(a, b, tolerance) {
  function near(p, q, level = 0) {
    if (b.some((v, i) => segmentDistance(p, v, b[(i+1)%b.length]) <= tolerance && segmentDistance(q, v, b[(i+1)%b.length]) <= tolerance)) return true;
    const mid = p.map((v, i) => (v + q[i]) / 2), d = distance(mid, b);
    if (d > tolerance) return false;
    const half = Math.hypot(q[0] - p[0], q[1] - p[1]) / 2;
    if (d + half <= tolerance) return true;
    if (level === 24) return false;
    return near(p, mid, level + 1) && near(mid, q, level + 1);
  }
  return a.every((p, i) => near(p, a[(i + 1) % a.length]));
}
function blankContour(blank, tolerance) {
  if (blank.shape === 'outline') return blank.outline.points;
  const w = blank.shape === 'circle' ? blank.diameterMm : blank.widthMm;
  const h = blank.shape === 'circle' ? w : blank.heightMm;
  const cx = blank.origin === 'center' ? 0 : blank.origin.endsWith('left') ? w / 2 : -w / 2;
  const cy = blank.origin === 'center' ? 0 : blank.origin.startsWith('bottom') ? h / 2 : -h / 2;
  if (blank.shape === 'rect') return [[cx-w/2, cy-h/2], [cx+w/2, cy-h/2], [cx+w/2, cy+h/2], [cx-w/2, cy+h/2]];
  const n = Math.max(32, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tolerance / 8 / (w / 2)))));
  return Array.from({ length: Math.max(32, n) }, (_, i) => [cx + w/2 * Math.cos(2*Math.PI*i/n), cy + w/2 * Math.sin(2*Math.PI*i/n)]);
}
function boundaryMatches(points, blank, tolerance) {
  const boundary = blankContour(blank, tolerance);
  return contoursMatch(points, boundary, tolerance);
}
function contoursMatch(a, b, tolerance) {
  return follows(a, b, tolerance) && follows(b, a, tolerance);
}
function planRoundover({ layer, tool, recipe, toleranceMm, blank, channelDepthMm }) {
  const points = layer.geometry[0].points;
  if (channelDepthMm === undefined && !boundaryMatches(points, blank, toleranceMm)) fail('edge-boundary-mismatch', 'Edge must match the pre-cut blank perimeter');
  // First release admits convex external contours. Concave access needs the
  // complete remote-stock clearance proof; a tip-only offset cannot prove it.
  for (let i = 0; i < points.length; i++) {
    const a = points[(i + points.length - 1) % points.length], b = points[i], c = points[(i + 1) % points.length];
    if ((b[0]-a[0])*(c[1]-b[1]) - (b[1]-a[1])*(c[0]-b[0]) < -1e-8)
      fail('edge-inaccessible', 'Inside corner is not accessible to the roundover cutter envelope');
  }
  const R = tool.radiusMm, a = tool.tipDiameterMm / 2;
  const step = Math.floor(recipe.stepdownMm * 1e4 + 1e-8) / 1e4;
  if (step <= 0) fail('tool-recipe-incomplete', 'Roundover stepdown is below output precision');
  if (Math.abs(R * 1e4 - Math.round(R * 1e4)) > 1e-7)
    fail('tool-geometry-incomplete', 'Roundover datum depth must be representable at four decimal places');
  if (Math.round((R + tool.datum.tipBelowDatumMm) * 1e4) > Math.round(tool.usableReachMm * 1e4) || R + tool.datum.tipBelowDatumMm > blank.thicknessMm) fail('tool-reach-insufficient', 'Roundover tip exceeds usable stock or tool reach');
  if (channelDepthMm !== undefined && R + tool.datum.tipBelowDatumMm >= channelDepthMm)
    fail('holding-region-removed', 'Roundover physical tip must stay above the skin');
  if (recipe.finishAllowanceMm !== 0) fail('operation-not-supported', 'Roundover finish allowance is not implemented');
  const g = cutterGeometry(tool);
  for (const part of g.envelope.filter(p => p.kind !== 'cutting')) {
    if (part.bottomMm < R) fail('tool-envelope-collision', 'Roundover noncutting envelope reaches stock');
  }
  const scale = 1e5;
  let ring = points;
  if (a > 0) {
    const offset = new Clipper.ClipperOffset(2, 1);
    offset.AddPath(points.map(([x,y]) => ({ X: Math.round(x*scale), Y: Math.round(y*scale) })), Clipper.JoinType.jtMiter, Clipper.EndType.etClosedPolygon);
    const paths = new Clipper.Paths(); offset.Execute(paths, a*scale);
    if (paths.length !== 1) fail('edge-inaccessible', 'Roundover centre offset collapsed');
    ring = paths[0].map(p => [p.X/scale, p.Y/scale]);
  }
  const start = ring.reduce((best, p, i) => p[0] > ring[best][0] ? i : best, 0);
  ring = [...ring.slice(start), ...ring.slice(0, start)];
  // The convex supporting plane proves pre-cut entry is in air. Channel
  // entry is more compact and must pass the emitted cleared-space proof.
  const air = [channelDepthMm === undefined ? ring[0][0] + g.maxRadiusMm + recipe.clearanceMm :
    Math.max(...points.map(p => p[0])) + g.maxRadiusMm + Math.max(toleranceMm, 0.001), ring[0][1]];
  // All plan depths, generated vertices and emitted Z words use the tip.
  return { rings: [[air, ...traverseClosed([...ring, ring[0]], layer, true), air]],
    levels: depthLevels(R, step).map(level => level + tool.datum.tipBelowDatumMm),
    toolDiameterMm: 2*g.maxRadiusMm };
}
function roundoverBody(plan, recipe, clearance) {
  const f = n => n.toFixed(4);
  const lines = ['; CNC point roundover; Z references physical tip'];
  for (const depth of plan.levels) {
    const [air, ...track] = plan.rings[0];
    lines.push(`G0 Z${f(clearance)}`, `G0 X${f(air[0])} Y${f(air[1])}`, `G1 Z${f(-depth)} F${recipe.plunge}`);
    for (const [x,y] of track) lines.push(`G1 X${f(x)} Y${f(y)} F${recipe.feed}`);
    lines.push(`G0 Z${f(clearance)}`);
  }
  return lines.join('\n') + '\n';
}
module.exports = { boundaryMatches, contoursMatch, blankContour, segmentDistance, planRoundover, roundoverGroup: bowlGroup, roundoverBody };
