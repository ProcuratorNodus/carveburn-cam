// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
function seam() {
  const file = path.resolve(__dirname, '../src/job.js');
  const m = new Module(file, module); m.filename = file; m.paths = module.paths;
  // Count proof unions separately from offset-batch normalization.
  const source = fs.readFileSync(file, 'utf8').replace('  let cacheKey =', '  perfSweepCalls++; let cacheKey =').replace('const clipper = new Clipper.Clipper();', 'perfClipCalls++; const clipper = new Clipper.Clipper();').replace('offset.AddPaths(paths,', 'perfOffsetCalls++; if (endType === Clipper.EndType.etOpenRound && distance > 2) perfMaxFloorOffsetPaths = Math.max(perfMaxFloorOffsetPaths, paths.length); perfMaxOffsetPaths = Math.max(perfMaxOffsetPaths, paths.length); offset.AddPaths(paths,').replace('const clipper = new Clipper.Clipper();', 'if (type === Clipper.ClipType.ctUnion && !new Error().stack.includes("at offsetPaths")) perfUnions++; const clipper = new Clipper.Clipper();');
  m._compile(source + '\nlet perfSweepCalls=0,perfClipCalls=0,perfUnions=0,perfMaxOffsetPaths=0,perfOffsetCalls=0,perfMaxFloorOffsetPaths=0; module.exports.seam={toolClearance,sweepCalls:()=>perfSweepCalls,clipCalls:()=>perfClipCalls,floorOffsetPaths:()=>perfMaxFloorOffsetPaths,bowlFloorClear,cutSweep,offsetCalls:()=>perfOffsetCalls,checkFillDepths,checkClearanceWebs,offsetPaths,floorConflicts,unions:()=>perfUnions,maxOffsetPaths:()=>perfMaxOffsetPaths};', file);
  return m.exports.seam;
}
const box = x => ({ points:[[x,0],[x+4,0],[x+4,4],[x,4]], closed:true });
function fixture() {
  const layer = { id:'ava', geometry:[box(0),box(10),box(20)] };
  const job = { layer, tool:{kind:'flat',diameterMm:2}, cuts:[0,10,20].map(x=>[[x+2,1,-1],[x+2,3,-1]]) };
  const doc = { geometryToleranceMm:.02, layers:[layer], fills:layer.geometry.map((_,i)=>({
    id:'ava-'+i,layerId:layer.id,outerPathIndex:i,kind:'paint',minCarveDepthMm:.3
  })) };
  return {doc,jobs:new Map([[layer.id,job]]),profile:{fillPolicy:{paintMinDepthMm:.3}}};
}
test('fill-depth proof unions a repeated layer/plane once across components', () => {
  const {doc,jobs,profile} = fixture(), result = {checks:[]};
  const job = seam();
  job.checkFillDepths(doc,profile,jobs,result);
  assert.deepEqual(result.checks,[]);
  // One cutSweep union plus one aggregate union, independent of fill count.
  assert.equal(job.unions(),2);
});
test('fill-depth reuse keeps distinct planes and layers separate', () => {
  const {doc,jobs,profile} = fixture(), result = {checks:[]};
  doc.fills[1].minCarveDepthMm = 2;
  const other = {id:'ava-other',geometry:[box(30)]};
  doc.layers.push(other);
  jobs.set(other.id,{layer:other,tool:{kind:'flat',diameterMm:2},cuts:[]});
  doc.fills.push({id:'ava-empty',layerId:other.id,outerPathIndex:0,kind:'paint',minCarveDepthMm:.3});
  seam().checkFillDepths(doc,profile,jobs,result);
  assert.deepEqual(result.checks.map(c=>c.layer),['ava','ava-other']);
});

test('web proof reuses layer/plane unions across disconnected component pairs', () => {
  const a = { id:'ava-a', operation:'pocket', geometry:[box(0),box(10),box(20)] };
  const b = { id:'ava-b', operation:'pocket', geometry:[box(40),box(50),box(60)] };
  const jobs = new Map([a,b].map(layer=>[layer.id,{
    layer, depth:1, tool:{kind:'flat',diameterMm:2}, cuts:layer.geometry.map(p=>{
      const x=p.points[0][0]; return [[x+2,1,-1],[x+2,3,-1]];
    })
  }]));
  const doc = {version:'0.2',geometryToleranceMm:.02,blank:{shape:'rect',origin:'center',widthMm:200,heightMm:200,origin:'center'},layers:[a,b]};
  const job = seam();
  assert.deepEqual(job.checkClearanceWebs(doc,{minWebMm:3},jobs),[]);
  // Per actor: strict cutSweep + region union, then inclusive cutSweep + band union.
  assert.equal(job.unions(),8);
});

test('open offsets run as one Clipper offset over all paths (REVIEW-PERF1 R-01: no partition)', () => {
  const C = require('../../lib/clipperjs/clipper_unminified');
  const paths = [0,10000,20000,30000].map(x=>[{X:x,Y:0},{X:x+100,Y:100},{X:x+200,Y:0}]);
  const co = new C.ClipperOffset(3,1), expected = new C.Paths();
  co.AddPaths(paths,C.JoinType.jtRound,C.EndType.etOpenRound); co.Execute(expected,100);
  const job=seam(), actual=job.offsetPaths(paths,100,C.EndType.etOpenRound);
  assert.deepEqual(actual,expected);
  assert.equal(job.maxOffsetPaths(),4);
});
test('floor conflicts skip distant cuts before building a full surface sweep', () => {
  const parent={layer:{id:'ava-bowl'},depth:5,tool:{kind:'flat',diameterMm:2},cuts:[]};
  const label={layer:{id:'ava-label'},role:'v',supportingPocketIds:['ava-bowl'],depth:6,
    tool:{kind:'v',diameterMm:10,angleDeg:90},cuts:[]};
  const child={layer:{id:'ava-floor'},parentId:'ava-label',depth:6,tool:{kind:'flat',diameterMm:2},cuts:[[[0,0,-6],[1,1,-6]]]};
  const other={layer:{id:'ava-other'},depth:6,tool:{kind:'flat',diameterMm:2},cuts:[[[50,0,-6],[51,1,-6]]]};
  const jobs=new Map([parent,label,child,other].map(j=>[j.layer.id,j]));
  const doc={layers:[parent.layer,label.layer,other.layer]}, job=seam();
  assert.deepEqual(job.floorConflicts(doc,jobs),[]);
  assert.equal(job.unions(),0);
});

test('offset partition matches unsplit Clipper for holes, touching and eroded paths', () => {
  const C = require('../../lib/clipperjs/clipper_unminified');
  const square=(x,y,w)=>[{X:x,Y:y},{X:x+w,Y:y},{X:x+w,Y:y+w},{X:x,Y:y+w}];
  for (const distance of [-100,0,100]) for (const paths of [
    [], [square(0,0,1000),square(300,300,200).reverse(),square(10000,0,1000)],
    [square(0,0,1000),square(1200,0,1000),square(10000,0,1000)],
    [square(0,0,1000),square(0,10000,1000),square(0,20000,1000)]
  ]) {
    const co=new C.ClipperOffset(3,1), expected=new C.Paths();
    co.AddPaths(paths,C.JoinType.jtRound,C.EndType.etClosedPolygon); co.Execute(expected,distance);
    assert.deepEqual(seam().offsetPaths(paths,distance,C.EndType.etClosedPolygon),expected);
  }
});

test('floor broad phase retains nearby collisions and exact surface exclusion', () => {
  for (const depth of [5,6]) {
    const parent={layer:{id:'ava-bowl'},depth:5,tool:{kind:'flat',diameterMm:2},cuts:[]};
    const label={layer:{id:'ava-label'},role:'v',supportingPocketIds:['ava-bowl'],depth:6,
      tool:{kind:'v',diameterMm:10,angleDeg:90},cuts:[]};
    const child={layer:{id:'ava-floor'},parentId:'ava-label',depth:6,tool:{kind:'flat',diameterMm:2},cuts:[[[0,0,-6],[1,1,-6]]]};
    const other={layer:{id:'ava-other'},depth,tool:{kind:'flat',diameterMm:2},cuts:[[[.5,0,-depth],[1,1,-depth]]]};
    const jobs=new Map([parent,label,child,other].map(j=>[j.layer.id,j]));
    assert.deepEqual(seam().floorConflicts({layers:[parent.layer,label.layer,other.layer]},jobs),
      depth===5 ? [] : [{layer:'ava-label',other:'ava-other'}]);
  }
});

// Synthetic Ava cuts: every moving segment is deep enough for the whole V
// width at the shallow measuring planes. A plunge starts above stock.
const saturatedVJob = () => ({
  layer: { id: 'ava-saturated-v' },
  tool: { kind: 'v', diameterMm: 4, angleDeg: 60, tipDiameterMm: 0.2, cutLengthMm: 16 },
  cuts: [
    [[0,0,2],[0,0,-10]],
    [[0,0,-10],[1,0,-11]],
    [[1,0,-11],[1,1,-10]],
    [[1,1,-10],[0,0,-10]]
  ]
});
const uncachedSweep = (job, plane, options) =>
  seam().cutSweep({ ...job, sweeps: new Map() }, plane, options);

test('saturated V sweeps reuse one proof union across contact planes', () => {
  const perf = seam(), job = saturatedVJob();
  for (const plane of [0, 0.5, 1.25, 3]) {
    assert.deepEqual(perf.cutSweep(job, plane), uncachedSweep(job, plane));
  }
  assert.equal(perf.offsetCalls(), 1, 'one offset for identical full-width V inputs');
  assert.equal(perf.unions(), 1, 'one union for identical full-width V inputs');
});

test('saturated V sweep reuse keeps strictness, reserve and inner bounds separate', () => {
  const perf = seam(), job = saturatedVJob();
  for (const strict of [true, false]) for (const reserve of [2, -2]) for (const inner of [false, true]) {
    const options = { strict, reserve, inner };
    for (const plane of [0, 1]) {
      assert.deepEqual(perf.cutSweep(job, plane, options), uncachedSweep(job, plane, options));
    }
  }
  assert.equal(perf.offsetCalls(), 8, 'one offset per proof option combination');
  assert.equal(perf.unions(), 8, 'one union per proof option combination');
});

test('V sweep reuse does not cross a radius transition or ignore shallow cuts', () => {
  for (const shallow of [false, true]) {
    const perf = seam(), job = saturatedVJob();
    if (shallow) job.cuts.push([[-4,0,-1],[-3,0,-1]]);
    const planes = shallow ? [0, 0.5] : [7, 9];
    const sweeps = planes.map(plane => {
      const sweep = perf.cutSweep(job, plane);
      assert.deepEqual(sweep, uncachedSweep(job, plane));
      return sweep;
    });
    assert.notDeepEqual(sweeps[0], sweeps[1]);
    assert.equal(perf.unions(), 2, 'distinct polygon inputs retain distinct unions');
  }
});


test('V sweep reuse preserves the inner bound at the full-width transition', () => {
  const perf = seam(), job = saturatedVJob();
  const threshold = 10 - (4 - 0.2) / (2 * Math.tan(60 * Math.PI / 360));
  const options = { inner: true };
  const sweeps = [threshold - 1e-6, threshold, threshold + 1e-6].map(plane => {
    const sweep = perf.cutSweep(job, plane, options);
    assert.deepEqual(sweep, uncachedSweep(job, plane, options));
    return sweep;
  });
  assert.notDeepEqual(sweeps[0], sweeps[2]);
});


test('bowl floor proof keeps continuous bucket runs instead of repeating segment caps', () => {
  const { THREE } = require('../src/legacy').loadLegacy();
  const { bowlTool } = require('./support/bowl-data');
  const tool = { kind: 'v', diameterMm: 4, angleDeg: 90, tipDiameterMm: 0.2, cutLengthMm: 16 };
  const square = (lo, hi) => [[lo,-20],[hi,-20],[hi,20],[lo,20]];
  for (const split of [false, true]) {
    const centres = split ? [square(-20,-10),square(10,20)] : [square(-20,20)];
    const sweep = centres.map(p => p.map(([x,y]) => ({ X:x*10000, Y:y*10000 })));
    const runs = split ? [[-18,-12],[12,18]] : [Array.from({ length:100 },(_,i)=>-5+i/10)];
    const vectors = runs.map(run => run.map(x => new THREE.Vector3(x,0,-0.5)));
    const support = { depth:3, tool:bowlTool(), bowl:{ centre:centres, levels:[3] } };
    const perf = seam();
    assert.equal(perf.bowlFloorClear(vectors,sweep,support,tool,0,0.02),true);
    assert.equal(perf.floorOffsetPaths(),split ? 2 : 1,'one path per continuous run; keep disconnected cavities separate');
  }
});

test('dense Ava sloped V shank clearance uses no polygon calls', () => {
  const perf=seam();
  const job={layer:{id:'ava'},depth:13.7,startDepth:12.7,
    tool:{id:'ava-v',kind:'v',angleDeg:90,diameterMm:12.7,cutLengthMm:12.7,
      envelope:{shank:{diameterMm:6.35,bottomMm:12.7,topMm:26.15},holder:{diameterMm:36,bottomMm:26.15,topMm:49.15}}},
    cuts:Array.from({length:40},(_,i)=>[[i*.01,0,-12.7],[i*.01+.01,.1,-13.7]])};
  const result={checks:[]};
  perf.toolClearance({version:'0.2',blank:{shape:'rect',origin:'center',widthMm:100,heightMm:100},layers:[job.layer]},new Map([['ava',job]]),result);
  assert.deepEqual(result.checks,[]);
  assert.equal(perf.offsetCalls(),0);
  assert.equal(perf.sweepCalls(),0);
  assert.equal(perf.clipCalls(),0);
  assert.equal(perf.unions(),0);
});
