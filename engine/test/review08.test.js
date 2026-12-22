// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test=require('node:test'), assert=require('node:assert/strict');
const h=require('./support/bowl-data');
const {runHolding,holdingProfile}=require('./support/holding-data');
const {cutter}=require('./support/cutter-data');
const box=(x,y,w,h)=>({closed:true,points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]});
const mats={maple:{feed:500,plunge:100,stepdownMm:1,stepover:.4}};
const tools=()=>['flat','v'].map(kind=>({id:'ava-'+kind,kind,diameterMm:kind==='flat'?2:12.7,cutLengthMm:25,materials:mats,model:{id:'ava-'+kind,version:'1',source:'Synthetic Ava'},...(kind==='v'?{angleDeg:60,tipDiameterMm:0}:{})}));
const pocket=(depth=3)=>({id:'pocket',operation:'pocket',tool:{kind:'flat',diameterMm:2},depthMm:depth,geometry:[box(-20,-15,20,30)]});
const v=(id,...geometry)=>({id,operation:'v-carve',tool:{kind:'v',angleDeg:60},geometry});
const en=(id,points)=>({id,operation:'engrave',tool:{kind:'v',angleDeg:60},depthMm:.5,geometry:[{closed:false,points}]});
const jobs=[
 [pocket(),v('name',box(-6,-1,12,2))],
 [pocket(2),v('name',box(-6,-1,12,2))],
 [pocket(),v('name',box(-10,-1,6,2),box(5,-1,6,2))],
 [v('name',box(-6,-1,12,2)),v('other',box(-1,-6,2,12))],
 [en('a',[[-15,0],[15,0]]),en('b',[[0,-15],[0,15]])],
 [pocket(),en('name',[[-6,0],[6,0]])]
];
for(const [i,layers] of jobs.entries()) test('REVIEW-08 item 1 crossing/straddling '+i,async t=>{
 const doc=h.designFor(h.rounded(30,30,8));doc.layers=layers;
 const profile=holdingProfile();profile.minWebMm=3;
 const {result}=await runHolding(t,doc,tools(),profile);
 assert.equal(result.ok,true,JSON.stringify(result.checks));
});
test('REVIEW-08 item 2 flat pocket and V share nearest datum',async t=>{
 const doc=h.designFor(h.circle(30));doc.layers=[{...pocket(2.0003),geometry:[box(-30,-30,60,60)]},{...v('name',box(-10,-5,2,10)),startDepthMm:2.0003,floorLayerId:'pocket'}];
 const {result}=await runHolding(t,doc,tools());
 assert.equal(result.ok,true,JSON.stringify(result.checks));
 assert.equal(result.layers.find(l=>l.id==='name').startDepthMm,2.0003);
 const file=result.files.findIndex(f=>f.tool.kind==='v')+1;
 const z=result.toolpaths.filter(tp=>tp.file===file).flatMap(tp=>tp.moves.filter(m=>m.kind==='cut').flatMap(m=>m.points.map(p=>p[2])));
 assert.equal(Math.max(...z),-2.0003);
});
test('REVIEW-08 item 3 repaired Alfa Slab One Ava ring with flat V tip refuses',()=>{
 const {vCarveJob}=require('../src/vcarve');
 const doc=require('./fixtures/ava-review-flat-tip.json');
 assert.throws(()=>vCarveJob(doc.layers.find(l=>l.operation==='v-carve').geometry,{angleDeg:60,bitDiameterMm:12.7,tipDiameterMm:.2,cutLengthMm:12,stockThicknessMm:doc.blank.thicknessMm,minFloorMm:3,passDepthMm:1,flatToolDiameterMm:3.175}),e=>e.code==='vcarve-coverage-insufficient');
});
for(const extra of [0,.0001]) test('REVIEW-08 item 4 bowl writer-grid reach '+extra,async t=>{
 const doc=h.designFor(h.rounded(60,60,12),{depthMm:7.14375+extra});
 const tool=h.bowlTool();tool.cutLengthMm=tool.usableReachMm=7.14375;tool.envelope.shank.bottomMm=tool.cutLengthMm;
 const {result}=await runHolding(t,doc,[tool]);
 assert.equal(result.ok,extra===0,JSON.stringify(result.checks));
 if(extra) assert.ok(result.checks.some(c=>c.code==='tool-reach-insufficient'));
});
for(const extra of [0,.0001]) test('REVIEW-08 item 4 roundover writer-grid reach '+extra,async t=>{
 const geometry=h.rounded(56,40,8),doc=h.designFor(geometry);
 const rt={kind:'roundover',radiusMm:3.175,tipDiameterMm:2,datum:{kind:'radius-bottom',tipBelowDatumMm:.79375+extra}};
 doc.blank={shape:'outline',outline:geometry,thicknessMm:25,material:'maple',origin:'center'};
 doc.holding={mode:'precut-jig',fixtureRequirement:'synthetic-ava',edgeLayerId:'edge'};
 doc.layers=[{id:'edge',operation:'edge-roundover',retainedSide:'inside',tool:rt,geometry:[geometry]}];
 const tool={...cutter('roundover'),...rt,cutLengthMm:3.96875,usableReachMm:3.96875};tool.envelope.shank.bottomMm=tool.cutLengthMm;
 const {result}=await runHolding(t,doc,[tool]);assert.equal(result.ok,extra===0,JSON.stringify(result.checks));
 if(extra) assert.ok(result.checks.some(c=>c.code==='tool-reach-insufficient'));
});

for(const mode of ['parallel fin','unrelated close component']) test('REVIEW-08 item 1 retains '+mode,async t=>{
 const doc=h.designFor(h.rounded(30,30,8));
 doc.layers=[pocket(),mode==='parallel fin' ? v('name',box(-.05,-10,2,20)) :
   v('name',box(-10,-1,6,2),box(.5,-1,6,2))];
 const profile=holdingProfile();profile.minWebMm=3;
 const {result}=await runHolding(t,doc,tools(),profile);
 assert.equal(result.ok,false);
 assert.ok(result.checks.some(c=>c.code==='edge-web-too-thin' && c.message.includes('depth')));
});
