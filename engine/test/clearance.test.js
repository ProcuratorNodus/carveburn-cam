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
  return result;
}
const child = d => d.layers.push({id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},startDepthMm:6,floorLayerId:'bowl',geometry:[box(-3,-4,2,8)]});
const refused = (r,code) => assert.ok(!r.ok && r.checks.some(c=>c.code===code),JSON.stringify(r.checks));
test('reach: start 6 + local 1.732 exceeds cutting length 2 (base publishes)',async t=>{
  refused(await run(t,(d,tools)=>{child(d);tools[1].cutLengthMm=2;}),'tool-reach-insufficient');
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
for(const kind of ['bowl','v']) for(const gap of [2,5]) test(kind+' roundover band: contour gap '+(gap+4)+' minus R4 = web '+gap,async t=>{
 const r=await run(t,d=>{
 d.blank={shape:'outline',outline:box(-59.5,-59.5,119,119),thicknessMm:25.4,material:'maple',origin:'center'};
 d.layers=kind==='bowl' ? [{...d.layers[0],geometry:[move(h.rounded(30,30,8),59.5-4-gap-15)]}] :
 [{id:'name',operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry:[box(59.5-4-gap-2,-4,2,8)]}];
 d.layers.push({id:'edge',operation:'edge-roundover',tool:{kind:'roundover',radiusMm:4,tipDiameterMm:0,datum:{kind:'radius-bottom',tipBelowDatumMm:0}},retainedSide:'inside',geometry:[d.blank.outline]});
 d.holding={mode:'precut-jig',fixtureRequirement:'ava-jig',edgeLayerId:'edge'};
 });
 if(gap===2) refused(r,'edge-web-too-thin');else assert.ok(!r.checks.some(c=>c.code==='edge-web-too-thin'),JSON.stringify(r.checks));
 // Edge programs are still explicitly disabled by CB-ROUND1/CB-HOLD1.
 assert.equal(r.ok,false);
});
test('profile minWebMm rejects zero, negatives, strings and nonfinite numbers',()=>{
 const {validateProfile}=require('../src/profile');
 const p=JSON.parse(fs.readFileSync(path.join(h.fixtures,'profile-test.json')));
 for(const value of [0,-1,'3',Infinity,NaN]) assert.throws(()=>validateProfile({...p,minWebMm:value}),/minWebMm/);
});
for(const source of ['document','maker']) test(source+' web minimum 16 exceeds floor-child wall gap (at most 12 mm)',async t=>{
 refused(await run(t,(d,tools,p)=>{child(d);if(source==='document')d.limits={minWebMm:16};else p.minWebMm=16;}),'edge-web-too-thin');
});
test('floor V with complete slender installed envelope and long flutes publishes',async t=>{
 const r=await run(t,(d,tools)=>{child(d);tools[1].envelope={shank:{diameterMm:3,bottomMm:25,topMm:30},holder:{diameterMm:30,bottomMm:30,topMm:45}};});
 assert.equal(r.ok,true,JSON.stringify(r.checks));
});
