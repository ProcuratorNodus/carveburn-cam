// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const base = require('./support/vcarve-base.cjs');
const { stockFloor } = require('./support/vcarve-floor-base.cjs');
const { covered, uncovered } = require('./support/ava-retry');
const file = path.resolve(__dirname,'../src/vcarve.js');

// Every contour here misses its outline only at a corner over 137 degrees, which
// the engine now cuts before any retry (vcarve-corner.test.js). These tests are
// about the retry, so every seam runs without that cut.
const NO_CORNER_CUTS = ['SHALLOW_TURN_DEG = 43','SHALLOW_TURN_DEG = 0'];
// Every replacement must match, so an observer cannot silently detach.
function seam(replacements = [], tail = '') {
  const m = new Module(file,module); m.filename = file; m.paths = module.paths;
  let source = fs.readFileSync(file,'utf8');
  for (const [from,to] of [NO_CORNER_CUTS,...replacements]) {
    assert.equal(source.split(from).length,2,`observer site: ${from}`);
    source = source.replace(from,to);
  }
  m._compile(source+tail,file);
  return m.exports;
}
const retryOnly = seam();
// The real job pipeline with only its V module substituted.
const runDesign = (() => {
  const filename = path.resolve(__dirname,'../src/job.js'), m = new Module(filename,module);
  m.filename = filename; m.paths = module.paths;
  m.require = name => name==='./vcarve' ? retryOnly : Module.prototype.require.call(m,name);
  m._compile(fs.readFileSync(filename,'utf8'),filename);
  return m.exports.runDesign;
})();
const COMPONENT = 'function componentVCarve(group, angleDeg, maxDepth) {';
const counted = (replacements = []) => seam([[COMPONENT,
  `${COMPONENT}\n  built.push(group.reduce((n, p) => n + p.points.length, 0));`], ...replacements],
'\nconst built = []; module.exports.built = built;');

const tan = Math.tan(Math.PI/6);
const options = {angleDeg:60,bitDiameterMm:25,tipDiameterMm:0,cutLengthMm:30,stockThicknessMm:50,
  minFloorMm:3,depthLimitMm:12,passDepthMm:3,flatToolDiameterMm:3.175};
function refusal(v, outlines, opts = options) {
  try { v.vCarveJob(outlines,opts); } catch (e) { return {code:e.code,message:e.message,at:e.at}; }
  assert.fail('published');
}
// The deepest pass as the writer rounds it, judged by the frozen proof and by
// a plain distance to the ORIGINAL contours.
function judge(outlines, vPaths) {
  const rings = outlines.map(o => o.points), witness = {};
  const lines = vPaths.map(line => line.map(p => ({x:Number(p.x.toFixed(4)),y:Number(p.y.toFixed(4)),z:p.z})));
  assert.ok(base.medialCovers(rings,lines,tan,.02,witness),JSON.stringify(witness));
  const edges = rings.flatMap(r => r.map((a,i) => [a,r[(i+1)%r.length]]));
  for (const p of lines.flat()) if (p.z<0) {
    const clearance = Math.min(...edges.map(([a,b]) => {
      const dx = b[0]-a[0], dy = b[1]-a[1];
      const t = Math.max(0,Math.min(1,((p.x-a[0])*dx+(p.y-a[1])*dy)/(dx*dx+dy*dy)));
      return Math.hypot(p.x-a[0]-t*dx,p.y-a[1]-t*dy);
    }));
    assert.ok(-p.z*tan<=clearance+.0005,`cone crosses the contour at ${p.x},${p.y}`);
  }
}

test('an Ava contour refused at 7f10092 passes the same proof with finer sites', () => {
  const v = counted();
  const before = refusal(base,covered);
  assert.equal(before.code,'vcarve-coverage-insufficient');
  const {vPaths,coverageRetry} = v.vCarveJob(covered,options);
  assert.deepEqual(coverageRetry.groups,[1]);
  assert.ok(coverageRetry.gapMm<=.02);
  // Two first graphs, then only the refused one again, with more sites.
  assert.deepEqual(v.built.slice(0,2),covered.map(p => p.points.length));
  assert.equal(v.built.length,3); assert.ok(v.built[2]>v.built[1]*10);
  judge(covered,vPaths);
});

test('the fixture refused at 7f10092 now publishes, and a retried flat floor is the stock one', () => {
  const opts = {...options,depthLimitMm:3};
  const fixture = require('./fixtures/ava-review-coverage.json').layers[0].geometry;
  let floors = 0;
  for (const outlines of [fixture,covered]) {
    assert.equal(refusal(base,outlines,opts).code,'vcarve-coverage-insufficient');
    const {vPaths,flatPocket,coverageRetry} = retryOnly.vCarveJob(outlines,opts);
    assert.ok(coverageRetry.groups.length && coverageRetry.gapMm<=.02);
    const stock = stockFloor(outlines,3*tan).map(r => r.map(p => [p.X/1e4,p.Y/1e4]));
    if (flatPocket) { floors++; assert.deepEqual(flatPocket.geometry.map(p => p.points),stock); }
    judge(outlines,vPaths);
  }
  assert.equal(floors,1);
});

// Without the glyph no graph needs a repair. The base published these jobs
// without running the proof at all.
const deepest = (outlines, {vPaths}) => {
  const w = {}, lines = vPaths.map(line => line.map(p => ({x:Number(p.x.toFixed(4)),y:Number(p.y.toFixed(4)),z:p.z})));
  return {ok:base.medialCovers(outlines.map(o => o.points),lines,tan,.02,w),...w};
};
test('a plain contour that misses its outline is refused with its witness and writes no program', async t => {
  const plain = uncovered.slice(1), published = deepest(plain,base.vCarveJob(plain,options));
  assert.equal(published.ok,false);
  assert.ok(published.gapMm>.43,`the base left ${published.gapMm} mm`);
  const {code,message,at} = refusal(retryOnly,plain);
  assert.equal(code,'vcarve-coverage-insufficient');
  assert.deepEqual(at,published.at);
  assert.ok(message.includes(`worst witness gap=${published.gapMm} mm at ${at}`),message);

  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cb-plain-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const write = (name,value) => {
    fs.writeFileSync(path.join(root,name),JSON.stringify(value)); return path.join(root,name);
  };
  const doc = structuredClone(require('./fixtures/ava-review-coverage.json'));
  doc.layers.length = 1;
  Object.assign(doc.layers[0],{geometry:plain,depthLimitMm:12,tool:{kind:'v',angleDeg:60}}); delete doc.layers[0].floorTool;
  doc.blank = {thicknessMm:19.05,material:'maple',origin:'center',shape:'rect',widthMm:200,heightMm:200};
  const result = await runDesign({designPath:write('design.json',doc),
    toolsPath:write('tools.json',[{id:'v-60',kind:'v',angleDeg:60,diameterMm:25.4,tipDiameterMm:0,cutLengthMm:25,
      materials:{maple:{feed:1000,plunge:300,stepdownMm:3,stepover:.4}}}]),
    profilePath:path.join(__dirname,'fixtures/profile-test.json'),outDir:path.join(root,'out'),stamp:'2000-01-01T00:00:00Z'});
  assert.deepEqual(result.checks.map(c => [c.code,c.at]),[['vcarve-coverage-insufficient',at]]);
  assert.deepEqual(fs.readdirSync(path.join(root,'out',doc.id.slice(0,8))),['result.json']);
});

test('a plain contour that finer sites cover publishes after one retry', () => {
  const plain = covered.slice(1), v = counted();
  assert.equal(deepest(plain,base.vCarveJob(plain,options)).ok,false);
  const {vPaths,coverageRetry} = v.vCarveJob(plain,options);
  assert.deepEqual(coverageRetry.groups,[0]);
  assert.equal(v.built.length,2);
  judge(plain,vPaths);
});

test('the proof runs for a job with no repaired group and leaves a covered one unchanged', () => {
  const v = seam([['  let tree = coneTree(final, tan);','  module.exports.proofs.push(repaired);\n  let tree = coneTree(final, tan);']]);
  v.proofs = [];
  const bar = [{closed:true,points:[[0,0],[2,0],[2,20],[0,20]]}];
  assert.equal(JSON.stringify(v.vCarveJob(bar,options)),JSON.stringify(base.vCarveJob(bar,options)));
  assert.deepEqual(v.proofs,[false]);
});

test('a flat tip that leaves more than 0.02 mm in a corner is refused', () => {
  const bar = [{closed:true,points:[[0,0],[2,0],[2,20],[0,20]]}];
  // A square corner keeps (sqrt(2)-1) tip radii of stock.
  assert.ok(require(file).vCarveJob(bar,{...options,tipDiameterMm:.09}).vPaths.length);
  const opts = {...options,tipDiameterMm:.2};
  assert.ok(base.vCarveJob(bar,opts).vPaths.length);
  assert.equal(refusal(require(file),bar,opts).code,'vcarve-coverage-insufficient');
});

test('an Ava contour still uncovered after one retry keeps the original refusal and witness', () => {
  const v = counted();
  assert.deepEqual(refusal(v,uncovered),refusal(base,uncovered));
  assert.equal(v.built.length,3,'one retry, one rebuilt group');
});

test('the bound refuses with the original answer and builds nothing', () => {
  const expected = refusal(base,covered);
  for (const [name,from,to] of [['groups','RETRY_GROUPS = 64','RETRY_GROUPS = 0'],
    ['sites','RETRY_SITES = 20000','RETRY_SITES = 300'],['spacing','RETRY_SITE_MM = 0.1','RETRY_SITE_MM = 100']]) {
    const v = counted([[from,to]]);
    assert.deepEqual(refusal(v,covered),expected,name);
    assert.equal(v.built.length,2,name);
  }
});

test('the site bound is checked before any finer contour is built', () => {
  const [glyph,open] = uncovered;
  // 64 separate copies pass the group bound; their finer sites do not fit.
  const copies = Array.from({length:64},(_,i) => ({closed:true,points:open.points.map(([x,y]) =>
    [Number((x-170+30*(i%8)).toFixed(4)),Number((y-150+20*Math.floor(i/8)).toFixed(4))])}));
  const v = counted([['function finerSites(group) {','function finerSites(group) {\n  module.exports.finer.push(group);'],
    ['function planRetry(groups, refused) {','function planRetry(groups, refused) {\n  module.exports.planned.push(refused.length);']]);
  v.finer = []; v.planned = [];
  assert.deepEqual(refusal(v,[glyph,...copies]),refusal(base,[glyph,...copies]));
  assert.deepEqual(v.planned,[64]);
  assert.equal(v.finer.length,0);
  // Positive control: the same observer sees the group a bounded retry builds.
  v.vCarveJob(covered,options);
  assert.equal(v.finer.length,1);
});

// At this depth the stock floor of the whole set is one tiny triangle.
const sliver = {closed:true,points:[[-.0021,-.0081],[0,0],[.0174,.0059],[-.0059,-.002],[-.0128,.0073]]};
const combo = [...covered,sliver], comboDepth = 8.4642;

test('a design the retry could cover is still refused when its stock floor needs a flat tool', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cb-retry-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const write = (name,value) => {
    fs.writeFileSync(path.join(root,name),JSON.stringify(value)); return path.join(root,name);
  };
  const doc = structuredClone(require('./fixtures/ava-review-coverage.json'));
  doc.layers.length = 1; delete doc.layers[0].floorTool;
  Object.assign(doc.layers[0],{geometry:combo,depthLimitMm:comboDepth});
  doc.blank = {thicknessMm:19.05,material:'maple',origin:'center',shape:'rect',widthMm:200,heightMm:200};
  const result = await runDesign({designPath:write('design.json',doc),
    toolsPath:write('tools.json',[{id:'v-60',kind:'v',angleDeg:60,diameterMm:12.7,tipDiameterMm:0,cutLengthMm:25,
      materials:{maple:{feed:1000,plunge:300,stepdownMm:3,stepover:.4}}}]),
    profilePath:path.join(__dirname,'fixtures/profile-test.json'),outDir:path.join(root,'out'),stamp:'2000-01-01T00:00:00Z'});
  assert.equal(result.ok,false);
  const dest = path.join(root,'out',doc.id.slice(0,8));
  assert.deepEqual(fs.readdirSync(dest),['result.json']);
  const {checks} = JSON.parse(fs.readFileSync(path.join(dest,'result.json')));
  assert.deepEqual(checks.map(c => c.code),['needs-flat-bit']);
});

test('the retry of that design carries the stock floor', () => {
  const v = seam([['  let flatPocket;','  module.exports.floors.push([Boolean(earlier),floor]);\n  let flatPocket;']]);
  v.floors = [];
  const {coverageRetry} = v.vCarveJob(combo,{...options,depthLimitMm:comboDepth});
  assert.deepEqual(coverageRetry.groups,[1]);
  const stock = stockFloor(combo,comboDepth*tan);
  assert.equal(stock.length,1);
  assert.deepEqual(v.floors,[[false,stock],[true,stock]]);
});

test('a finer graph refused by name keeps the first answer; an unnamed failure is not hidden', () => {
  const retried = (error,v = seam([['    next = carveComponents(job,',`    throw ${error};\n    next = carveComponents(job,`]])) => v;
  assert.deepEqual(refusal(retried("Object.assign(new Error('unstable'), { code: 'program-unsafe' })"),covered),refusal(base,covered));
  assert.throws(() => retried("new TypeError('defect')").vCarveJob(covered,options),TypeError);
});

test('a job that passes its first proof is never retried and carries no retry record', () => {
  const v = counted(), glyph = covered.slice(0,1);
  const result = v.vCarveJob(glyph,options);
  assert.equal(v.built.length,1);
  assert.equal(JSON.stringify(result),JSON.stringify(base.vCarveJob(glyph,options)));
});

test('lines and floor kept from the first attempt equal a complete second computation', () => {
  const outlines = require('./fixtures/ava-review-coverage.json').layers[0].geometry;
  const call = 'build(finer.get(i)) : lines), first)';
  const fresh = seam([[call,call.replace('first','undefined')]]);
  for (const [shape,opts] of [[covered,options],[covered.slice(1),options],[covered,{...options,depthLimitMm:3}],[outlines,{...options,depthLimitMm:3}]]) {
    assert.equal(JSON.stringify(retryOnly.vCarveJob(shape,opts)),JSON.stringify(fresh.vCarveJob(shape,opts)));
  }
});

test('finer sites keep every vertex, lie on the writer grid and close the spacing', () => {
  const v = seam([],'\nmodule.exports.finerSites=finerSites;');
  for (const {points} of covered) {
    const [{points:sites}] = v.finerSites([{closed:true,points}]);
    assert.deepEqual(sites.filter(p => points.includes(p)),points);
    sites.forEach((a,i) => {
      const b = sites[(i+1)%sites.length];
      assert.ok(Math.hypot(b[0]-a[0],b[1]-a[1])<=.1+.00015);
      assert.ok(a.every(n => n===Number(n.toFixed(4))));
    });
  }
});
