// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const base = require('./support/vcarve-base.cjs');
const current = require('../src/vcarve');
const ava = require('./support/ava-retry');

const file = path.resolve(__dirname,'../src/vcarve.js');
// The same engine without the corner cuts, and without its retry as well.
const without = (...changes) => {
  const m = new Module(file,module); m.filename = file; m.paths = module.paths;
  let source = fs.readFileSync(file,'utf8');
  for (const [from,to] of changes) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,to);
  }
  m._compile(source,file);
  return m.exports;
};
const noCuts = ['  if (cuts.length) {','  if (false) {'];
const uncut = without(noCuts), firstOnly = without(noCuts,['RETRY_GROUPS = 64','RETRY_GROUPS = 0']);

const options = {angleDeg:60,bitDiameterMm:12.7,tipDiameterMm:0,cutLengthMm:17,stockThicknessMm:19,
  minFloorMm:0,depthLimitMm:3,passDepthMm:6.3,flatToolDiameterMm:3.175};
const deep = {...options,bitDiameterMm:50,cutLengthMm:40,stockThicknessMm:45,depthLimitMm:undefined};
const grid = points => points.map(p => p.map(n => Number(n.toFixed(4))));
const ring = points => ({closed:true,points:grid(points)});
const polygon = (sides,radius) => ring(Array.from({length:sides},(_,i) =>
  [radius*Math.cos(2*Math.PI*i/sides),radius*Math.sin(2*Math.PI*i/sides)]));
// A gable whose ridge has the given interior angle; every other corner is sharper.
const gable = angle => ring([[0,0],[20,0],[20,12],[10,12+10/Math.tan(angle*Math.PI/360)],[0,12]]);
const outcome = (v,shape,opts) => {
  try { return {value:v.vCarveJob(shape,opts)}; } catch (e) { return {code:e.code,message:e.message,at:e.at}; }
};

function edgeGap([x,y],[ax,ay],[bx,by]) {
  const dx = bx-ax, dy = by-ay;
  const t = Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy)));
  return Math.hypot(x-ax-t*dx,y-ay-t*dy);
}
function filled(rings,[x,y]) {
  let odd = false;
  for (const r of rings) r.forEach(([ax,ay],i) => {
    const [bx,by] = r[(i+1)%r.length];
    if ((ay>y)!==(by>y) && x<ax+(y-ay)*(bx-ax)/(by-ay)) odd = !odd;
  });
  return odd;
}
// The frozen proof on the published passes, then every pass walked in steps of
// 0.02 mm against the contours. Shares no code with the engine's clearance.
function judge(shape,{vPaths},opts = options) {
  const tan = Math.tan(opts.angleDeg*Math.PI/360), tip = opts.tipDiameterMm/2, witness = {};
  const rings = shape.map(o => o.points);
  const lines = vPaths.map(line => line.map(p => ({x:Number(p.x.toFixed(4)),y:Number(p.y.toFixed(4)),z:p.z})));
  const cones = lines.map(line => line.map(p => ({...p,z:p.z-tip/tan})));
  assert.ok(base.medialCovers(rings,tip ? cones.filter(l => l.some(p => p.z<-tip/tan)) : cones,tan,.02,witness),JSON.stringify(witness));
  const edges = rings.flatMap(r => r.map((a,i) => [a,r[(i+1)%r.length]]));
  for (const line of lines) for (let i=1;i<line.length;i++) {
    const a = line[i-1], b = line[i];
    if (a.z===0 && b.z===0) continue;
    const n = Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/.02));
    for (let k=0;k<=n;k++) {
      const [x,y,z] = ['x','y','z'].map(c => a[c]+(b[c]-a[c])*k/n);
      const clearance = Math.min(...edges.map(([u,v]) => edgeGap([x,y],u,v)));
      assert.ok(tip-z*tan<=clearance+.0007,`cone crosses the contour at ${x},${y},${z}`);
      assert.ok(clearance<=.001 || filled(rings,[x,y]),`centre outside the shape at ${x},${y}`);
    }
  }
}

test('the 11- and 12-gon that were refused publish on the first attempt', () => {
  for (const [sides,radius] of [[11,12],[12,12],[12,5]]) {
    const shape = [polygon(sides,radius)];
    assert.equal(outcome(uncut,shape,options).code,'vcarve-coverage-insufficient');
    const answer = current.vCarveJob(shape,options);
    assert.equal(answer.coverageRetry,undefined);
    judge(shape,answer);
  }
});

test('every regular polygon of 9 to 20 sides passes without finer sites', () => {
  for (let sides=9;sides<=20;sides++) for (const opts of [options,{...options,passDepthMm:1},deep]) {
    const shape = [polygon(sides,12)], answer = current.vCarveJob(shape,opts);
    assert.equal(answer.coverageRetry,undefined,`${sides} sides`);
    judge(shape,answer,opts);
  }
});

test('one shallow corner gets one cut, from the corner to the full depth', () => {
  for (const [angle,opts] of [[138,options],[140,options],[150,options],[150,{...options,angleDeg:90}],[150,{...options,tipDiameterMm:.05}]]) {
    const shape = [gable(angle)], [x,y] = shape[0].points[3];
    const answer = current.vCarveJob(shape,opts), before = base.vCarveJob(shape,opts);
    judge(shape,answer,opts);
    assert.deepEqual(answer.vPaths.slice(0,-1),before.vPaths);
    const cut = answer.vPaths.at(-1);
    assert.ok(Math.hypot(cut[0].x-x,cut[0].y-y)<=.03 && cut[0].z===0);
    assert.ok(Math.abs(cut.at(-1).z+3)<=.0002,`${cut.at(-1).z}`);
  }
});

test('a corner of 135 degrees or less keeps the bytes it had', () => {
  for (const shape of [[polygon(8,12)],[polygon(8,5)],[gable(135)],[gable(120)],[gable(137)]]) {
    assert.equal(JSON.stringify(current.vCarveJob(shape,options)),JSON.stringify(base.vCarveJob(shape,options)));
  }
});

test('a cut stops where the cone meets a hole, and never crosses it', () => {
  // The hole sits on the bisector of the ridge, closer than the full depth.
  const outer = gable(150), [x,y] = outer.points[3];
  for (const drop of [.5,1.2,2.5]) {
    const hole = ring([[x-.4,y-drop],[x+.4,y-drop],[x+.4,y-drop-.8],[x-.4,y-drop-.8]]);
    const shape = [outer,hole], answer = outcome(current,shape,options);
    assert.equal(answer.code,undefined,`${drop}: ${answer.message}`);
    judge(shape,answer.value);
  }
});

test('a shallow corner of the filled area on a hole is cut too', () => {
  // The notch of this hole is 210 degrees wide, so the wood in it is 150.
  const hole = ring([[-10,-5],[-10,5],[0,5-10*Math.tan(Math.PI/12)],[10,5],[10,-5]]);
  const shape = [ring([[-20,-15],[20,-15],[20,15],[-20,15]]),hole];
  assert.equal(outcome(firstOnly,shape,options).code,'vcarve-coverage-insufficient');
  const answer = current.vCarveJob(shape,options);
  assert.equal(answer.coverageRetry,undefined);
  judge(shape,answer);
});

test('the Ava contours that needed a retry, or were refused after it, need neither', () => {
  const fixture = require('./fixtures/ava-review-coverage.json').layers[0].geometry;
  for (const shape of [ava.covered,ava.uncovered,ava.uncovered.slice(1),fixture]) {
    for (const opts of [options,{...deep,depthLimitMm:12}]) {
      assert.equal(outcome(firstOnly,shape,opts).code,'vcarve-coverage-insufficient');
      const answer = current.vCarveJob(shape,opts);
      assert.equal(answer.coverageRetry,undefined);
      judge(shape,answer,opts);
    }
  }
});

test('irregular outlines of shallow corners publish inside their contour', () => {
  let seed = 0x415641, cut = 0;
  const rand = () => { seed = (Math.imul(seed,1664525)+1013904223)>>>0; return seed/2**32; };
  for (let trial=0;trial<20;trial++) {
    // Corners at random angles on an ellipse are convex and mostly shallow.
    const sides = 9+trial%10, rx = 5+8*rand(), ry = 5+8*rand();
    const shape = [ring(Array.from({length:sides},(_,i) => {
      const a = 2*Math.PI*(i+.6*rand())/sides; return [rx*Math.cos(a),ry*Math.sin(a)]; }))];
    const answer = outcome(current,shape,options);
    assert.equal(answer.code,undefined,`trial ${trial}: ${answer.message}`);
    judge(shape,answer.value);
    if (outcome(firstOnly,shape,options).code) cut++;
  }
  assert.ok(cut>0,'some of these were refused without the cuts');
});
