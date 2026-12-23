// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const h = require('./support/bowl-data');
const { runDesign } = require('../src/job');
const box = (x,y,w,h) => ({closed:true, points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]});
const move = (g,x) => ({...g, points:g.points.map(([a,b])=>[+(a+x).toFixed(4),b])});
async function run(t, change) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ava-clearance-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const doc = h.designFor(h.rounded(30,30,8), {depthMm:6});
  const materials = {maple:{feed:500,plunge:100,stepdownMm:1,stepover:0.3}};
  const tools = [h.bowlTool(), {id:'ava-v',kind:'v',angleDeg:60,diameterMm:12.7,tipDiameterMm:0,cutLengthMm:25,materials,
    model:{id:'ava-v',version:'1',source:'Synthetic Ava drawing'}}];
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures,'profile-test.json')));
  profile.minWebMm = 3;
  change(doc,tools,profile);
  for (const [name,value] of Object.entries({design:doc,tools,profile})) fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(value));
  const result = await runDesign({designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json'),outDir:path.join(root,'out')});
  if (!result.ok) { assert.deepEqual(result.files,[]); assert.deepEqual(result.toolpaths,[]); assert.ok(!fs.readdirSync(path.join(root,'out',doc.id.slice(0,8))).some(n=>n.endsWith('.nc'))); }
  require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, doc, tools);
  return result;
}
const child = d => d.layers.push({id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},startDepthMm:6,floorLayerId:'bowl',geometry:[box(-3,-4,2,8)]});
const refused = (r,code) => assert.ok(!r.ok && r.checks.some(c=>c.code===code),JSON.stringify(r.checks));
test('floor V beyond 2 mm flutes requires installed geometry',async t=>{
  refused(await run(t,(d,tools)=>{child(d);tools[1].cutLengthMm=2;}),'tool-geometry-incomplete');
});
for (const missing of [false,true]) test('floor V holder: 40 mm diameter at height 7.2 hits wall; missing='+missing,async t=>{
  refused(await run(t,(d,tools)=>{child(d); tools[1].cutLengthMm=7;
    if (!missing) tools[1].envelope={shank:{diameterMm:3,bottomMm:7,topMm:7.2},holder:{diameterMm:40,bottomMm:7.2,topMm:30}};
  }),missing?'tool-geometry-incomplete':'tool-envelope-collision');
});
for (const gap of [2,5]) test('bowl dividers: wall gap '+gap+' mm, centre gap '+(30+gap)+' mm',async t=>{
 const r=await run(t,d=>{d.layers[0].geometry=[move(h.rounded(30,30,8),-16)]; d.layers.push({...structuredClone(d.layers[0]),id:'other',geometry:[move(h.rounded(30,30,8),14+gap)]});});
 if(gap===2) refused(r,'edge-web-too-thin'); else assert.equal(r.ok,true,JSON.stringify(r.checks));
});
for(const rim of [2,5]) test('bowl outside rim '+rim+' mm (tip centre inset adds 6.35)',async t=>{
 const r=await run(t,d=>d.layers[0].geometry=[move(h.rounded(30,30,8),59.5-15-rim)]);
 if(rim===2) refused(r,'edge-web-too-thin');else assert.equal(r.ok,true,JSON.stringify(r.checks));
});
test('two removals need maker policy',async t=>refused(await run(t,(d,tools,p)=>{child(d);delete p.minWebMm;}),'clearance-policy-missing'));
for (const gap of [2,5]) test('surface V swept edge gap '+gap+'; centreline gap '+(gap+1)+' >= 3, centreline alone passes',async t=>{
 const r=await run(t,d=>{
 // Use bowl wall x=15 and V boundary x=15+gap; V centre x=16+gap.
 d.layers=[{id:'bowl',operation:'bowl-pocket',tool:{kind:'bowl',diameterMm:12.7,cornerRadiusMm:3.175},depthMm:6,geometry:[h.rounded(30,30,8)]},
 {id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(15+gap,-4,2,8)]}];});
 if(gap===2) refused(r,'edge-web-too-thin');else assert.equal(r.ok,true,JSON.stringify(r.checks));
});
for(const kind of ['bowl','v','engrave']) for(const gap of [2,3.5]) test(kind+' roundover band: contour gap '+(gap+4)+' minus R4 = web '+gap,async t=>{
 const r=await run(t,(d,tools,p)=>{
 const tool=require('./support/cutter-data').cutter('roundover');
 tool.tipDiameterMm=0;tool.datum.tipBelowDatumMm=0;tools.push(tool);
 p.jig.xyWindowMm={minX:-80,maxX:80,minY:-80,maxY:80};
 webTools(tools);p.fixtures.push({id:'ava-jig',verified:true});
 d.blank={shape:'outline',outline:box(-59.5,-59.5,119,119),thicknessMm:25.4,material:'maple',origin:'center'};
 d.layers=kind==='bowl' ? [{...d.layers[0],geometry:[move(h.rounded(30,30,8),59.5-4-gap-15)]}] : kind==='engrave' ? [{id:'groove',operation:'engrave',tool:flat,depthMm:1,geometry:line(59.5-4-gap-1)}] :
 [{id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(59.5-4-gap-2,-4,2,8)]}];
 d.layers.push({id:'edge',operation:'edge-roundover',tool:{kind:'roundover',radiusMm:4,tipDiameterMm:0,datum:{kind:'radius-bottom',tipBelowDatumMm:0}},retainedSide:'inside',geometry:[d.blank.outline]});
 d.holding={mode:'precut-jig',fixtureRequirement:'ava-jig',edgeLayerId:'edge'};
 });
 if(gap===2) refused(r,'edge-web-too-thin');else assert.equal(r.ok,true,JSON.stringify(r.checks));
 if(kind==='engrave' && gap===2) assert.ok(r.checks.some(c=>c.code==='edge-web-too-thin' && c.message.includes('groove') && c.message.includes('edge')));
});
test('profile minWebMm rejects zero, negatives, strings and nonfinite numbers',()=>{
 const {validateProfile}=require('../src/profile');
 const p=JSON.parse(fs.readFileSync(path.join(h.fixtures,'profile-test.json')));
 for(const value of [0,-1,'3',Infinity,NaN]) assert.throws(()=>validateProfile({...p,minWebMm:value}),/minWebMm/);
});
for(const source of ['document','maker']) test(source+' web minimum 16 exceeds floor-child wall gap (at most 12 mm)',async t=>{
 refused(await run(t,(d,tools,p)=>{child(d);if(source==='document')d.limits={minWebMm:16};else p.minWebMm=16;}),'edge-web-too-thin');
});
test('floor V with complete slender installed envelope and 7 mm flutes publishes',async t=>{
 const r=await run(t,(d,tools)=>{child(d);tools[1].cutLengthMm=7;tools[1].envelope={shank:{diameterMm:3,bottomMm:7,topMm:30},holder:{diameterMm:30,bottomMm:30,topMm:45}};});
 assert.equal(r.ok,true,JSON.stringify(r.checks));
});

// All coordinates and tools below are synthetic Ava fixtures. The small flat
// and drill radii are 1 mm: a 3.8/3 mm centre gap leaves only 2.8/2 mm.
function webTools(tools) {
  for (const kind of ['flat','drill']) tools.push({id:'ava-'+kind,kind,diameterMm:2,cutLengthMm:25,
    materials:{maple:{feed:500,plunge:100,stepdownMm:1,stepover:0.3}},
    model:{id:'ava-'+kind,version:'1',source:'Synthetic Ava drawing'}});
}
const flat = {kind:'flat',diameterMm:2};
const drill = {kind:'drill',diameterMm:2};
const line = x => [{closed:false,points:[[x,-4],[x,4]]}];
const webCases = {
  engraving: (d,gap) => { d.layers.push({id:'groove',operation:'engrave',tool:flat,depthMm:1,geometry:line(15+gap+1)}); },
  drill: (d,gap) => { d.layers=[{id:'pocket',operation:'pocket',tool:flat,depthMm:2,geometry:[box(-15,-15,30,30)]},
    {id:'hole',operation:'drill',tool:drill,depthMm:2,geometry:[[15+gap+1,0]]}]; },
  blind: (d,gap) => { d.layers=[{id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(-2,-4,2,8)]},
    {id:'blind',operation:'profile',side:'inside',tool:flat,depthMm:2,geometry:[box(gap,-4,8,8)]}]; },
};
for (const [kind,change] of Object.entries(webCases)) for (const gap of [kind==='engraving'?2.8:2,3.5]) {
  test('all removals: '+kind+' swept gap '+gap+' mm',async t=>{
    const r=await run(t,(d,tools)=>{webTools(tools);change(d,gap);});
    if(gap<3) {
      refused(r,'edge-web-too-thin');
      const [a,b]=kind==='engraving'?['bowl','groove']:kind==='drill'?['pocket','hole']:['name','blind'];
      const check=r.checks.find(c=>c.code==='edge-web-too-thin' && c.message.includes(a) && c.message.includes(b));
      assert.ok(check,JSON.stringify(r.checks));
      const measured=Number(/measured web ([\d.]+) mm/.exec(check.message)[1]);
      assert.ok(Math.abs(measured-gap)<0.01,check.message);
    } else assert.equal(r.ok,true,JSON.stringify(r.checks));
  });
}
for(const kind of ['engrave','drill','blind']) for(const gap of [2,3.5]) test(kind+' outside swept rim '+gap,async t=>{
  const r=await run(t,(d,tools)=>{
    webTools(tools);
    const x=59.5-gap;
    d.layers=[kind==='engrave'?{id:'groove',operation:'engrave',tool:flat,depthMm:1,geometry:line(x-1)}:
      kind==='drill'?{id:'hole',operation:'drill',tool:drill,depthMm:2,geometry:[[x-1,0]]}:
      {id:'profile',operation:'profile',side:'inside',tool:flat,depthMm:2,geometry:[box(x-8,-4,8,8)]}];
  });
  if(gap<3) refused(r,'edge-web-too-thin');else assert.equal(r.ok,true,JSON.stringify(r.checks));
});
for(const kind of ['engrave','drill','profile','v-carve','pocket']) for(const gap of [0,-0.5]) test(kind+' touching/overlapping flat pocket gap '+gap,async t=>{
  const r=await run(t,(d,tools)=>{
    webTools(tools);
    d.layers=[{id:'pocket',operation:'pocket',tool:flat,depthMm:2,geometry:[box(-15,-15,30,30)]},
      kind==='engrave'?{id:'other',operation:kind,tool:flat,depthMm:1,geometry:line(16+gap)}:
      kind==='drill'?{id:'other',operation:kind,tool:drill,depthMm:2,geometry:[[16+gap,0]]}:
      kind==='v-carve'?{id:'other',operation:kind,tool:{kind:'v',angleDeg:60},geometry:[box(15+gap,-4,2,8)]}:
      {id:'other',operation:kind,tool:flat,depthMm:2,...(kind==='profile'?{side:'inside'}:{}),geometry:[box(15+gap,-4,8,8)]}];
  });
  if (gap===0 || kind==='v-carve') refused(r,'edge-web-too-thin');
  else assert.equal(r.ok,true,JSON.stringify(r.checks));
});
test('same-layer label components less than minWebMm apart publish',async t=>{
  const r=await run(t,d=>{d.layers=[{id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(-3,-4,2,8),box(0,-4,2,8)]}];});
  assert.equal(r.ok,true,JSON.stringify(r.checks));
});

// Inside through profiles cannot reach generation at this base: CB-HOLD1's
// holding admission is still closed. Keep that safety gate while it is parked.
test('inside through profile still requires holding admission',async t=>{
  refused(await run(t,(d,tools)=>{webTools(tools);d.layers.push({id:'inside',operation:'profile',side:'inside',through:true,tool:flat,geometry:[box(17,-4,8,8)]});}),'holding-required');
});

for(const overlap of [0,0.0001]) test('r15 bowls touching/sliver overlap '+overlap+' refuse a zero web',async t=>{
 const r=await run(t,d=>{
   d.layers[0].geometry=[move(h.circle(15),-15)];
   d.layers.push({...structuredClone(d.layers[0]),id:'other',geometry:[move(h.circle(15),15-overlap)]});
 });
 refused(r,'edge-web-too-thin');
});
test('substantively overlapping pockets publish as one shape',async t=>{
 const r=await run(t,(d,tools)=>{
   webTools(tools);
   d.layers=[{id:'left',operation:'pocket',tool:flat,depthMm:2,geometry:[box(-15,-15,20,30)]},
     {id:'right',operation:'pocket',tool:flat,depthMm:2,geometry:[box(0,-15,20,30)]}];
 });
 assert.equal(r.ok,true,JSON.stringify(r.checks));
});
// A long shared strip survives erosion iff its width exceeds twice the
// document tolerance. The maker's web minimum does not set this threshold.
for (const tolerance of [0.01,0.02]) for (const overlap of [0.015,0.03,0.05])
test('pocket overlap '+overlap+' with geometry tolerance '+tolerance,async t=>{
 const r=await run(t,(d,tools)=>{
   webTools(tools); d.geometryToleranceMm=tolerance;
   d.layers=[{id:'left',operation:'pocket',tool:flat,depthMm:2,geometry:[box(-15,-15,15,30)]},
     {id:'right',operation:'pocket',tool:flat,depthMm:2,geometry:[box(-overlap,-15,15,30)]}];
 });
 if (overlap>2*tolerance) assert.equal(r.ok,true,JSON.stringify(r.checks));
 else refused(r,'edge-web-too-thin');
});
test('floor V colliding holder refuses solely for envelope collision',async t=>{
 const r=await run(t,(d,tools)=>{child(d);tools[1].cutLengthMm=7;
 tools[1].envelope={shank:{diameterMm:3,bottomMm:7,topMm:7.2},holder:{diameterMm:40,bottomMm:7.2,topMm:30}};});
 assert.equal(r.ok,false);
 assert.deepEqual([...new Set(r.checks.filter(c=>c.severity==='error').map(c=>c.code))],['tool-envelope-collision']);
});

for (const kind of ['corner', 'fin']) test('REVIEW-07 swept '+kind+' refuses with layer and depth',async t=>{
 const r=await run(t,(d,tools)=>{
   webTools(tools);
   d.layers=kind==='corner' ?
     [{id:'pocket',operation:'pocket',tool:flat,depthMm:3,geometry:[box(-15,-15,15,15)]},
      {id:'corner',operation:'pocket',tool:flat,depthMm:3,geometry:[box(-0.05,-0.05,15,15)]}] :
     [{id:'pocket',operation:'pocket',tool:flat,depthMm:3,geometry:[box(-20,-15,20,30)]},
      {id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(-0.05,-10,2,20)]}];
 });
 refused(r,'edge-web-too-thin');
 assert.ok(r.checks.some(c=>c.code==='edge-web-too-thin' && c.message.includes('pocket') && c.message.includes(kind==='corner'?'corner':'name') && c.message.includes('depth')));
});
test('REVIEW-07 thin V wholly inside pocket is one removal',async t=>{
 const r=await run(t,(d,tools)=>{webTools(tools);d.layers=[
 {id:'pocket',operation:'pocket',tool:flat,depthMm:3,geometry:[box(-15,-15,30,30)]},
 {id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(-0.015,-4,0.03,8)]}];});
 assert.equal(r.ok,true,JSON.stringify(r.checks));
});

for (const location of ['wall','centre','bowl']) test('Ava 36 mm short-stick-out nut: '+location,async t=>{
 const r=await run(t,(d,tools)=>{
   const materials={maple:{feed:500,plunge:100,stepdownMm:3,stepover:.4}};
   tools.push({id:'ava-floor',kind:'flat',diameterMm:6.35,cutLengthMm:25,materials,
     model:{id:'ava-floor',version:'1',source:'Synthetic Ava drawing'}});
   Object.assign(tools[1],{angleDeg:90,cutLengthMm:6,
     envelope:{shank:{diameterMm:6.35,bottomMm:6,topMm:12.5},holder:{diameterMm:36,bottomMm:12.5,topMm:35}}});
   delete tools[1].usableReachMm;
   d.layers=[location==='bowl'?{...d.layers[0],depthMm:12.7}:
     {id:'bowl',operation:'pocket',tool:{kind:'flat',diameterMm:6.35},depthMm:12.7,geometry:[box(-30,-30,60,60)]},
     {id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:90},startDepthMm:12.7,floorLayerId:'bowl',geometry:[box(location==='wall'?14:-1,-4,2,8)]}];
 });
 if(location==='centre')assert.equal(r.ok,true,JSON.stringify(r.checks));
 else {refused(r,'tool-envelope-collision');if(location==='wall')assert.ok(r.checks.some(c=>c.code==='tool-envelope-collision' && c.message.startsWith('Tool ava-v non-cutting envelope hits surviving stock at depth ')));}
});
