// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readDesign } = require('../src/design');
const { runHolding } = require('./support/holding-data');
const { rounded } = require('./support/bowl-data');
const { circle, rect, cut, design } = require('./support/through-review-data');
const { segments, raster } = require('./support/emitted-flat-oracle');
const { minDistanceToPolygon } = require('./helpers');
const D = 6.35;
const auto = (widthMm = 6, minPartWidthMm = 12.7) => ({ placement:'auto', widthMm, heightMm:2, minPartWidthMm });
const docFor = (shape = rounded(100,60,3), tabs = auto()) => {
  const d = design([cut('Ava',shape,'outside',tabs)]);
  d.blank.widthMm = d.blank.heightMm = 160;
  return d;
};
const run = (t,d) => runHolding(t,d);
function publishes(o) { assert.equal(o.result.ok,true,JSON.stringify(o.result.checks)); }
function refuses(o,code,layer = 'Ava') {
  assert.equal(o.result.ok,false,JSON.stringify(o.result.checks));
  assert.ok(o.result.checks.some(c => c.code === code && c.layer === layer),JSON.stringify(o.result.checks));
  assert.deepEqual(fs.readdirSync(o.dir),['result.json']);
}
// Read only NC text. Merge adjacent constant-Z travel into complete lifts.
function lifts(o, top = -6) {
  const cuts=segments(o.programs),bottom=Math.min(...cuts.flatMap(([a,b])=>[a[2],b[2]]));
  const out = []; let span,final=false;
  for (const [a,b] of cuts) {
    if(a[2]>=0 && b[2]<0) final=false;
    if(b[2]===bottom)final=true;
    if (final && a[2] === top && b[2] === top && Math.hypot(b[0]-a[0],b[1]-a[1]) > 0) {
      if (!span) { span = [a]; out.push(span); } span.push(b);
    } else span = undefined;
  }
  return out;
}
function assertRetained(d,o,points = [[0,0]]) {
  const actual = raster(d,o.programs,D,0.4);
  for (const p of points) assert.equal(actual.at(...p),actual.at(-76,0),'NC material must connect to stock');
  assert.ok(o.result.freedRegions.every(r => r.heldBy));
}

test('placement contract admits auto and fixed only in 0.2, with no hidden width default', () => {
  for (const tabs of [auto(),{...auto(),placement:'fixed',at:[[0,30],[0,-30]]}]) {
    assert.deepEqual(readDesign(JSON.stringify(docFor(undefined,tabs))).checks,[]);
  }
  for (const change of [d => { d.version='0.1'; },d => { d.layers[0].tabs.spacingMm=30; },
    d => { delete d.layers[0].tabs.minPartWidthMm; },d => { d.layers[0].tabs.minPartWidthMm=0; },
    d => { d.layers[0].tabs.at=[]; },d => { d.layers[0].tabs.placement='manual'; },
    d => { d.layers[0].tabs={...auto(),placement:'fixed'}; },
    d => { d.layers[0].tabs={...auto(),placement:'fixed',at:[[0,'x']]}; }]) {
    const d=docFor(); change(d);
    assert.ok(readDesign(JSON.stringify(d)).checks.some(c => c.code === 'field-invalid'));
  }
});
test('100 x 60 rounded rectangle: every emitted lift is straight and clear of corner arcs',async t => {
  const d=docFor(), o=await run(t,d); publishes(o);
  assert.ok(o.result.tabs.length >= 2); assert.ok(o.result.tabs.every(p => p.sound && p.source === 'auto'));
  const spans=lifts(o); assert.equal(spans.length,o.result.tabs.length);
  for (const span of spans) {
    const [a,b]=[span[0],span.at(-1)];
    assert.ok(Math.abs(a[0]-b[0]) < 0.001 || Math.abs(a[1]-b[1]) < 0.001);
    // Recover the physical bridge by removing one cutter radius from either
    // end of the raised travel. The bridge has D of corner clearance.
    if (Math.abs(a[1]-b[1]) < 0.001) assert.ok(Math.max(...span.map(p=>Math.abs(p[0])))-D/2 < 47-D+0.001);
    else assert.ok(Math.max(...span.map(p=>Math.abs(p[1])))-D/2 < 27-D+0.001);
  }
  assertRetained(d,o);
});
test('serif hairline is excluded while the wide stems retain the letter',async t => {
  const shape={closed:true,points:[[-40,-35],[-15,-35],[-15,-2],[15,-2],[15,-35],[40,-35],
    [40,35],[15,35],[15,2],[-15,2],[-15,35],[-40,35]]};
  const d=docFor(shape),o=await run(t,d); publishes(o);
  assert.ok(o.result.tabs.length >= 2);
  for (const span of lifts(o)) for(let i=1;i<span.length;i++) {
    const segment=[span[i-1],span[i]].map(([x,y])=>({x,y}));
    assert.ok(minDistanceToPolygon([segment],rect(-15,-2,30,4).points) >= D/2-0.001,'lift touches the 4 mm hairline');
  }
  assertRetained(d,o,[[-27,0],[27,0]]);
});
test('100 mm circle uses the outline count and middle half shares in emitted NC',async t => {
  const shape=circle(50,360),d=docFor(shape),o=await run(t,d); publishes(o);
  const L=shape.points.reduce((s,p,i)=>s+Math.hypot(p[0]-shape.points[(i+1)%360][0],p[1]-shape.points[(i+1)%360][1]),0);
  const N=Math.max(3,Math.ceil(L/Math.max(40,8*D)));
  assert.equal(o.result.tabs.length,N); assert.equal(lifts(o).length,N);
  // Quantised vertices make a few edges slightly longer; derive the anchor
  // from the document, independently of the planner and worker output.
  const lengths=shape.points.map((p,i)=>Math.hypot(p[0]-shape.points[(i+1)%360][0],p[1]-shape.points[(i+1)%360][1]));
  const longest=lengths.indexOf(Math.max(...lengths));
  const anchor=lengths.slice(0,longest).reduce((s,n)=>s+n,0)+lengths[longest]/2;
  for (const [i,p] of o.result.tabs.entries()) {
    let s=Math.atan2(p.at[1],p.at[0])*50; if(s<0)s+=L;
    const ideal=(anchor+i*L/N)%L;
    const distance=Math.min(Math.abs(s-ideal),L-Math.abs(s-ideal));
    assert.ok(distance <= L/N/4+0.1,`${s} outside share ${i}`);
  }
  assertRetained(d,o);
});
for (const r of [14,7.5]) test(`round O with r${r} counter`,async t => {
  const d=docFor(); d.layers=[cut('outline',circle(35,180),'outside',auto()),
    cut('counter',circle(r,180),'inside',auto())];
  const o=await run(t,d);
  if (r === 7.5) {
    refuses(o,'tab-place-unsound','counter');
    assert.ok(o.result.tabs.some(p => p.layer === 'counter' && !p.sound && p.why));
    const c=o.result.checks.find(c => c.code === 'tab-place-unsound');
    assert.ok(c.at && /counter/.test(c.message));
  } else { publishes(o); assertRetained(d,o); assert.ok(lifts(o).length >= 4); }
});
test('block O: cutter clears the counter, so it gets no tabs',async t => {
  const d=docFor(); d.layers=[cut('letter',rect(-13,-20,26,40),'outside',auto(6,6.35)),
    cut('counter',rect(-6,-13,12,26),'inside',auto(6,6.35))];
  const o=await run(t,d); publishes(o);
  // §2 asks for three shares here. Its historic legacy count was four.
  assert.equal(o.result.tabs.filter(p => p.layer === 'letter').length,3);
  assert.equal(o.result.tabs.filter(p => p.layer === 'counter').length,0);
  assert.equal(lifts(o).length,3); assertRetained(d,o,[[10,0]]);
});
function star() { return {closed:true,points:Array.from({length:10},(_,i)=>{
  const a=i*Math.PI/5, r=i%2 ? 5.5 : 12.5;
  return [+(r*Math.cos(a)).toFixed(4),+(r*Math.sin(a)).toFixed(4)];
})}; }
test('25 mm star auto refuses with best candidates; accepting the same points warns and cuts them',async t => {
  const d=docFor(star(),auto(3)),o=await run(t,d); refuses(o,'tab-place-unsound');
  assert.ok(o.result.tabs.length >= 2 && o.result.tabs.every(p => !p.sound));
  d.layers[0].tabs={...auto(3),placement:'fixed',at:o.result.tabs.map(p=>p.at)};
  const accepted=await run(t,d); publishes(accepted);
  assert.ok(accepted.result.checks.some(c=>c.code==='tab-place-unsound' && c.severity==='warning'));
  assert.equal(lifts(accepted).length,o.result.tabs.length); assertRetained(d,accepted);
});
test('fixed snaps, cuts within 0.05 mm and survives rotated/reversed outline starts',async t => {
  const fixed={...auto(),placement:'fixed',at:[[0,30.2],[0,-30.2]]};
  const shape=rect(-50,-30,100,60),expected=[[0,30],[0,-30]];
  const vm=require('node:vm'),original=vm.runInContext;let reverse=false;
  t.mock.method(vm,'runInContext',function(source,context,options){
    const result=original.call(this,source,context,options);
    if(options?.filename.endsWith('/toolpathworker.js') && reverse) {
      const draw=context.drawClipperPathsWithTool;
      context.drawClipperPathsWithTool=function(...args){
        const output=draw.apply(this,args);
        output.lines.traverse(o=>{if(o.type==='Line')o.geometry.vertices.reverse();});
        return output;
      };
    }
    return result;
  });
  for (reverse of [false,true]) for (const start of [0,1,2,3]) {
    const points=shape.points.slice(start).concat(shape.points.slice(0,start));
    const d=docFor({...shape,points},fixed),o=await run(t,d); publishes(o);
    assert.deepEqual(o.result.tabs.map(p=>p.at),expected);
    const spans=lifts(o); assert.equal(spans.length,2);
    for (const p of expected) assert.ok(spans.some(span=>{
      const a=span[0],b=span.at(-1);return Math.abs((a[0]+b[0])/2-p[0]) < 0.05 &&
        Math.abs((a[1]+b[1])/2-p[1]-Math.sign(p[1])*D/2) < 0.05;
    }));
    // Every plunge below tab top occurs away from the lifted footprint.
    for (const [a,b] of segments(o.programs)) if(b[2]<-6 && a[0]===b[0] && a[1]===b[1])
      assert.ok(!expected.some(p=>Math.abs(b[0]-p[0])<6 && Math.abs(b[1]-p[1])<4));
  }
});
for (const at of [[[0,31.5],[0,-30]],[[0,30],[5,30]],[[0,30],[10,30]]])
  test(`fixed refuses off-outline or overlapping/close points ${JSON.stringify(at)}`,async t=>{
    const o=await run(t,docFor(rect(-50,-30,100,60),{...auto(),placement:'fixed',at}));
    refuses(o,'field-invalid');
    assert.deepEqual(o.result.checks.find(c=>c.code==='field-invalid').at,at[0][1]===31.5?at[0]:at[1]);
  });
test('two placement runs are byte-identical including complete result and NC',async t => {
  const d=docFor(),a=await run(t,d),b=await run(t,d); publishes(a); publishes(b);
  assert.deepEqual(fs.readFileSync(path.join(a.dir,'result.json')),fs.readFileSync(path.join(b.dir,'result.json')));
  assert.deepEqual(a.programs,b.programs);
});

test('R2 checks the waste side as well as the product',async t => {
  const d=docFor(rect(-50,-30,100,60));d.blank.widthMm=119;d.blank.heightMm=79;
  const o=await run(t,d);refuses(o,'tab-place-unsound');
  assert.ok(o.result.tabs.length>=2 && o.result.tabs.every(p=>!p.sound && p.why==='thin'));
});
test('R3 avoids another cut below the tab top, proved on the emitted lifts',async t => {
  const d=docFor(circle(35,180));d.layers[0].side='inside';d.layers[0].tabs.heightMm=4;
  const pocket={id:'other',operation:'pocket',depthMm:5,tool:{kind:'flat',diameterMm:D},geometry:[rect(-12,-40,24,20)]};
  d.layers.push(pocket);
  const o=await run(t,d);publishes(o);
  assert.ok(o.result.tabs.every(p=>p.sound));
  const spans=lifts(o,-4);assert.ok(spans.length>=2);
  for(const span of spans)for(let i=1;i<span.length;i++) {
    const segment=[span[i-1],span[i]].map(([x,y])=>({x,y}));
    assert.ok(minDistanceToPolygon([segment],pocket.geometry[0].points)>=D/2-0.02);
  }
  assertRetained(d,o);
});
for(const at of [[],[[0,30]]])test(`fixed with ${at.length} points cannot hinge a freed contour`,async t => {
  const o=await run(t,docFor(rect(-50,-30,100,60),{...auto(),placement:'fixed',at}));
  refuses(o,'part-unretained');
  assert.ok(o.result.checks.find(c=>c.code==='part-unretained').at);
});
test('fixed leaves another freed contour without points unretained',async t=>{
  const d=docFor();d.layers=[cut('Ava',[rect(-48,-15,30,30),rect(18,-15,30,30)],'outside',
    {...auto(3,6.35),placement:'fixed',at:[[-33,-15],[-33,15]]})];
  refuses(await run(t,d),'part-unretained');
});
test('one-layer outline and counter both receive lifts and retain the core',async t=>{
  const counter=circle(14,180);counter.points.reverse();
  const d=docFor([circle(35,180),counter]),o=await run(t,d);publishes(o);
  assert.ok(o.result.tabs.some(p=>Math.hypot(...p.at)<15));
  assert.ok(o.result.tabs.some(p=>Math.hypot(...p.at)>34));
  assertRetained(d,o);
});
test('fixed crossed tab warns while two surviving tabs still retain the counter',async t=>{
  const d=docFor(circle(35,180),{...auto(),heightMm:4,placement:'fixed',at:[[0,-35],[35,0],[-35,0]]});
  d.layers[0].side='inside';
  d.layers.push({id:'other',operation:'pocket',depthMm:5,tool:{kind:'flat',diameterMm:D},geometry:[rect(-12,-40,24,20)]});
  const o=await run(t,d);publishes(o);
  assert.ok(o.result.tabs.some(p=>!p.sound && p.why==='crossed'));
  assert.ok(o.result.checks.some(c=>c.code==='tab-place-unsound' && c.severity==='warning' && c.layer==='Ava' && c.at));
  assertRetained(d,o);
});
test('placement disables worker tabs and runs each profile once without widening',async t=>{
  const vm=require('node:vm'),original=vm.runInContext;let requests=0,completed=0;
  t.mock.method(vm,'runInContext',function(source,context,options){
    const value=original.call(this,source,context,options);
    if(options?.filename.endsWith('/toolpathworker.js')) {
      const proto=context.THREE.ObjectLoader.prototype,parse=proto.parse;
      proto.parse=function(...args){
        const object=parse.apply(this,args);
        if(object.userData.camOperation && !object.userData.inflated) {
          requests++;
          for(const key of ['camTabWidth','camTabSpace','camTabDepth'])assert.equal(object.userData[key],0);
        }
        return object;
      };
      const post=context.postMessage;
      context.postMessage=function(message){if(message.toolpath)completed++;return post.call(this,message);};
    }
    return value;
  });
  const o=await run(t,docFor(circle(35,180)));publishes(o);
  assert.ok(lifts(o).length>=2);assert.equal(requests,1);assert.equal(completed,1);
});
