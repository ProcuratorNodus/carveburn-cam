// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test=require('node:test');
const assert=require('node:assert/strict');
const h=require('./support/bowl-data');
const {cutter}=require('./support/cutter-data');
const {holdingDesign,holdingTools,holdingProfile,runHolding}=require('./support/holding-data');
const box=(x,y,w,h)=>({closed:true,points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]});
test('REVIEW-07 fractional bowl shares nearest datum with its label',async t=>{
 const {labelled,run,vTool}=require('./support/floor-label');
 const doc=labelled(h.rounded(100,60,10),box(-3,-4,2,8),{depthMm:6.00006,depthLimitMm:1.2});
 doc.layers.reverse();
 const result=await run(t,doc,[h.bowlTool(),vTool()]);
 assert.equal(result.ok,true,JSON.stringify(result.checks));
 assert.equal(result.layers.find(l=>l.id==='label').startDepthMm,6.0001);
 const zs=result.toolpaths[0].moves.filter(m=>m.kind==='cut').flatMap(m=>m.points.map(p=>p[2]));
 assert.equal(Math.min(...zs),-6.0001);
});
for(const mode of ['precut-jig','channel-skin']) test('REVIEW-07 off-grid b '+mode,async t=>{
 const doc=holdingDesign(), tools=holdingTools();
 doc.layers[2].widthMm=12.35;
 doc.layers[3].tool.datum.tipBelowDatumMm=tools[1].datum.tipBelowDatumMm=0.79375;
 if(mode==='precut-jig') {
   const edge=doc.layers[3];
   doc.blank={shape:'outline',outline:structuredClone(edge.geometry[0]),thicknessMm:25,material:'maple',origin:'center'};
   doc.layers=[edge];doc.holding={mode,fixtureRequirement:'synthetic-ava',edgeLayerId:'edge'};
 }
 const {result,programs}=await runHolding(t,doc,tools);
 assert.equal(result.ok,true,JSON.stringify(result.checks));
 assert.equal(result.files.find(f=>f.tool.kind==='roundover').tool.zFrame,'tip');
 assert.ok(programs.some(p=>p.includes('Z-3.9688')));
 const program=programs.find(p=>p.includes('Z-3.9688'));
 const {checkProgram}=require('../src/profile');
 assert.ok(checkProgram(program.replaceAll('Z-3.9688','Z-3.9689'),holdingProfile(),{clearance: { min: 3, max: 15 }, minZ:-3.9688}).errors.some(e=>e.includes('Z outside')), 'a real writer quantum below the limit still refuses');
});
for(const kind of ['flat','roundover']) test('REVIEW-07 equal cutter and shank '+kind,async t=>{
 const doc=h.designFor(h.rounded(30,30,8));
 let tool;
 if(kind==='flat') {
   tool={...holdingTools()[2],diameterMm:6,cutLengthMm:6};
   doc.layers=[{id:'pocket',operation:'pocket',tool:{kind:'flat',diameterMm:6},depthMm:6,geometry:[box(-15,-15,30,30)]}];
 } else {
   tool=cutter('roundover');Object.assign(tool,{radiusMm:3.175,tipDiameterMm:0,datum:{kind:'radius-bottom',tipBelowDatumMm:0},cutLengthMm:3.175});
   const geometry=h.rounded(56,40,8);
   doc.blank={shape:'outline',outline:geometry,thicknessMm:25,material:'maple',origin:'center'};
   doc.layers=[{id:'edge',operation:'edge-roundover',tool:{kind:'roundover',radiusMm:3.175,tipDiameterMm:0,datum:tool.datum},retainedSide:'inside',geometry:[geometry]}];
   doc.holding={mode:'precut-jig',fixtureRequirement:'synthetic-ava',edgeLayerId:'edge'};
 }
 if(kind==='roundover') {tool.shankDiameterMm=6.35;tool.spindle.colletDiameterMm=6.35;}
 tool.envelope={pilot:false,bearing:false,shank:{diameterMm:kind==='flat'?6:6.35,bottomMm:tool.cutLengthMm,topMm:30},holder:{diameterMm:30,bottomMm:30,topMm:50}};
 const {result}=await runHolding(t,doc,[tool]);
 assert.equal(result.ok,true,JSON.stringify(result.checks));
});
test('REVIEW-07 bowl 4.02 meets fill minimum 4.02',async t=>{
 const doc=h.designFor(h.rounded(40,40,8),{depthMm:4.02}),profile=holdingProfile();
 profile.fillPolicy={id:'ava-fill@1',epoxyMinDepthMm:0.8,paintMinDepthMm:0.3};
 doc.fills=[{id:'ava-fill',layerId:'bowl',outerPathIndex:0,kind:'epoxy',colour:'#aabbcc',minCarveDepthMm:4.02}];
 const {result,programs}=await runHolding(t,doc,[h.bowlTool()],profile);
 assert.equal(result.ok,true,JSON.stringify(result.checks));
 assert.ok(programs[0].includes('Z-4.0200'));
});

test('REVIEW-07 bowl 4.0199 remains below fill minimum 4.02',async t=>{
 const doc=h.designFor(h.rounded(40,40,8),{depthMm:4.0199}),profile=holdingProfile();
 profile.fillPolicy={id:'ava-fill@1',epoxyMinDepthMm:0.8,paintMinDepthMm:0.3};
 doc.fills=[{id:'ava-fill',layerId:'bowl',outerPathIndex:0,kind:'epoxy',colour:'#aabbcc',minCarveDepthMm:4.02}];
 const {result}=await runHolding(t,doc,[h.bowlTool()],profile);
 assert.equal(result.ok,false);
 assert.ok(result.checks.some(c=>c.code==='fill-depth-insufficient'));
});
