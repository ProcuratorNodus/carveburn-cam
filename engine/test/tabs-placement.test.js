// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readDesign } = require('../src/design');
const { runHolding } = require('./support/holding-data');
const { assertSameBytes, assertSameData } = require('./support/same-output');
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
const serif = () => ({closed:true,points:[[-40,-35],[-15,-35],[-15,-2],[15,-2],[15,-35],[40,-35],
  [40,35],[15,35],[15,2],[-15,2],[-15,35],[-40,35]]});
function assertSerifBridges(o, widthMm = 6) {
  let stems=0;
  for (const span of lifts(o)) {
    const a=span[0],b=span.at(-1),length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const ux=(b[0]-a[0])/length,uy=(b[1]-a[1])/length;
    for(const p of span) assert.ok(Math.abs((p[0]-a[0])*uy-(p[1]-a[1])*ux)<0.001,'serif lift must be straight');
    // Remove D/2 of raised travel at each end to recover the bridge length.
    const bridge=[[a[0]+ux*D/2,a[1]+uy*D/2],[b[0]-ux*D/2,b[1]-uy*D/2]];
    assert.ok(Math.abs(length-D-widthMm)<0.01,'bridge must retain the requested width');
    const middle=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    // The NC describes tool centres. Project the recovered bridge back onto
    // the nearest visible outline edge, removing the transverse bit radius.
    let nearest;
    const points=serif().points;
    for(const [i,p] of points.entries()) {
      const q=points[(i+1)%points.length],dx=q[0]-p[0],dy=q[1]-p[1];
      const t=Math.max(0,Math.min(1,((middle[0]-p[0])*dx+(middle[1]-p[1])*dy)/(dx*dx+dy*dy)));
      const at=[p[0]+t*dx,p[1]+t*dy],distance=Math.hypot(at[0]-middle[0],at[1]-middle[1]);
      if(!nearest || distance<nearest.distance)nearest={at,distance};
    }
    assert.ok(Math.abs(nearest.distance-D/2)<0.001);
    const physical=bridge.map(p=>({x:p[0]+nearest.at[0]-middle[0],y:p[1]+nearest.at[1]-middle[1]}));
    assert.ok(minDistanceToPolygon([physical],rect(-15,-2,30,4).points)>0.001,'bridge touches the 4 mm hairline');
    const centre={x:nearest.at[0],y:nearest.at[1]};
    assert.ok(minDistanceToPolygon([[centre,centre]],rect(-15,-2,30,4).points)>widthMm/2,'bridge centre needs half-width clearance from the hairline');
    if(physical.every(p=>Math.abs(p.x)>=15-0.001))stems++;
  }
  assert.ok(stems>=2,'at least two bridges must sit on stem edges');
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
  const d=docFor(serif()),o=await run(t,d); publishes(o);
  assert.ok(o.result.tabs.length >= 2);
  assertSerifBridges(o);
  assertRetained(d,o,[[-27,0],[27,0]]);
});
test('serif bridge assertion rejects the same hairline with minPartWidthMm 0.5',async t => {
  const o=await run(t,docFor(serif(),auto(6,0.5))); publishes(o);
  assert.ok(o.result.tabs.some(p=>Math.abs(p.at[0])<15 && Math.abs(Math.abs(p.at[1])-2)<0.001));
  assert.throws(()=>assertSerifBridges(o),/bridge touches the 4 mm hairline/);
});
test('auto warns with placed and asked counts and offers the empty share without cutting it',async t => {
  const shape={closed:true,points:[[-25,-12.5],[0,-12.5],[0,-4],[25,-4],[25,4],[0,4],[0,12.5],[-25,12.5]]};
  const d=docFor(shape),o=await run(t,d); publishes(o);
  const warning=o.result.checks.find(c=>c.code==='tab-place-unsound' && c.severity==='warning' && c.layer==='Ava');
  assert.ok(warning,JSON.stringify(o.result.checks));
  assert.match(warning.message,/Layer Ava: placed 2 of 3 asked tabs \(corner\)/);
  const offered=o.result.tabs.filter(p=>!p.sound);
  assert.equal(offered.length,1); assert.equal(offered[0].why,'corner');
  assert.deepEqual(warning.at,offered[0].at);
  assert.equal(o.result.tabs.filter(p=>p.sound).length,2);
  assert.equal(lifts(o).length,2,'the unsound suggestion must have no emitted lift');
  for(const span of lifts(o)) assert.ok(span.every(p=>p[0]<D/2),'no lift may be on the finger');
  assertRetained(d,o,[[-12,0]]);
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
  assertSameBytes(fs.readFileSync(path.join(a.dir,'result.json')),fs.readFileSync(path.join(b.dir,'result.json')),'result.json');
  assertSameData(a.programs,b.programs,'programs');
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
  const sound=o.result.tabs.filter(p=>p.sound),offered=o.result.tabs.filter(p=>!p.sound);
  assert.equal(sound.length,4);assert.equal(offered.length,1);assert.equal(offered[0].why,'crossed');
  assert.ok(o.result.checks.some(c=>c.code==='tab-place-unsound' && c.severity==='warning' &&
    c.layer==='Ava' && /placed 4 of 5 asked tabs \(crossed\)/.test(c.message)));
  const spans=lifts(o,-4);assert.equal(spans.length,sound.length,'only sound auto candidates may produce lifts');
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
test('fixed with two points and one crossed tab refuses a single surviving hinge',async t=>{
  const d=docFor(circle(35,180),{...auto(),heightMm:4,placement:'fixed',at:[[0,-35],[35,0]]});
  d.layers[0].side='inside';
  d.layers.push({id:'other',operation:'pocket',depthMm:5,tool:{kind:'flat',diameterMm:D},geometry:[rect(-12,-40,24,20)]});
  const o=await run(t,d); refuses(o,'part-unretained');
  const check=o.result.checks.find(c=>c.code==='part-unretained' && c.layer==='Ava');
  assert.match(check.message,/fewer than two surviving tabs.*crossed/); assert.ok(check.at);
});
test('verified fixture holds an auto contour with no sound tabs and emits no suggested lifts',async t=>{
  const d=docFor(star(),auto(3));
  d.holding={mode:'fixture',fixtureId:'synthetic-ava'};
  const o=await run(t,d); publishes(o);
  assert.deepEqual(o.result.holding,{mode:'fixture',fixtureRecordId:'synthetic-ava',verified:true});
  assert.ok(o.result.freedRegions.length>0 && o.result.freedRegions.every(r=>r.heldBy?.mode==='fixture'));
  assert.ok(o.result.tabs.length>=2 && o.result.tabs.every(p=>!p.sound));
  assert.equal(lifts(o).length,0);
  for(const change of [p=>{p.fixtures=[];},p=>{p.fixtures[0].verified=false;},p=>{p.fixtures[0].retainsAfterRelease=false;}]) {
    const profile=require('./support/holding-data').holdingProfile(); change(profile);
    const refused=await runHolding(t,d,undefined,profile);
    assert.equal(refused.result.ok,false);
    assert.ok(refused.result.checks.some(c=>c.code==='holding-unverified' && c.severity==='error'));
    assert.deepEqual(fs.readdirSync(refused.dir),['result.json']);
  }
});
test('verified fixture also holds the untabbed contour when another contour has sound auto tabs',async t=>{
  const small=star();small.points=small.points.map(([x,y])=>[+(x+30).toFixed(4),y]);
  const d=docFor([rect(-50,-15,30,30),small],auto(3));
  d.holding={mode:'fixture',fixtureId:'synthetic-ava'};
  const o=await run(t,d); publishes(o);
  assert.ok(o.result.tabs.some(p=>p.sound) && o.result.tabs.some(p=>!p.sound));
  assert.equal(lifts(o).length,o.result.tabs.filter(p=>p.sound).length);
  assert.equal(o.result.freedRegions.length,2);
  assert.ok(o.result.freedRegions.every(r=>r.heldBy?.mode==='fixture'));
});
test('a fully covered cutter loop refuses part-unretained naming its layer',async t=>{
  const d=docFor(circle(5.5,180),{...auto(3,0.5),placement:'fixed',at:[[5.5,0],[-5.5,0]]});
  d.layers[0].side='inside';
  const o=await run(t,d); refuses(o,'part-unretained');
  assert.match(o.result.checks.find(c=>c.code==='part-unretained').message,/complete cutter loop/);
});
test('legacy parity inputs are reproducible and include templates, spacing tabs and both channel skins',()=>{
  const cases=require('./support/tabs-legacy-inputs').legacyInputs();
  assert.ok(cases.length>=25);
  assert.ok(new Set(cases.map(c=>JSON.stringify(c.design))).size>=25);
  for(const {design:d,tools,profile} of cases) {
    assert.ok(tools.length && profile.verified);
    assert.ok(!d.layers.some(l=>l.tabs?.placement));
    assert.equal(d.source.inputs.name,'Ava');
  }
  for(const name of ['accept-arched-0.1','accept-monogram-0.1','accept-ring-0.1','accept-side-0.1',
    'compiled-sign-4x4','compiled-sign-5x5','compiled-sign-8x10',
    'v02_channel_skin','v02_channel_skin_small']) assert.ok(cases.some(c=>c.name===name),name);
  assert.ok(cases.filter(c=>c.design.layers.some(l=>l.tabs?.spacingMm)).length>=10);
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
