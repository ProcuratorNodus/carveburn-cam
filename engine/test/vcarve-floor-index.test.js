// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const {setImmediate: yieldTurn} = require('node:timers/promises');
const base = require('./support/vcarve-floor-base.cjs');
const { runDesign } = require('../src/job');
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

// Two rings whose raw offset vanishes at a small radius and returns at a larger
// one: Clipper skips the vertex of a near reversal (see NOTES-PERFORMANCE.md).
const REENTRANT = [
  {radius:5.3495,empty:[5.3485],points:[[.0479,0],[-.0333,.0576],[1.5418,17.2622],[-.0459,-.0796],[-2.8881,-2.5047]]},
  {radius:.125,empty:[.01443904],points:[[.1601,0],[.0975,.0068],[-.0448,.0031],[-.1175,0],[-.0753,-.0052],
    [-22.896,-.4309],[.0428,-.003],[-5.3181,-.1638]]}
];
const pointed = (radius,flat) => ({...options,angleDeg:90,bitDiameterMm:12.7,stockThicknessMm:19.05,
  depthLimitMm:radius,passDepthMm:3,flatToolDiameterMm:flat});

test('a floor that is empty only at a smaller radius still needs its flat tool', () => {
  const {vCarveJob} = require(file);
  for (const {radius,empty,points} of REENTRANT) {
    const outlines = [ring(points)];
    for (const r of empty) assert.equal(base.stockFloor(outlines,r).length,0,`stock at ${r}`);
    assert.ok(base.stockFloor(outlines,radius).length>0,`stock at ${radius}`);
    assert.throws(() => vCarveJob(outlines,pointed(radius)),{code:'needs-flat-bit'});
  }
});

test('the five-vertex ring is a published refusal, not a program', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cb-floor-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const write = (name,value) => {
    fs.writeFileSync(path.join(root,name),JSON.stringify(value)); return path.join(root,name);
  };
  const doc = structuredClone(require('./fixtures/accept-0.1.json'));
  delete doc.render;
  const [{radius,points}] = REENTRANT;
  doc.layers = [{id:'ava',operation:'v-carve',tool:{kind:'v',angleDeg:90},depthLimitMm:radius,geometry:[ring(points)]}];
  const tools = [{id:'v-90',kind:'v',angleDeg:90,diameterMm:12.7,tipDiameterMm:0,cutLengthMm:25,
    materials:{maple:{feed:1000,plunge:300,stepdownMm:3,stepover:.4}}}];
  const result = await runDesign({designPath:write('design.json',doc),toolsPath:write('tools.json',tools),
    profilePath:path.join(fixtures,'profile-test.json'),outDir:path.join(root,'out'),stamp:'2000-01-01T00:00:00Z'});
  assert.equal(result.ok,false);
  const files = fs.readdirSync(path.join(root,'out'),{recursive:true}).map(String);
  assert.equal(files.filter(name => name.endsWith('.nc')).length,0,files.join());
  const written = files.filter(name => path.basename(name)==='result.json');
  assert.equal(written.length,1);
  const {checks} = JSON.parse(fs.readFileSync(path.join(root,'out',written[0])));
  assert.deepEqual(checks.map(c => c.code),['needs-flat-bit']);
});

// Star rings, some squashed flat, with long spikes that nearly double back.
function reversalRing(rand,trial) {
  const count = 3+Math.floor(rand()*6), size = .01+rand()**2, squash = trial%4 ? 1 : .04;
  const star = Array.from({length:count},(_,i) => {
    const a = 2*Math.PI*i/count, k = size*(.45+rand());
    return [k*Math.cos(a),k*Math.sin(a)*squash];
  });
  const points = star.flatMap((a,i) => {
    if (rand()>.58) return [a];
    const b = star[(i+1)%count], dx = b[0]-a[0], dy = b[1]-a[1], l = Math.hypot(dx,dy);
    const over = (rand()>.5 ? 1 : -1)*(3+rand()*25), rise = (rand()-.5)*.5*l;
    return [a,[a[0]+(over*dx-rise*dy)/l,a[1]+(over*dy+rise*dx)/l]];
  }).map(p => p.map(n => Math.round(n*1e4)/1e4));
  const area = points.reduce((sum,[x,y],i) => { const [u,v] = points[(i+1)%points.length]; return sum+x*v-u*y; },0);
  return area<0 ? points.reverse() : points;
}

test('the V floor equals the stock offset at the requested radius on seeded near reversals', t => {
  // Only the floor is under test: skip the medial graph, which the bundle
  // refuses for most self-crossing rings, and stop once the floor is known.
  const v = seam([['  const components = groups.map(build);','  const components = groups.map(() => []);'],
    ["      fail('stroke-narrower-than-tip', 'A filled contour produces no cut below stock top');",''],
    ['  let flatPocket;','  if (cbFloor(outlines,floorRadius,floor)) return { carved: {} };\n  let flatPocket;']]);
  const rand = random(0x51F321);
  let floors=0, empty=0, reentrant=0;
  global.cbFloor = (outlines,radius,floor) => {
    assert.deepEqual(floor,base.stockFloor(outlines,radius));
    if (!floor.length) empty++;
    else { floors++; if ([.9,.5,.1].some(k => !base.stockFloor(outlines,radius*k).length)) reentrant++; }
    return true;
  };
  t.after(() => { delete global.cbFloor; });
  const run = (points,radius) => v.vCarveJob([ring(points)],pointed(radius));
  for (const {points,radius} of REENTRANT) run(points,radius);
  for (let trial=0;trial<3000;trial++) run(reversalRing(rand,trial),[.02,.05,.125,.5,2][trial%5]);
  const counts = `${floors} floors (${reentrant} empty at a smaller radius), ${empty} empty`;
  assert.ok(floors>1000 && empty>500 && reentrant>10,counts);
  t.diagnostic(counts);
});

test('three translated notch glyphs share one final coverage tree', t => {
  const v = seam([['  if (repaired) {','  if (repaired) {\n    proving = true;'],
    ['function coneTree(lines, tan) {','function coneTree(lines, tan) {\n  if (proving) builds.push(lines.length);']],
  '\nlet proving = false; const builds = []; module.exports.builds = builds;');
  const glyph = require('./fixtures/vcarve-notch-glyph.json').contours[0];
  const outlines = [0,20,40].map(dx => ring(glyph.map(([x,y]) => [x+dx,y])));
  const job = v.vCarveJob(outlines,{...options,depthLimitMm:3,passDepthMm:3});
  assert.equal(job.coverageRetry,undefined);
  assert.equal(v.builds.length,1,`${v.builds.length} trees over ${v.builds.join('+')} segments`);
  t.diagnostic(`one tree over ${v.builds[0]} segments`);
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
  const compared = {proofs:0,uncovered:0,floors:0,empty:0};
  global.cbCompare = {
    proof(actual,args) {
      const [rings,lines,tan,gap=.02,witness,tree] = args;
      const expected = witness && {}, answer = base.medialCovers(rings,lines,tan,gap,expected);
      assert.equal(actual(rings,lines,tan,gap,witness,tree),answer);
      assert.deepEqual(witness,expected);
      compared.proofs++; if (!answer) compared.uncovered++;
      return answer;
    },
    floor(outlines,radius,floor) {
      assert.deepEqual(floor,base.stockFloor(outlines,radius));
      if (floor.length) compared.floors++; else compared.empty++;
    }
  };
  t.after(() => { delete global.cbCompare; });
  const v = seam([
    ['function medialCovers(','function medialCovers(...args) { return cbCompare.proof(provedCovers,args); }\nfunction provedCovers('],
    ['  if (repaired) {','  if (true) {'],
    ['  let flatPocket;','  cbCompare.floor(outlines,floorRadius,floor);\n  let flatPocket;']]);
  const layers = fixtureLayers();
  let refusals=0;
  for (const {label,geometry,opts} of layers) {
    await t.test(label,() => {
      try { v.vCarveJob(geometry,opts); }
      catch (e) { if (!e.code || e.code==='ERR_ASSERTION') throw e; refusals++; }
    });
    await yieldTurn();
  }
  assert.ok(compared.proofs>30 && compared.uncovered>0 && compared.floors>0 && compared.empty>0,JSON.stringify(compared));
  t.diagnostic(`${layers.length} distinct V layers (${refusals} refused): ${JSON.stringify(compared)}`);
});
