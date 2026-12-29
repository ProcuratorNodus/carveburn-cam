// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const { assertSameBytes } = require('./support/same-output');
const {setImmediate: yieldTurn} = require('node:timers/promises');
const current = require('../src/vcarve');
const base = require('./support/vcarve-base.cjs');
const fixtures = path.join(__dirname,'fixtures');
const options = {angleDeg:60,bitDiameterMm:12.7,tipDiameterMm:0,cutLengthMm:25.4,
  stockThicknessMm:30,minFloorMm:3,depthLimitMm:3,passDepthMm:3,flatToolDiameterMm:3.175};


function answer(v,geometry,opts) {
  try { return {value:JSON.stringify(v.vCarveJob(geometry,opts))}; }
  catch(e) { return {error:JSON.stringify({code:e.code,message:e.message,at:e.at})}; }
}

// Load the real job pipeline with only its V module dependency substituted.
// Each side writes complete files; no fields, coordinates or timings are stripped.
function job(v) {
  const filename = path.resolve(__dirname,'../src/job.js');
  const m = new Module(filename,module);
  m.filename=filename; m.paths=module.paths;
  // The frozen kernel predates the clearance check on cleanup rows.
  m.require = name => name === './vcarve' ? {rowsClear:current.rowsClear,...v} : Module.prototype.require.call(m,name);
  m._compile(fs.readFileSync(filename,'utf8'),filename);
  return m.exports.runDesign;
}
// The base refuses this fixture's coverage and its shallow corner is now cut
// (vcarve-corner.test.js). Without that cut and without the finer-site retry its
// first attempt must still equal the base. Every other input runs as shipped.
const RETRIED=new Set(['ava-review-coverage.json']);
function withoutRetry() {
  const filename=path.resolve(__dirname,'../src/vcarve.js'); let source=fs.readFileSync(filename,'utf8');
  const m=new Module(filename,module); m.filename=filename; m.paths=module.paths;
  for(const [from,to] of [['RETRY_GROUPS = 64','RETRY_GROUPS = 0'],['SHALLOW_TURN_DEG = 43','SHALLOW_TURN_DEG = 0']]) {
    assert.equal(source.split(from).length,2,from);
    source=source.replace(from,to);
  }
  m._compile(source,filename);
  return m.exports;
}
const unretried=withoutRetry();
// The base proved coverage only for a job with a repaired graph. Two seams
// separate that gate from the rest of the kernel: the frozen base with its
// proof always on, and the current source with the proof's refusal ignored.
function gate(name,from,to) {
  const filename=path.resolve(__dirname,name),source=fs.readFileSync(filename,'utf8');
  const m=new Module(filename,module); m.filename=filename; m.paths=module.paths;
  assert.equal(source.split(from).length,2);
  m._compile(source.replace(from,to),filename);
  return m.exports;
}
const provedBase=gate('./support/vcarve-base.cjs','  if (repaired) {','  if (true) {');
const unproved=gate('../src/vcarve.js','  if(!covered) return {','  if(false) return {');
const runBase=job(base),runCurrent=job(current),runUnretried=job(unretried);
const runProvedBase=job(provedBase),runUnproved=job(unproved);

function designFiles(dir) {
  return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(e=>
    e.isDirectory() ? designFiles(path.join(dir,e.name)) : e.name.endsWith('.json') ? [path.join(dir,e.name)] : []);
}
const vFixtures = designFiles(fixtures).flatMap(file=>{
  const doc=JSON.parse(fs.readFileSync(file));
  return doc.format==='carveburn.design' && doc.layers.some(l=>l.operation==='v-carve') ? [{file,doc}] : [];
});
const geometryFixtures=['ava-disjoint-v.json','ava-unstable-medial.json','vcarve-notch-glyph.json'].map(name=>{
  const input=require(path.join(fixtures,name));
  const geometry=Array.isArray(input)?input:input.contours.map(points=>({closed:true,points}));
  const doc=structuredClone(require('./fixtures/accept-0.1.json'));
  doc.layers=[{id:'ava',operation:'v-carve',tool:{kind:'v',angleDeg:60},depthLimitMm:3,
    floorTool:{kind:'flat',diameterMm:3.175},geometry}];
  return {file:path.join(fixtures,name),doc};
});

test('every fixture V layer has the complete 0eeacc8 answer or identical refusal', async t => {
  let layers=0,success=0,refusals=0;
  const expectedByInput=new Map();
  for(const {file,doc} of [...vFixtures,...geometryFixtures]) for(const layer of doc.layers.filter(l=>l.operation==='v-carve')) {
    await t.test(`${path.basename(file)} ${layer.id}`,()=>{
      const opts={...options,angleDeg:layer.tool.angleDeg,bitDiameterMm:layer.tool.diameterMm??12.7,
        depthLimitMm:layer.depthLimitMm,flatToolDiameterMm:layer.floorTool?.diameterMm??3.175};
      // The composite fixtures repeat identical V layers. Evaluate the frozen
      // oracle once per exact geometry/options pair; still check every layer.
      const key=JSON.stringify([layer.geometry,opts]);
      if(!expectedByInput.has(key)) {
        expectedByInput.set(key,answer(base,layer.geometry,opts));
      }
      const expected=expectedByInput.get(key);
      assert.deepEqual(answer(RETRIED.has(path.basename(file))?unretried:current,layer.geometry,opts),expected);
      layers++; if(expected.value) success++; else refusals++;
    });
    await yieldTurn();
  }
  assert.ok(layers>30 && success>0 && refusals>0);
  t.diagnostic(`${vFixtures.length} fixture documents + ${geometryFixtures.length} geometry fixtures / ${layers} V layers: ${success} answers, ${refusals} refusals`);
});

const square=(x,y,size)=>({closed:true,points:[[x,y],[x+size,y],[x+size,y+size],[x,y+size]]});
function generated() {
  const outer=square(-10,-10,20),hole=square(-5,-5,10); hole.points.reverse();
  const sharp={closed:true,points:[[-9,-8],[9,-8],[.0001,9],[0,8.9999],[-.0001,9]]};
  const cases = [
    {name:'nested Ava rings',geometry:[outer,hole,square(-2,-2,4)]},
    {name:'touching Ava rings',geometry:[square(-5,-5,5),square(0,0,5)]},
    {name:'Ava hole at one grid unit',geometry:[outer,{closed:true,points:[[-9.9999,-4],[-9.9999,4],[-5,4],[-5,-4]]}]},
    {name:'Ava sharp point',geometry:[sharp]},
    {name:'Ava near-degenerate edge',geometry:[{closed:true,points:[[-8,-8],[-7.9999,-8],[8,-7.9999],[8,8],[-8,8]]}]},
    {name:'Ava clearance margin',geometry:[{closed:true,points:[[-8,-1.0005],[8,-1.0005],[8,1.0005],[-8,1.0005]]}]},
    {name:'Ava floor',geometry:[outer]}
  ];
  let seed=0x415641;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
  for(let trial=0;trial<4;trial++) {
    const count=9+trial*3;
    const points=Array.from({length:count},(_,i)=>{
      const angle=2*Math.PI*i/count,radius=(i%2 ? 5:8)+rand();
      return [radius*Math.cos(angle),radius*Math.sin(angle)].map(x=>Number(x.toFixed(4)));
    });
    const geometry=[{closed:true,points}];
    if(trial%2)geometry.push({closed:true,points:[[-1,-1],[-1,1],[1,1],[1,-1]]});
    cases.push({name:`generated Ava ${trial}`,geometry});
  }
  return cases;
}

const materials={maple:{feed:1000,plunge:300,stepdownMm:3,stepover:.4}};
function library(angleDeg=60,tipDiameterMm=0) {
  return [
    ...[3.175,6.35,2].map(diameterMm=>({id:`flat-${diameterMm}`,kind:'flat',diameterMm,cutLengthMm:60,materials})),
    ...[30,60,90,120].map(angle=>({id:`v-${angle}`,kind:'v',angleDeg:angle,diameterMm:12.7,
      tipDiameterMm:angle===angleDeg?tipDiameterMm:0,cutLengthMm:25.4,materials}))
  ];
}

async function compareFiles(root,doc,tools,label,run=runCurrent,runExpected=runBase) {
  const dir=path.join(root,String(compareFiles.next++));
  fs.mkdirSync(dir);
  const designPath=path.join(dir,'design.json'),toolsPath=path.join(dir,'tools.json');
  fs.writeFileSync(designPath,JSON.stringify(doc));
  fs.writeFileSync(toolsPath,JSON.stringify(tools));
  const request={designPath,toolsPath,profilePath:path.join(fixtures,'profile-test.json'),stamp:'2000-01-01T00:00:00Z'};
  const expected=await runExpected({...request,outDir:path.join(dir,'base')});
  const actual=await run({...request,outDir:path.join(dir,'current')});
  const oldDir=path.join(dir,'base',doc.id.slice(0,8)),newDir=path.join(dir,'current',doc.id.slice(0,8));
  const names=fs.readdirSync(oldDir).sort();
  assert.deepEqual(fs.readdirSync(newDir).sort(),names,label);
  for(const name of names) assertSameBytes(fs.readFileSync(path.join(newDir,name)),fs.readFileSync(path.join(oldDir,name)),`${label}: ${name}`);
  assert.equal(actual.ok,expected.ok,label);
  return {ok:expected.ok,names};
}
compareFiles.next=0;

test('every original V fixture writes byte-identical G-code, preview and result JSON', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cb-v-index-fixtures-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let files=0,published=0,refused=0;
  for(const {file,doc} of [...vFixtures,...geometryFixtures]) {
    await t.test(path.basename(file),async()=>{
      const result=await compareFiles(root,doc,library(),path.basename(file),RETRIED.has(path.basename(file))?runUnretried:runCurrent);
      files+=result.names.length; if(result.ok)published++;else refused++;
    });
    await yieldTurn();
  }
  assert.ok(files>=vFixtures.length && published>0);
  t.diagnostic(`${vFixtures.length} original documents + ${geometryFixtures.length} geometry fixtures: ${published} published, ${refused} refused; ${files} files compared`);
});

// The base published these and the proof refuses them (NOTES-PERFORMANCE.md):
// a 0.2 mm tip leaves more than 0.02 mm in a corner, and a 0.0001 mm web is
// never cut. With a 30 degree bit that web stays covered.
const uncovered=(name,angleDeg,tip)=>tip>0 || name==='Ava hole at one grid unit' && angleDeg!==30;

test('generated V angles, tips, nested/touching rings and margins preserve every output byte', async t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cb-v-index-generated-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  let published=0,refused=0,files=0,answers=0,newlyRefused=0;
  for(const angleDeg of [30,60,90,120]) for(const tipDiameterMm of [0,.2]) for(const item of generated()) {
    await t.test(`${item.name}: ${angleDeg}/${tipDiameterMm}`,async()=>{
      const opts={...options,angleDeg,tipDiameterMm};
      const label=`${item.name}: ${angleDeg}/${tipDiameterMm}`;
      const expected=answer(base,item.geometry,opts),actual=answer(current,item.geometry,opts);
      const newly=Boolean(expected.value && actual.error);
      assert.equal(newly,Boolean(expected.value && uncovered(item.name,angleDeg,tipDiameterMm)),label);
      if(newly) {
        // Same refusal as the frozen proof, and the same paths underneath it.
        assert.equal(JSON.parse(actual.error).code,'vcarve-coverage-insufficient');
        assert.deepEqual(actual,answer(provedBase,item.geometry,opts),label);
        assert.deepEqual(answer(unproved,item.geometry,opts),expected,label);
        newlyRefused++;
      } else assert.deepEqual(actual,expected,label);
      if(expected.value)answers++;
      const doc=structuredClone(require('./fixtures/accept-0.1.json'));
      doc.layers=[{id:'ava',operation:'v-carve',tool:{kind:'v',angleDeg},depthLimitMm:3,
        floorTool:{kind:'flat',diameterMm:3.175},geometry:item.geometry}];
      const tools=library(angleDeg,tipDiameterMm);
      if(newly) {
        const refusal=await compareFiles(root,doc,tools,label,runCurrent,runProvedBase);
        assert.deepEqual(refusal,{ok:false,names:['result.json']},label);
      }
      const result=await compareFiles(root,doc,tools,label,newly?runUnproved:runCurrent);
      files+=result.names.length; if(result.ok)published++;else refused++;
    });
    await yieldTurn();
  }
  assert.ok(answers>30 && published>20 && refused>0);
  assert.equal(newlyRefused,44);
  t.diagnostic(`${generated().length*8} generated cases: ${answers} direct V answers; ${published} published, ${refused} refused by the base; ${newlyRefused} base answers now refused for coverage; ${files} files compared`);
});

test('indexes cannot retain stale caller geometry across successive V jobs', () => {
  const outlines=[square(0,0,2)];
  assert.deepEqual(answer(current,outlines,options),answer(base,outlines,options));
  for(const p of outlines[0].points) {p[0]+=7;p[1]+=5;}
  assert.deepEqual(answer(current,outlines,options),answer(base,outlines,options));
});
