// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// How far a cutter working on a bowl floor must stay from the bowl's
// specified surface. Heights are measured above the bowl's floor plane. At
// height z the bowl cavity is the bit-centre region grown by the bowl bit's
// own radius at that height (the fillet up to the corner radius, then the
// full radius). A cutter whose tip is at height `tip` has, at height z, the
// radius of its profile u = z - tip above the tip: the cone of a V (capped at
// its diameter), a flat bit's cylinder, then its shank and holder.
//
// The cutter disc of radius rc fits the cavity of radius rb around a centre
// when that centre lies at least rc - rb inside the bit-centre region. The
// required inset is the largest rc - rb over the heights the cutter occupies.
// Between the breakpoints below, rb is concave in z (the fillet arc, then a
// constant) and rc is linear or constant, so rc - rb is convex and its largest
// value is at a breakpoint: no height is sampled.

const { cutterGeometry } = require('./cutters');

// Closed-interval maximum, so a step between parts takes its wider side.
function cutterRadiusAtU(tool, u) {
  if (u < 0) return 0;
  const cutting = Math.min(u, tool.cutLengthMm);
  let radius;
  if (tool.kind === 'v') {
    radius = Math.min(tool.diameterMm / 2, (tool.tipDiameterMm ?? 0) / 2 + cutting * Math.tan(tool.angleDeg * Math.PI / 360));
  } else radius = tool.diameterMm / 2;
  for (const part of [tool.envelope?.shank, tool.envelope?.holder]) {
    if (part && u >= part.bottomMm && u <= part.topMm) radius = Math.max(radius, part.diameterMm / 2);
  }
  return radius;
}

function uBreakpoints(tool) {
  const points = [0, tool.cutLengthMm];
  if (tool.kind === 'v') {
    const slope = Math.tan(tool.angleDeg * Math.PI / 360);
    points.push((tool.diameterMm / 2 - (tool.tipDiameterMm ?? 0) / 2) / slope);
  }
  for (const part of [tool.envelope?.shank, tool.envelope?.holder]) if (part) points.push(part.bottomMm, part.topMm);
  return points.filter(Number.isFinite);
}

// Bowl cavity radius at height z above the floor plane. Above the fillet the
// wall is cut at the full bit radius by every pass up to the stock top.
function bowlRadiusAt(bowlTool) {
  const geometry = cutterGeometry(bowlTool);
  return z => geometry.cuttingRadiusAtHeight(Math.min(Math.max(z, 0), bowlTool.cornerRadiusMm));
}

// The inset from the bit-centre region a cutter with its tip at height `tip`
// (negative: below the floor plane) needs for every height up to topMm.
// marginMm is negative when the cutter is always narrower than the cavity;
// heightMm is where it comes closest to the surface.
function contactMargin(tool, bowlTool, tip, topMm) {
  const rb = bowlRadiusAt(bowlTool);
  const heights = new Set([0, topMm, bowlTool.cornerRadiusMm, ...uBreakpoints(tool).map(u => tip + u)]);
  let best = { marginMm: -Infinity, heightMm: 0 };
  for (const z of heights) {
    if (!(z >= 0 && z <= topMm)) continue;
    const margin = cutterRadiusAtU(tool, z - tip) - rb(z);
    if (margin > best.marginMm) best = { marginMm: margin, heightMm: z };
  }
  return best;
}

module.exports = { contactMargin, cutterRadiusAtU, bowlRadiusAt };
