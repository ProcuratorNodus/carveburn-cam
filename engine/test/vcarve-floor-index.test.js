// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const {setImmediate: yieldTurn} = require('node:timers/promises');
const base = require('./support/vcarve-floor-base.cjs');
const fixtures = path.join(__dirname,'fixtures');
const file = path.resolve(__dirname,'../src/vcarve.js');

// Every replacement must match, so an observer cannot silently detach.
function seam(replacements = [], tail = '') {
  const m = new Module(file,module); m.filename = file; m.paths = module.paths;
  let source = fs.readFileSync(file,'utf8');
  for (const [from,to] of replacements) {
    assert.equal(source.split(from).length,2,`observer site: ${from}`);
    source = source.replace(from,to);
  }
  m._compile(source+tail,file);
  return m.exports;
}

const ring = points => ({closed:true,points});
const rect = (x,y,w,h) => ring([[x,y],[x+w,y],[x+w,y+h],[x,y+h]]);
const hole = p => ring(p.points.slice().reverse());
function random(seed = 0x415641) {
  return () => { seed = (Math.imul(seed,1664525)+1013904223)>>>0; return seed/2**32; };
}
const options = {angleDeg:60,bitDiameterMm:25,tipDiameterMm:0,cutLengthMm:25.4,
  stockThicknessMm:30,minFloorMm:3,depthLimitMm:6,passDepthMm:6,flatToolDiameterMm:3.175};

test('an empty floor over many Ava strokes never runs the combined offset', () => {
  const v = seam([['  co.AddPaths(paths, Clipper.JoinType.jtRound, end);',
    '  if (delta < 0) largest = Math.max(largest, paths.length);\n  co.AddPaths(paths, Clipper.JoinType.jtRound, end);']],
  '\nlet largest = 0; module.exports.largest = () => largest;');
  const outlines = Array.from({length:40},(_,i) => rect(i%8*9,Math.floor(i/8)*9,6,2));
  assert.equal(v.vCarveJob(outlines,options).flatPocket,undefined);
  assert.ok(v.largest()<=1,`${v.largest()} rings were offset together`);
});

// Uncovered boundary makes the frozen proof measure every cone at each point.
function openArt() {
  const lines = Array.from({length:4000},(_,i) => [{x:i*.05,y:5,z:-1},{x:i*.05+.05,y:5,z:-1}]);
  return {rings:[rect(0,0,200,.5).points],lines};
}
test('witness queries stay within a cone evaluation budget', t => {
  const site = 'const f=t=>Math.hypot(a.x', v = seam([[site,`cones++; ${site}`]],
    '\nlet cones = 0; module.exports.cones = () => cones;');
  const {rings,lines} = openArt(), witness = {};
  assert.equal(v.medialCovers(rings,lines,1,.02,witness),false);
  assert.ok(v.cones()<200000,`${v.cones()} cone evaluations`);
  t.diagnostic(`${v.cones()} cone evaluations over ${lines.length} cones`);
});

// d is the local width minus 2r, in writer-grid units.
const DELTAS = [-400,-60,-25,-22,-21,-20,-19,-18,-10,-3,-2,-1,0,1,2,3,10,20,60];
function thresholdCases(r,d) {
  const w = Math.round(2*r*1e4)/1e4+d*1e-4, long = 3*w, cases = [];
  const add = (name,...groups) => cases.push({name,groups});
  const bar = rect(0,0,long,w), square = rect(0,0,w,w);
  add('bar',[bar]);
  add('upright bar',[rect(.00004,.00006,w,long)]);
  for (const angle of [.1,.5,Math.PI/4,1.2]) {
    const c = Math.cos(angle), s = Math.sin(angle);
    const turn = p => ring(p.points.map(([x,y]) => [x*c-y*s,x*s+y*c]));
    add(`bar at ${angle}`,[turn(bar)]);
    add(`abutting bars at ${angle}`,[turn(bar)],[turn(rect(0,w,long,w))]);
  }
  for (const n of [3,5,8,64]) {
    add(`${n}-gon`,[ring(Array.from({length:n},(_,i) => {
      const a = 2*Math.PI*i/n, k = w/2/Math.cos(Math.PI/n);
      return [k*Math.cos(a),k*Math.sin(a)];
    }))]);
  }
  const inner = rect(w,w,4*r,4*r), frame = [rect(0,0,4*r+2*w,4*r+2*w),hole(inner)];
  add('frame',frame);
  add('island in a hole',frame,[rect(w+r,w+r,w,w)]);
  add('island touching its hole at a point',frame,
    [ring([[w,w+2*r],[w+w/2,w+2*r-w/2],[w+w,w+2*r],[w+w/2,w+2*r+w/2]])]);
  add('island abutting its hole',frame,[rect(w,w+r,w,w)]);
  // Round hole: its reflex corners exercise Clipper's arc fans.
  const k = w+r;
  add('round hole in a plate',[rect(0,0,2*k,2*k),ring(Array.from({length:48},(_,i) => {
    const a = -2*Math.PI*i/48; return [k+r*Math.cos(a),k+r*Math.sin(a)];
  }))]);
  add('L with a reflex corner',[ring([[0,0],[long,0],[long,w],[w,w],[w,long],[0,long]])]);
  add('squares touching at a corner',[square],[rect(w,w,w,w)]);
  add('squares sharing an edge',[square],[rect(w,0,w,w)]);
  add('squares sharing part of an edge',[square],[rect(w,w/3,w,w)]);
  add('four squares around one point',[square],[rect(w,0,w,w)],[rect(0,w,w,w)],[rect(w,w,w,w)]);
  add('squares one grid unit apart',[square],[rect(w+.0001,0,w,w)]);
  // Admission refuses these, yet the kernel accepts them: winding exceeds one.
  add('overlapping squares',[square],[rect(w/2,w/4,w,w)]);
  add('identical squares',[square],[rect(0,0,w,w)]);
  add('three identical squares',[square],[rect(0,0,w,w)],[rect(0,0,w,w)]);
  add('square inside a square',[rect(0,0,w,w)],[rect(w/4,w/4,w/2,w/2)]);
  add('hole touching its outer at the top',[rect(0,0,w,w),hole(ring([[w/2,w],[w/4,w/2],[w*3/4,w/2]]))]);
  return cases;
}

test('the empty-floor certificate never disagrees with the stock offset at the width threshold', t => {
  const {floorProvedEmpty} = seam([],'\nmodule.exports.floorProvedEmpty=floorProvedEmpty;');
  let certified=0, hinted=0, retained=0, floors=0;
  const certifiedNames = new Set(), floorNames = new Set();
  function check(label,name,groups,r) {
    const outlines = groups.flat(), stock = base.stockFloor(outlines,r);
    const proved = floorProvedEmpty(outlines,groups,r);
    // Trial radii are only hints. Useless ones must never create a false proof.
    for (const hint of [0,r/2,r-.0125,r-.002,r,5*r]) {
      if (floorProvedEmpty(outlines,groups,r,groups.map(() => hint))) {
        assert.equal(stock.length,0,`${label} hint=${hint}`); hinted++;
      }
    }
    if (proved) { assert.equal(stock.length,0,label); certified++; certifiedNames.add(name); }
    else if (stock.length) { floors++; floorNames.add(name); }
    else retained++;
  }
  for (const r of [.05,.5,3*Math.tan(Math.PI/6),6*Math.tan(Math.PI/6),7.5]) for (const d of DELTAS) {
    if (2*r+d*1e-4<=0) continue;
    for (const {name,groups} of thresholdCases(r,d)) check(`${name}: r=${r} d=${d}`,name,groups,r);
  }
  const rand = random();
  for (let trial=0;trial<400;trial++) {
    // Overlapping, spiky and touching strokes whose widths straddle 2r.
    const r = .5+rand()*3;
    const groups = Array.from({length:1+trial%5},() => {
      const n = 5+Math.floor(rand()*30), x = rand()*6*r, y = rand()*6*r;
      return [ring(Array.from({length:n},(_,i) => {
        const a = 2*Math.PI*i/n, k = r*(.55+rand()*.6);
        return [x+k*Math.cos(a),y+k*Math.sin(a)];
      }))];
    });
    check(`generated ${trial}`,'generated',groups,r);
  }
  // Positive controls: both roads are exercised for every ordinary shape.
  for (const {name} of thresholdCases(1,0).filter(c => !/hole touching its outer/.test(c.name))) {
    assert.ok(certifiedNames.has(name),`${name} never certified`);
    // The inner square only removes winding, so stock is empty here as well.
    if (name!=='square inside a square') assert.ok(floorNames.has(name),`${name} never kept a floor`);
  }
  assert.ok(certified>500 && retained>100 && floors>500);
  t.diagnostic(`${certified} certified and empty (${hinted} more by hinted radii); ${retained} empty but left to stock; ${floors} floors`);
});

test('uncertain ring sets keep the stock offset', () => {
  const {floorProvedEmpty} = seam([],'\nmodule.exports.floorProvedEmpty=floorProvedEmpty;');
  const thin = rect(0,0,6,1);
  assert.equal(floorProvedEmpty([thin],[[thin]],2),true);
  const flat = ring([[0,9],[1,9],[2,9]]);
  assert.equal(floorProvedEmpty([thin,flat],[[thin]],2),false,'a ring outside every group');
  const top = hole(ring([[3,1],[2,.5],[4,.5]]));
  assert.equal(floorProvedEmpty([thin,top],[[thin,top]],2),false,'a hole level with its outer');
  assert.equal(floorProvedEmpty([hole(thin)],[[hole(thin)]],2),false,'a negative outer');
  assert.equal(floorProvedEmpty([thin],[[thin]],.005),false,'a radius near the margin');
});

function sameProof(actual,rings,lines,tan,gap,label,...tree) {
  for (const witness of [undefined,{}]) {
    const expected = witness && {};
    assert.equal(actual(rings,lines,tan,gap,witness,...tree),base.medialCovers(rings,lines,tan,gap,expected),label);
    assert.deepEqual(witness,expected,label);
  }
}

test('coverage decisions and worst witnesses equal 5d858fa on adversarial cones', t => {
  const v = seam([],'\nmodule.exports.coneTree=coneTree;'), rand = random();
  let cases=0, covered=0;
  const compare = (rings,lines,tan,gap,label) => {
    sameProof(v.medialCovers,rings,lines,tan,gap,label);
    if (base.medialCovers(rings,lines,tan,gap)) covered++;
    cases++;
  };
  for (const tan of [Math.tan(Math.PI/12),Math.sqrt(3)]) for (const width of [.32,1.03,2.2]) {
    const points = [[0,0],[width,0],[width,.5],[0,.5]];
    for (const shift of [0,.013,.0199,.0201,.0203,.077]) {
      // Zero-radius traces run parallel to the edges at the gap limit.
      const traces = points.map((p,i) => [p,points[(i+1)%4]].map(([x,y]) => ({x,y:y+shift,z:0})));
      compare([points],traces,tan,.02,`traces ${tan}/${width}/${shift}`);
      // Large equal cones tangent to the edge: every bound is nearly tied.
      const deep = Array.from({length:30},(_,i) => [i,i+1].map(k =>
        ({x:-5+k*.4,y:.25+shift,z:-(.25+(k%3)*1e-7)/tan})));
      compare([points],deep,tan,.02,`tied ${tan}/${width}/${shift}`);
    }
  }
  const box = [[0,0],[3,0],[3,1],[0,1]];
  const p = (x,y,z) => ({x,y,z});
  for (const [label,lines] of Object.entries({
    none:[], 'one point':[[p(1,1,-1)]], 'zero length':[[p(1,.5,-1),p(1,.5,-1)]],
    duplicates:Array.from({length:40},() => [p(0,.5,-1),p(3,.5,-1)]),
    'vertical plunge':[[p(1,.5,0),p(1,.5,-4)]],
    'steep ramps':[[p(0,.5,0),p(3,.5,-3),p(6,.5,0)],[p(-900,.5,-3),p(900,.5,0)]],
    'raised end':[[p(0,.5,.4),p(3,.5,-1.2)]],
    'far cones':[[p(4000,4000,-1),p(4001,4000,-2)],[p(1.5,.5,-1),p(1.6,.5,-1)]]
  })) for (const tan of [.5,1]) for (const gap of [.02,.6]) compare([box,box.slice().reverse()],lines,tan,gap,label);
  for (let trial=0;trial<60;trial++) {
    const lines = Array.from({length:1+trial},() => Array.from({length:3},() =>
      p(rand()*4-.5,rand()*2-.5,-rand()*1.2)));
    compare([box],lines,1,trial%2?.02:.4,`generated ${trial}`);
  }
  // Groups sharing one tree must each see the same answers as a fresh proof.
  const shared = Array.from({length:60},(_,i) => [p(i*.1,.5,-.5),p(i*.1+.1,.5,-.5)]);
  const tree = v.coneTree(shared,1);
  for (let i=0;i<8;i++) sameProof(v.medialCovers,[rect(i,i*.03,.9,1).points],shared,1,.02,`shared ${i}`,tree);
  assert.ok(covered>20 && covered<cases-20,`${covered} of ${cases} covered`);
  t.diagnostic(`${cases} cone sets, ${covered} covered`);
});

test('every cone prune skips only values at or above the measured minimum', t => {
  const v = seam([
    ['    if (bound > best + slack) return;',`    if (bound > best + slack) {
      (function check(n) {
        if (n.cones) for (const c of n.cones) { nodePrunes++; if (!(coneGap(c,x,y,tan) >= best)) wrong++; }
        else { check(n.left); check(n.right); }
      })(node); return;
    }`],
    ['- cone.reach > best + slack) continue;',`- cone.reach > best + slack) {
          conePrunes++; if (!(coneGap(cone,x,y,tan) >= best)) wrong++; continue;
        }`]],
  '\nlet nodePrunes=0,conePrunes=0,wrong=0; module.exports.probe={coneTree,nearestCone,counts:()=>({nodePrunes,conePrunes,wrong})};').probe;
  const rand = random();
  for (const tan of [Math.tan(Math.PI/6),1]) {
    const lines = Array.from({length:300},(_,i) => [i,i+1].map(k =>
      ({x:k*.1,y:2+Math.sin(k*.1),z:-(1.5+.5*Math.sin(k*.13))/tan})));
    lines.push([{x:-2000,y:9,z:0},{x:2000,y:9,z:-7/tan}],[{x:3,y:3,z:-1},{x:3,y:3,z:-1}]);
    const tree = v.coneTree(lines,tan);
    for (let i=0;i<150;i++) v.nearestCone(tree,rand()*32-1,rand()*4);
  }
  const {nodePrunes,conePrunes,wrong} = v.counts();
  assert.equal(wrong,0);
  assert.ok(nodePrunes>10000 && conePrunes>500,`${nodePrunes} by box, ${conePrunes} by segment`);
  t.diagnostic(`${nodePrunes} cones pruned by box and ${conePrunes} by segment, each measured`);
});

function designFiles(dir) {
  return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b) => a.name.localeCompare(b.name)).flatMap(e =>
    e.isDirectory() ? designFiles(path.join(dir,e.name)) : e.name.endsWith('.json') ? [path.join(dir,e.name)] : []);
}
function fixtureLayers() {
  const layers = new Map();
  const add = (label,geometry,opts) => {
    const key = JSON.stringify([geometry,opts]);
    if (!layers.has(key)) layers.set(key,{label,geometry,opts});
  };
  for (const name of designFiles(fixtures)) {
    const doc = JSON.parse(fs.readFileSync(name));
    if (doc.format!=='carveburn.design') continue;
    for (const l of doc.layers) if (l.operation==='v-carve') add(`${path.basename(name)} ${l.id}`,l.geometry,
      {...options,angleDeg:l.tool.angleDeg,bitDiameterMm:l.tool.diameterMm??12.7,depthLimitMm:l.depthLimitMm,
        passDepthMm:3,flatToolDiameterMm:l.floorTool?.diameterMm??3.175});
  }
  for (const name of ['ava-disjoint-v.json','ava-unstable-medial.json','vcarve-notch-glyph.json']) {
    const input = require(path.join(fixtures,name));
    add(name,Array.isArray(input)?input:input.contours.map(ring),{...options,depthLimitMm:3,passDepthMm:3});
  }
  return [...layers.values()];
}

test('floor and coverage answers equal 5d858fa on every fixture V layer', async t => {
  // Run the final proof for every layer, including those that never needed a
  // repaired graph, and compare each call with the frozen code.
  const compared = {proofs:0,uncovered:0,floors:0,certified:0};
  global.cbCompare = {
    proof(actual,args) {
      const [rings,lines,tan,gap=.02,witness,tree] = args;
      const expected = witness && {}, answer = base.medialCovers(rings,lines,tan,gap,expected);
      assert.equal(actual(rings,lines,tan,gap,witness,tree),answer);
      assert.deepEqual(witness,expected);
      compared.proofs++; if (!answer) compared.uncovered++;
      return answer;
    },
    floor(outlines,radius,floor,certified) {
      assert.deepEqual(floor,base.stockFloor(outlines,radius));
      if (floor.length) compared.floors++; else if (certified) compared.certified++;
    }
  };
  t.after(() => { delete global.cbCompare; });
  const v = seam([
    ['function medialCovers(','function medialCovers(...args) { return cbCompare.proof(provedCovers,args); }\nfunction provedCovers('],
    ['  if (repaired) {','  if (true) {'],
    ['  let flatPocket;','  cbCompare.floor(outlines,floorRadius,floor,floorProvedEmpty(outlines,groups,floorRadius,reaches));\n  let flatPocket;']]);
  const layers = fixtureLayers();
  let refusals=0;
  for (const {label,geometry,opts} of layers) {
    await t.test(label,() => {
      try { v.vCarveJob(geometry,opts); }
      catch (e) { if (!e.code || e.code==='ERR_ASSERTION') throw e; refusals++; }
    });
    await yieldTurn();
  }
  assert.ok(compared.proofs>30 && compared.uncovered>0 && compared.floors>0 && compared.certified>0,JSON.stringify(compared));
  t.diagnostic(`${layers.length} distinct V layers (${refusals} refused): ${JSON.stringify(compared)}`);
});
