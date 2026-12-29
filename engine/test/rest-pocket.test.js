// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { readDesign } = require('../src/design');
const h = require('./support/bowl-data');
const neck = { closed: true, points: [[-20,-10],[-5,-10],[-5,-1],[5,-1],[5,-10],[20,-10],[20,10],[5,10],[5,1],[-5,1],[-5,10],[-20,10]] };
function design(diameters = [6.35, 1.5875], geometry = neck) {
  const doc = h.designFor(geometry);
  doc.layers = diameters.map((d,i) => ({id: 'ava-'+i, operation:'pocket',tool:{kind:'flat',diameterMm:d},depthMm:2,geometry:[geometry],...(i ? {restOf:'ava-'+(i-1)} : {})}));
  return doc;
}
async function run(t, doc, runner = runDesign, profileChanges = {}) {
  const root=fs.mkdtempSync(path.join(tmpdir(),'ava-rest-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const materials={maple:{feed:900,plunge:250,stepdownMm:1,stepover:0.4}};
  const tools=[6.35,3.175,1.5875].map(d=>({id:'ava-flat-'+d,kind:'flat',diameterMm:d,cutLengthMm:20,materials,model:{id:'ava-flat-'+d,version:'1',source:'Synthetic Ava drawing'}}));
  tools.push({id:'ava-v',kind:'v',angleDeg:60,diameterMm:1,tipDiameterMm:0,cutLengthMm:20,materials,model:{id:'ava-v',version:'1',source:'Synthetic Ava drawing'}});
  fs.writeFileSync(path.join(root,'design.json'),JSON.stringify(doc));
  fs.writeFileSync(path.join(root,'tools.json'),JSON.stringify(tools));
  const profile = JSON.parse(fs.readFileSync(path.join(h.fixtures,'profile-test.json')));
  Object.assign(profile, profileChanges);
  fs.writeFileSync(path.join(root,'profile.json'),JSON.stringify(profile));
  return runner({designPath:path.join(root,'design.json'),toolsPath:path.join(root,'tools.json'),profilePath:path.join(root,'profile.json'),outDir:path.join(root,'out')});
}
test('Ava clears a narrow neck with a quarter and sixteenth inch chain',async t=>{
  const r=await run(t,design());
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.equal(r.files.length,2);
  assert.ok(r.layers[1].restAreaMm2>0);
  assert.equal(r.layers[1].toolId,'ava-flat-1.5875');
  const probes = [[-10,0],[0,0],[10,0]];
  const floors = r.files.map((file,i) => h.probe({toolpaths:r.toolpaths.filter(tp=>tp.file===i+1)},
    h.flatProfile(file.tool.diameterMm/2), probes));
  for (let i=0;i<probes.length;i++) assert.equal(Math.min(...floors.map(f=>f[i])), -2);

});
test('Ava three-tier chain',async t=>{
  const r=await run(t,design([6.35,3.175,1.5875]));
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.equal(r.files.length,3);
  t.diagnostic('third-tier rest mm2: '+r.layers[2].restAreaMm2);
  assert.ok(r.layers[2].restAreaMm2 < 200, String(r.layers[2].restAreaMm2));
});
test('Ava empty rest publishes without moves',async t=>{
  const r=await run(t,design([6.35,1.5875],h.circle(15,360)));
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.equal(r.layers[1].restAreaMm2,0);
  assert.deepEqual(r.layers[1].uses,[]);
  assert.equal(r.files.length,1);
});
test('Ava two pockets preserve consecutive tool use',async t=>{
  const doc=design();
  const b=structuredClone(doc.layers[0]);b.id='ava-b';
  const rest=structuredClone(doc.layers[1]);rest.id='ava-b-rest';rest.restOf=b.id;
  doc.layers.splice(1,0,b);doc.layers.push(rest);
  const r=await run(t,doc);
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.equal(r.files.length,2);
});
for (const [name, change, code] of [
  ['legacy',d=>{d.version='0.1';},'field-invalid'],
  ['missing',d=>{d.layers[1].restOf='absent';},'field-invalid'],
  ['forward',d=>{d.layers.reverse();},'sequence-invalid'],
  ['self',d=>{d.layers[1].restOf='ava-1';},'sequence-invalid'],
  ['depth',d=>{d.layers[1].depthMm=3;},'field-invalid'],
  ['geometry',d=>{d.layers[1].geometry=[h.circle(10)];},'field-invalid'],
  ['non-flat parent',d=>{d.layers[0].tool.kind='ball';},'field-invalid'],
  ['non-flat rest',d=>{d.layers[1].tool.kind='ball';},'field-invalid'],
  ['operation',d=>{d.layers[0].operation='engrave';},'field-invalid'],
  ['fork',d=>{d.layers.push({...structuredClone(d.layers[1]),id:'ava-fork'});},'field-invalid'],
  ['empty reference',d=>{d.layers[1].restOf='';},'field-invalid']
]) test('Ava validation '+name,()=>{
  const d=design();change(d);
  const r=readDesign(JSON.stringify(d));
  assert.ok(r.checks.some(c=>c.code===code&&c.layer==='ava-1' && (['legacy','empty reference'].includes(name) ? /restOf/.test(c.message) : c.message===code+': ava-1')),JSON.stringify(r.checks));
});
for(const diameters of [[6.35,6.35],[3.175,6.35]]) test('Ava rejects non-smaller resolved flat '+diameters,async t=>{
  const r=await run(t,design(diameters));
  assert.equal(r.ok,false);
  assert.ok(r.checks.some(c=>c.code==='field-invalid'&&c.layer==='ava-1'&&c.message==='Rest pocket requires a strictly smaller flat than its parent'));
});

// Writer fault seam: use the real runner and remove one body's emitted cuts.
// Rest planning and the final proof must observe those missing cuts.
function missingBody(id) {
  const Module = require('node:module');
  const filename = require.resolve('../src/job');
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded._compile(fs.readFileSync(filename, 'utf8').replace(
    'const emitted = jobs.get(id);',
    `if (id === ${JSON.stringify(id)}) body = '';\nconst emitted = jobs.get(id);`), filename);
  return loaded.exports.runDesign;
}
test('Ava rest uses emitted cuts rather than the designed clearing region', async t => {
  const r = await run(t, design(), missingBody('ava-0'));
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.ok(r.layers[1].restAreaMm2 > 600, String(r.layers[1].restAreaMm2));
});
test('Ava coverage refuses missing emitted rest cuts and names the clearing layer', async t => {
  const r = await run(t, design(), missingBody('ava-1'));
  assert.equal(r.ok, false);
  assert.ok(r.checks.some(c => c.code === 'floor-not-cleared' && c.layer === 'ava-0'), JSON.stringify(r.checks));
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.toolpaths, []);
});
for (const floorLayerId of ['ava-0', 'ava-1']) test('Ava V-carve uses the complete floor chain via '+floorLayerId, async t => {
  const d = design();
  d.layers.push({id:'ava-name',operation:'v-carve',tool:{kind:'v',angleDeg:60},startDepthMm:2,floorLayerId,
    geometry:[{closed:true,points:[[-2,-0.2],[2,-0.2],[2,0.2],[-2,0.2]]}]});
  d.limits = {...d.limits, minWebMm:0.1};
  const r = await run(t,d,runDesign,{minWebMm:0.1});
  assert.equal(r.ok,true,JSON.stringify(r.checks));
});

test('Ava floor pocket between the clearing and rest tiers publishes', async t => {
  const d=design();
  d.layers.splice(1,0,{id:'ava-floor',operation:'pocket',tool:{kind:'flat',diameterMm:1.5875},
    startDepthMm:2,depthMm:3,floorLayerId:'ava-0',geometry:[{closed:true,points:[[-15,-3],[-9,-3],[-9,3],[-15,3]]}]});
  const r=await run(t,d);
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.equal(Math.min(...r.files.map((f,i)=>h.probe({toolpaths:r.toolpaths.filter(tp=>tp.file===i+1)},h.flatProfile(f.tool.diameterMm/2),[[0,0]])[0])), -2);
});
function tabbed(d) {
  d.blank.thicknessMm=8;
  d.layers.push({id:'ava-outline',operation:'profile',side:'outside',through:true,
    tool:{kind:'flat',diameterMm:6.35},geometry:[h.circle(35,96)],tabs:{spacingMm:35,widthMm:8,heightMm:2}});
  return d;
}
test('Ava empty rest on a tabbed cut-out sign publishes no rest program', async t => {
  const r=await run(t,tabbed(design([6.35,1.5875],h.circle(15,360))));
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.deepEqual(r.layers[1].uses,[]);
  assert.ok(r.files.every(f=>f.tool.diameterMm!==1.5875));
});
for (const width of [2, 0.5]) test('Ava chain contour entry width '+width, async t => {
  const d=design();
  const narrow={closed:true,points:[[-2,18],[2,18],[2,18+width],[-2,18+width]]};
  d.layers.forEach(l=>l.geometry.push(structuredClone(narrow)));
  const r=await run(t,d);
  if(width===2) assert.equal(r.ok,true,JSON.stringify(r.checks));
  else {
    assert.equal(r.ok,false);
    assert.ok(r.checks.some(c=>c.code==='feature-narrower-than-tool'&&c.layer==='ava-0'&&c.message==='Pocket contour produced no toolpath'));
  }
});
test('Ava own rest tier preserves chain webs', async t => {
  const d=design([6.35,1.5875],{closed:true,points:[[-15,-10],[15,-10],[15,10],[-15,10]]});
  const r=await run(t,d);
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.ok(!r.checks.some(c=>c.code==='edge-web-too-thin'));
});
test('Ava own rest tier preserves tab retention', async t => {
  const d=tabbed(design([6.35,1.5875],{closed:true,points:[[-15,-10],[15,-10],[15,10],[-15,10]]})); d.layers.filter(l=>l.operation==='pocket').forEach(l=>l.depthMm=6.5); d.limits={minFloorMm:0.5};
  const r=await run(t,d);
  assert.equal(r.ok,true,JSON.stringify(r.checks));
  assert.ok(r.freedRegions.every(r=>r.heldBy));
});

// Deliberately separated emitted sections: a chain is one removal even where
// its local cutter footprints do not overlap at a particular section height.
test('Ava chain members are excluded from neighbour web pairs', () => {
  const Module=require('node:module'), filename=require.resolve('../src/job');
  const loaded=new Module(filename,module);loaded.filename=filename;loaded.paths=module.paths;
  loaded._compile(fs.readFileSync(filename,'utf8')+'\nmodule.exports.webs=checkClearanceWebs;',filename);
  const d=design();
  const jobs=new Map(d.layers.map((layer,i)=>[layer.id,{layer,depth:2,tool:{kind:'flat',diameterMm:layer.tool.diameterMm},
    cuts:[[[ -10,i*4,-2 ],[ 10,i*4,-2 ]]]}]));
  const checks=loaded.exports.webs(d,{minWebMm:3},jobs);
  assert.ok(!checks.some(c=>c.code==='edge-web-too-thin'&&c.message.includes('ava-0 and ava-1')),JSON.stringify(checks));
});

for (const rest of [false,true]) test('Ava tabs require stock outside the sign, rest='+rest, async t => {
  const d=tabbed(design());
  if(!rest) d.layers=d.layers.filter(l=>!l.restOf);
  d.blank={shape:'circle',diameterMm:70,thicknessMm:8,origin:'center',material:'maple'};
  const r=await run(t,d);
  assert.equal(r.ok,false);
  assert.ok(r.checks.some(c=>c.code==='part-unretained'&&c.layer==='ava-outline'),JSON.stringify(r.checks));
});

for (const diameters of [[6.35], [6.35, 1.5875], [6.35, 3.175, 1.5875]])
test('Ava one pocket chain needs no clearance policy '+diameters, async t => {
  const r = await run(t, design(diameters), runDesign, {minWebMm: undefined});
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.inputs.executionSha256, undefined);
});
test('Ava independent pockets still require a clearance policy', async t => {
  const d = design();
  d.layers.push({...structuredClone(d.layers[0]), id:'ava-other',
    geometry:[{closed:true,points:[[-10,25],[10,25],[10,35],[-10,35]]}]});
  const r = await run(t, d, runDesign, {minWebMm: undefined});
  assert.equal(r.ok, false);
  assert.ok(r.checks.some(c => c.code === 'clearance-policy-missing'), JSON.stringify(r.checks));
});
function filledChain(diameters) {
  const d = design(diameters, {closed:true,points:[[-15,-10],[15,-10],[15,10],[-15,10]]});
  d.layers.forEach(l => l.geometry.push({closed:true,points:[[-1,18],[1,18],[1,38],[-1,38]]}));
  d.fills = [0,1].map(i => ({id:'ava-fill-'+i,layerId:'ava-0',outerPathIndex:i,
    kind:'paint',colour:'#abcdef',minCarveDepthMm:0.3}));
  return d;
}
for (const diameters of [[1.5875], [6.35, 1.5875], [6.35, 3.175, 1.5875]])
test('Ava filled rest-only contour uses the whole chain '+diameters, async t => {
  const r = await run(t, filledChain(diameters));
  assert.equal(r.ok, true, JSON.stringify(r.checks));
});
test('Ava fill cannot borrow an unrelated pocket recess', () => {
  const Module = require('node:module'), filename = require.resolve('../src/job');
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = module.paths;
  loaded._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.fills=checkFillDepths;', filename);
  const d = filledChain([6.35, 1.5875]);
  d.fills = [d.fills[1]];
  const jobs = new Map(d.layers.map(layer => [layer.id, {layer, startDepth:0,
    tool:{kind:'flat',diameterMm:layer.tool.diameterMm}, cuts:[]}]));
  jobs.set('ava-other', {layer:{id:'ava-other'}, tool:{kind:'flat',diameterMm:1.5875},
    cuts:[[[0,20,-2],[0,36,-2]]]});
  const r = {checks:[]};
  loaded.exports.fills(d, {fillPolicy:{paintMinDepthMm:0.3}}, jobs, r,
    () => ['ava-0','ava-1']);
  assert.ok(r.checks.some(c => c.code === 'fill-depth-insufficient' && c.layer === 'ava-0'), JSON.stringify(r.checks));
});

test('Ava fill bound to a middle rest tier uses the whole chain', async t => {
  const d = filledChain([6.35, 3.175, 1.5875]);
  d.fills.forEach(fill => { fill.layerId = 'ava-1'; });
  const r = await run(t, d);
  assert.equal(r.ok, true, JSON.stringify(r.checks));
});
