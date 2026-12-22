// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const Clipper = require('../../lib/clipperjs/clipper_unminified');
const { depthLevels } = require('./bowl');
const { blankContour } = require('./roundover');
const scale = 10000;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const grid = points => points.map(([x,y]) => ({ X: Math.round(x*scale), Y: Math.round(y*scale) }));
function offset(paths, mm, end = Clipper.EndType.etClosedPolygon) {
  const co = new Clipper.ClipperOffset(3, 1);
  co.AddPaths(paths, Clipper.JoinType.jtRound, end);
  const out = new Clipper.Paths(); co.Execute(out, mm*scale); return out;
}
function boolean(a, b, type) {
  const c = new Clipper.Clipper(), out = new Clipper.Paths();
  c.AddPaths(a, Clipper.PolyType.ptSubject, true); c.AddPaths(b, Clipper.PolyType.ptClip, true);
  c.Execute(type, out, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero); return out;
}
const difference = (a,b) => boolean(a,b,Clipper.ClipType.ctDifference);
const intersection = (a,b) => boolean(a,b,Clipper.ClipType.ctIntersection);
// Normalise binary subtraction before rounding toward retained stock.
const channelDepth = doc => Math.floor(Number((doc.blank.thicknessMm-doc.holding.skinMm).toPrecision(15))*scale)/scale;

function planChannel({ layer, tool, recipe, doc }) {
  const product = [grid(layer.geometry[0].points)], width = layer.widthMm, radius = tool.diameterMm/2;
  if (width < tool.diameterMm + 0.001) fail('edge-inaccessible', 'Channel must admit the flat cutter with a rounding reserve');
  const outer = offset(product, width);
  const blank = [grid(blankContour(doc.blank, doc.geometryToleranceMm))];
  if (difference(outer, blank).length) fail('geometry-outside-blank', 'The complete outward channel leaves the blank');
  const pitch = Math.floor(Math.min(tool.diameterMm*recipe.stepover, tool.diameterMm*0.9)*scale)/scale;
  if (!(pitch > 0)) fail('field-invalid', 'Channel stepover is below output precision');
  const first = radius + 0.0005, last = width - radius - 0.0005;
  const count = Math.max(1, Math.ceil((last-first)/pitch));
  if (count > 10000) fail('field-invalid', 'Too many channel tracks');
  const rings = [];
  for (let i=0; i<=count; i++) {
    const paths = offset(product, first + (last-first)*i/count);
    if (paths.length !== 1) fail('edge-inaccessible', 'Channel offset is not a single accessible contour');
    const points = paths[0].map(p => [p.X/scale, p.Y/scale]);
    rings.push([...points, points[0]]);
  }
  // Round toward retained stock: the written channel can never thin the skin.
  const depth = channelDepth(doc);
  if (!(depth > 0)) fail('holding-region-removed', 'Channel depth is below output precision');
  const step = Math.floor(recipe.stepdownMm*scale)/scale;
  if (!(step > 0)) fail('field-invalid', 'Channel stepdown is below output precision');
  return { rings, levels: depthLevels(depth, step), depth, product, outer, blank,
    annulus: difference(outer, product), toolDiameterMm: tool.diameterMm };
}

function planRelease({ layer, tool, recipe, depth }) {
  // The legacy profile offset allows 0.02 mm arc error. A reference may
  // already spend almost all the document tolerance; reserve compensation
  // on the fine grid so those two errors cannot compound into the product.
  const paths = offset([grid(layer.geometry[0].points)], tool.diameterMm/2+0.0005);
  if (paths.length !== 1) fail('edge-inaccessible', 'Release compensation is not a single outside contour');
  const points = paths[0].map(p => [p.X/scale,p.Y/scale]);
  return { rings: [[...points,points[0]]], levels: depthLevels(depth,recipe.stepdownMm),
    toolDiameterMm: tool.diameterMm, release: true };
}

function holdingBody(plan, recipe, clearance) {
  const f = n => n.toFixed(4), lines = [plan.release ? '; Final flat outside release; waste-side compensation' : '; Waste-side perimeter channel; skin retained'];
  for (const depth of plan.levels) for (const ring of plan.rings) {
    lines.push(`G0 Z${f(clearance)}`, `G0 X${f(ring[0][0])} Y${f(ring[0][1])}`,
      `G1 Z${f(-depth)} F${recipe.plunge}`);
    for (const [x,y] of ring.slice(1)) lines.push(`G1 X${f(x)} Y${f(y)} F${recipe.feed}`);
    lines.push(`G0 Z${f(clearance)}`);
  }
  return lines.join('\n')+'\n';
}

// Proofs use emitted segments, at the writer's precision. The lower sweep is
// inscribed in the physical removal; the upper sweep encloses it. Only the
// stated geometry tolerance may remain along the intended annulus boundary.
function checkHolding(doc, jobs, cutSweep) {
  if (doc.holding?.mode !== 'channel-skin') return;
  const channel = jobs.get(doc.holding.channelLayerId), edge = jobs.get(doc.holding.edgeLayerId), release = jobs.get(doc.holding.releaseLayerId);
  const plan = channel.channel, tolerance = doc.geometryToleranceMm;
  const product = [grid(edge.layer.geometry[0].points)];
  const removed = cutSweep(channel, channel.depth, { strict: false, inner: true });
  if (difference(offset(plan.annulus, -tolerance), removed).length)
    fail('edge-inaccessible', 'Emitted channel leaves an uncovered annulus');
  const channelSweep = cutSweep(channel, 0);
  if (intersection(channelSweep, product).length)
    fail('holding-region-removed', 'Channel cutting envelope enters retained product');
  if (difference(channelSweep, plan.blank).length)
    fail('geometry-outside-blank', 'Emitted channel cutting envelope leaves the blank');
  for (const job of jobs.values()) {
    if (job === release) continue;
    // Emitted Z already measures the physical tip, including the roundover's
    // extension below its radius datum. All installed sections are above it.
    const bottom = (job.cuts ?? []).reduce((depth, [a,b]) => Math.max(depth, -a[2], -b[2]), 0);
    if (bottom > channel.depth + 1e-9 || job === edge && bottom >= channel.depth)
      fail('holding-region-removed', 'A pre-release cutting envelope removes the skin');
  }
  // A full-radius cylinder conservatively encloses every reached cutting
  // section at every pass depth. The intentional edge engagement is excluded;
  // all other in-stock space must already have been cleared by the channel.
  const radius = edge.tool.radiusMm + edge.tool.tipDiameterMm/2;
  const runs = edge.cuts.map(([a,b]) => grid([a,b]));
  const sweep = offset(runs, radius+0.0002, Clipper.EndType.etOpenRound);
  const waste = difference(intersection(sweep, plan.blank), offset(product, tolerance));
  if (difference(waste, removed).length) fail('edge-inaccessible', 'Roundover entry or linking envelope leaves the cleared channel');
  // Entry plunges must be wholly clear, including the inner channel wall.
  const air = edge.roundover.rings[0][0];
  const entry = offset([grid([air,[air[0]+0.0001,air[1]]])], radius+0.0002, Clipper.EndType.etOpenRound);
  if (difference(entry, removed).length) fail('edge-inaccessible', 'Roundover plunge envelope does not fit the cleared channel');
  const releaseSweep = cutSweep(release, doc.blank.thicknessMm, { strict: false });
  // The release planner compensates the actual cutter to the waste.
  // Bound product loss by tolerance, then require a complete released band
  // just beyond the permitted contour mismatch. An inscribed sweep reserves
  // the writer/boolean grid; it cannot invent a severed connection.
  if (intersection(releaseSweep, offset(product, -tolerance)).length)
    fail('holding-region-removed', 'Release compensation enters retained product');
  const required = difference(offset(product, 2*tolerance), offset(product, 1.5*tolerance));
  const released = cutSweep(release, doc.blank.thicknessMm, { strict: false, inner: true });
  if (difference(required, released).length || release.depth < doc.blank.thicknessMm)
    fail('holding-region-removed', 'Release does not cut the full retained contour through the stock');
}
module.exports = { channelDepth, planChannel, planRelease, holdingBody, checkHolding };
