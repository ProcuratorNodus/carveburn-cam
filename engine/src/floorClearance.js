// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

// Clearance above a bowl floor, using the finite cutting intervals at the
// emitted pass levels. Heights are relative to the emitted final floor.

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

// All passes use the same tracks. At a height, only the finite cutting
// interval of a pass contributes air; a shank never contributes removal.
// The final pass covers the centre region with flat discs. Every radius here
// is at least that flat radius, so those tracks also cover its dilation.
function bowlRadiusAt(bowlTool, topMm, levels = [topMm]) {
  const geometry = cutterGeometry(bowlTool);
  return z => Math.max(0, ...levels.map(depth => geometry.cuttingRadiusAtHeight(z - topMm + depth)));
}

// On each interval the deepest active pass has the largest radius. Its
// fillet is concave (then constant), so cutter radius minus cavity radius is
// convex. Evaluate both ends with that interval's active passes: this retains
// the narrower one-sided limit when a flute ends, without a sampling epsilon.
function contactMargin(tool, bowlTool, tip, topMm, levels = [topMm]) {
  const geometry = cutterGeometry(bowlTool);
  const heights = [...new Set([0, topMm, ...uBreakpoints(tool).map(u => tip + u),
    ...levels.flatMap(d => [topMm - d, topMm - d + bowlTool.cornerRadiusMm, topMm - d + bowlTool.cutLengthMm])])]
    .filter(z => z >= 0 && z <= topMm).sort((a, b) => a - b);
  let best = { marginMm: -Infinity, heightMm: 0 };
  for (let i = 1; i < heights.length; i++) {
    const mid = (heights[i - 1] + heights[i]) / 2;
    const active = levels.filter(d => mid - topMm + d >= 0 && mid - topMm + d <= bowlTool.cutLengthMm);
    for (const z of [heights[i - 1], heights[i]]) {
      const rb = Math.max(0, ...active.map(d => geometry.cuttingRadiusAtHeight(Math.max(0, Math.min(bowlTool.cutLengthMm, z - topMm + d)))));
      const margin = cutterRadiusAtU(tool, z - tip) - rb;
      if (margin >= best.marginMm) best = { marginMm: margin, heightMm: z };
    }
  }
  return best;
}

module.exports = { contactMargin, cutterRadiusAtU, bowlRadiusAt };
