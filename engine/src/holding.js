// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const { traverseClosed } = require('./direction');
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
    rings.push(traverseClosed([...points, points[0]], layer, true));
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
  return { rings: [traverseClosed([...points,points[0]], layer, true)], levels: depthLevels(depth,recipe.stepdownMm),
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
// Treat every through contour as a boundary, including clockwise counters.
// Winding still determines cutter compensation, but cannot hide a freed slug.
function releaseDependencies(layers) {
  const deps = new Map();
  for (const layer of layers.filter(l => l.operation === 'profile' && l.through && l.geometry?.length)) {
    const interiors = layer.geometry.map(p => {
      const path = grid(p.points);
      return Clipper.Clipper.Area(path) < 0 ? path.reverse() : path;
    });
    const needs = [];
    for (const other of layers) {
      if (other.id === layer.id || !other.geometry?.length) continue;
      let inside;
      if (other.operation === 'drill') {
        inside = grid(other.geometry).some(p => interiors.some(c => Clipper.Clipper.PointInPolygon(p,c) !== 0));
      } else {
        const paths = other.geometry.map(p => grid(p.closed ? [...p.points,p.points[0]] : p.points));
        const c = new Clipper.Clipper(), tree = new Clipper.PolyTree();
        c.AddPaths(paths, Clipper.PolyType.ptSubject, false);
        c.AddPaths(interiors, Clipper.PolyType.ptClip, true);
        c.Execute(Clipper.ClipType.ctIntersection, tree, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
        inside = Clipper.Clipper.OpenPathsFromPolyTree(tree).length > 0;
        // Nested releases run inside first. Crossing releases do not contain
        // each other; keep their stable order and prove every resulting cell
        // against all emitted cuts, rather than inventing a dependency cycle.
        if (inside && other.through) {
          // Containment is per contour: one layer can cut counters in several
          // separate products, and must precede each enclosing release.
          inside = paths.some(path => {
            const local = new Clipper.Clipper(), hit = new Clipper.PolyTree(), outside = new Clipper.PolyTree();
            local.AddPath(path,Clipper.PolyType.ptSubject,false);
            local.AddPaths(interiors,Clipper.PolyType.ptClip,true);
            local.Execute(Clipper.ClipType.ctIntersection,hit,Clipper.PolyFillType.pftNonZero,Clipper.PolyFillType.pftNonZero);
            local.Execute(Clipper.ClipType.ctDifference,outside,Clipper.PolyFillType.pftNonZero,Clipper.PolyFillType.pftNonZero);
            return Clipper.Clipper.OpenPathsFromPolyTree(hit).length > 0 && Clipper.Clipper.OpenPathsFromPolyTree(outside).length === 0;
          });
        }
        // A clearing operation can surround the released region without any
        // of its boundary segments lying inside it.
        if (!inside && ['pocket','bowl-pocket','v-carve'].includes(other.operation))
          inside = intersection(other.geometry.map(p => grid(p.points)), interiors).length > 0;
      }
      if (inside) needs.push(other.id);
    }
    deps.set(layer.id, needs);
  }
  return deps;
}

function components(subject, removal) {
  const c = new Clipper.Clipper(), tree = new Clipper.PolyTree();
  c.AddPaths(subject, Clipper.PolyType.ptSubject, true);
  c.AddPaths(removal, Clipper.PolyType.ptClip, true);
  c.Execute(Clipper.ClipType.ctDifference, tree, Clipper.PolyFillType.pftNonZero, Clipper.PolyFillType.pftNonZero);
  const out = [];
  for (let n = tree.GetFirst(); n; n = n.GetNext())
    if (!n.IsHole()) out.push([n.Contour(), ...n.Childs().map(h => h.Contour())]);
  return out;
}

// Shared cell opening for placement: both offsets use the holding proof's
// round joins and integer grid. An empty erosion cannot support a width disc.
function cellOpening(paths, diameterMm) {
  const eroded = offset(paths, -diameterMm/2);
  return eroded.length ? intersection(paths, offset(eroded, diameterMm/2)) : [];
}

// An area centroid may be outside a concave part or in its counter. A scan
// between adjacent vertex heights yields a strictly interior witness instead.
function regionPoint(paths) {
  const ys = [...new Set(paths.flatMap(p => p.map(q => q.Y)))].sort((a,b) => a-b);
  let best;
  for (let i=1; i<ys.length; i++) {
    const y = (ys[i-1]+ys[i])/2, xs = [];
    for (const path of paths) for (let j=0; j<path.length; j++) {
      const a=path[j], b=path[(j+1)%path.length];
      if ((a.Y>y)!==(b.Y>y)) xs.push(a.X+(b.X-a.X)*(y-a.Y)/(b.Y-a.Y));
    }
    xs.sort((a,b) => a-b);
    for (let j=1; j<xs.length; j+=2) {
      const width = xs[j]-xs[j-1];
      if (!best || width > best.width) best = { width, x:(xs[j]+xs[j-1])/2, y };
    }
  }
  return [best.x/scale,best.y/scale];
}

// Close tab gaps only for identifying the cells. Retention always uses the
// actual emitted depth and the individual profile's declared tab dimensions.
function releaseCells(doc, jobs, cutSweep) {
  const through = [...jobs.values()].filter(j => j.layer.operation === 'profile' && j.layer.through);
  const thickness = doc.blank.thicknessMm;
  const complete = new Map(through.map(job => {
    const cuts = (job.cuts ?? []).filter(([a,b]) => a[2] <= 0 && b[2] <= 0 && (a[0] !== b[0] || a[1] !== b[1]))
      .map(([a,b]) => [[a[0],a[1],-thickness-1],[b[0],b[1],-thickness-1]]);
    return [job.layer.id, cutSweep({ ...job, cuts, sweeps:new Map() }, thickness)];
  }));
  const removal = boolean([...complete.values()].flat(), [], Clipper.ClipType.ctUnion);
  const blank = [grid(blankContour(doc.blank,doc.geometryToleranceMm))];
  const area = paths => paths.reduce((sum,p) => sum+Clipper.Clipper.Area(p),0)/(scale*scale);
  const cells = components(blank,removal).map(paths => {
    const boundary = difference(offset(paths,0.001),offset(paths,-0.001));
    const outerBoundary = difference(offset([paths[0]],0.001),offset([paths[0]],-0.001));
    return { paths, at:regionPoint(paths), areaMm2:area(paths),
      boundaryJobs:through.filter(j => intersection(boundary,complete.get(j.layer.id)).length),
      outerJobs:through.filter(j => intersection(outerBoundary,complete.get(j.layer.id)).length) };
  });
  // Measure contact on the original blank perimeter, not on a cell's own
  // outline (which includes cut edges and counters). More than half belongs
  // to at most one cell; small corner scraps can never become stock anchors.
  const perimeter = [...blank[0],blank[0][0]];
  const length = paths => paths.reduce((sum,path) => sum+path.slice(1).reduce((n,p,i) =>
    n+Math.hypot(p.X-path[i].X,p.Y-path[i].Y),0),0);
  const halfEdge = length([perimeter])/2;
  const contact = cell => perimeter.slice(1).reduce((sum,b,i) => {
    const a = perimeter[i], dx = b.X-a.X, dy = b.Y-a.Y;
    const size = Math.hypot(dx,dy);
    if (!size) return sum;
    const spans = [];
    for (const path of cell.paths) for (let j=0; j<path.length; j++) {
      const p = path[j], q = path[(j+1)%path.length];
      // Clipped intersections round to the integer grid. Allow one grid unit
      // perpendicular to the blank segment; never extend contact along it.
      const distance = v => Math.abs(dx*(v.Y-a.Y)-dy*(v.X-a.X))/size;
      if (distance(p) > 1 || distance(q) > 1) continue;
      const along = v => ((v.X-a.X)*dx+(v.Y-a.Y)*dy)/size;
      const lo = Math.max(0,Math.min(along(p),along(q)));
      const hi = Math.min(size,Math.max(along(p),along(q)));
      if (hi > lo) spans.push([lo,hi]);
    }
    spans.sort((a,b) => a[0]-b[0]);
    let end = 0;
    for (const [lo,hi] of spans) { sum += Math.max(0,hi-Math.max(end,lo)); end = Math.max(end,hi); }
    return sum;
  },0);
  const bounds = Clipper.Clipper.GetBounds([...blank,...removal]), pad = 10*scale;
  const box = [{X:bounds.left-pad,Y:bounds.top-pad},{X:bounds.right+pad,Y:bounds.top-pad},
    {X:bounds.right+pad,Y:bounds.bottom+pad},{X:bounds.left-pad,Y:bounds.bottom+pad}];
  const exterior = components([box],removal).find(c => c[0].some(p => p.X === box[0].X));
  const stock = cells.find(cell => contact(cell) > halfEdge &&
    intersection(cell.paths,exterior ?? []).length) ?? null;
  return { through, complete, blank, cells, stock };
}

// Add prerequisites from the outer boundary of each freed cell. Holes in that
// cell are contents, not freeing boundaries. This distinguishes a counter from
// an enclosing release and also handles cells framed by several crossing cuts.
function cellDependencies(layers, topology, jobs, cutSweep) {
  const deps = releaseDependencies(layers);
  for (const cell of topology.cells) {
    if (cell === topology.stock) continue;
    const boundary = new Set(cell.outerJobs.map(j => j.layer.id));
    const interior = [cell.paths[0]];
    for (const job of jobs.values()) {
      if (boundary.has(job.layer.id)) continue;
      const removal = cutSweep(job,0);
      if (!intersection(removal,interior).length) continue;
      for (const id of boundary) deps.set(id,[...new Set([...(deps.get(id) ?? []),job.layer.id])]);
    }
  }
  return deps;
}

function freedRegions(doc, jobs, cutSweep, fixture, topology = releaseCells(doc,jobs,cutSweep)) {
  const { through, complete, blank, cells, stock } = topology;
  if (!through.length) return [];
  const thickness = doc.blank.thicknessMm;
  const links = new Map(cells.map(c => [c,[]]));
  if (!fixture) for (const job of through.filter(j => j.layer.tabs)) {
    const margin = job.layer.tabs.widthMm/2-Math.min(doc.geometryToleranceMm,job.layer.tabs.widthMm/4);
    const plane = thickness-job.layer.tabs.heightMm+0.0001;
    // Close every OTHER profile's tab gaps. Connectivity through this job must
    // be earned by its own tabs, rather than borrowed from another profile at
    // the wrong width/height. Other operations can still shave these bridges.
    const actual = boolean([...jobs.values()].flatMap(j => cutSweep(j,plane,{strict:false}))
      .concat(through.filter(j => j !== job).flatMap(j => complete.get(j.layer.id))),[],Clipper.ClipType.ctUnion);
    const retained = components(offset(blank,-margin),offset(actual,margin));
    const adjacent = cells.filter(c => c.boundaryJobs.includes(job));
    for (const component of retained) {
      const connected = adjacent.filter(c => intersection(component,c.paths).length);
      for (let i=0;i<connected.length;i++) for (let k=i+1;k<connected.length;k++) {
        links.get(connected[i]).push({cell:connected[k],id:job.layer.id});
        links.get(connected[k]).push({cell:connected[i],id:job.layer.id});
      }
    }
  }
  const held = new Set(stock ? [stock] : []), pending = [...held];
  while (pending.length) for (const link of links.get(pending.pop())) {
    if (!held.has(link.cell)) { held.add(link.cell); pending.push(link.cell); }
  }
  const result = [];
  for (const cell of cells) {
    if (cell === stock) continue;
    const point = {X:cell.at[0]*scale,Y:cell.at[1]*scale};
    const enclosing = cell.boundaryJobs.flatMap(j => j.layer.geometry.filter(p =>
      Clipper.Clipper.PointInPolygon(point,grid(p.points)) !== 0).map(p => ({job:j,area:Math.abs(Clipper.Clipper.Area(grid(p.points)))})))
      .sort((a,b) => a.area-b.area);
    const layer = (enclosing[0]?.job ?? cell.boundaryJobs[0] ?? through[0]).layer.id;
    const tabbed = held.has(cell) ? [...new Set(links.get(cell).filter(l => held.has(l.cell)).map(l => l.id))] : [];
    result.push({ layer, boundaryLayerIds:cell.boundaryJobs.map(j => j.layer.id), at:cell.at, areaMm2:cell.areaMm2,
      heldBy:fixture ? {mode:'fixture',fixtureRecordId:fixture.id} :
        tabbed.length ? {mode:'tabs',layerIds:tabbed} : null });
  }
  const order = new Map(doc.layers.map((l,i) => [l.id,i]));
  return result.sort((a,b) => order.get(a.layer)-order.get(b.layer) || a.at[0]-b.at[0] || a.at[1]-b.at[1]);
}
module.exports = { channelDepth, planChannel, planRelease, holdingBody, checkHolding, releaseDependencies,
  releaseCells, cellDependencies, freedRegions, cellOpening };
