// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { cutter } = require('./support/cutter-data');
const fixtures = path.join(__dirname, 'fixtures');
const round = n => +n.toFixed(4);
function rounded() {
  return [[20, 12], [-20, 12], [-20, -12], [20, -12]].flatMap(([x, y], k) =>
    Array.from({ length: 33 }, (_, i) => { const angle = (k * 90 + i * 90 / 32) * Math.PI / 180;
      return [round(x + 8 * Math.cos(angle)), round(y + 8 * Math.sin(angle))]; }));
}
function design(points = rounded()) {
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.blank = { shape: 'outline', outline: { closed: true, points }, thicknessMm: 25, material: 'maple', origin: 'center' };
  doc.holding = { mode: 'precut-jig', fixtureRequirement: 'synthetic-ava', edgeLayerId: 'edge' };
  doc.layers = [{ id: 'edge', operation: 'edge-roundover', retainedSide: 'inside',
    tool: { kind: 'roundover', radiusMm: 4, tipDiameterMm: 2, datum: { kind: 'radius-bottom', tipBelowDatumMm: 1 } },
    geometry: [{ closed: true, points: structuredClone(points) }] }];
  return doc;
}
async function run(t, doc = design(), tool = cutter('roundover'), profile) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-round-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
  fs.writeFileSync(designPath, JSON.stringify(doc)); fs.writeFileSync(toolsPath, JSON.stringify(Array.isArray(tool) ? tool : [tool]));
  let profilePath = path.join(fixtures, 'profile-test.json');
  if (profile) { profilePath = path.join(root, 'profile.json'); fs.writeFileSync(profilePath, JSON.stringify(profile)); }
  const result = await runDesign({ designPath, toolsPath, profilePath, outDir: path.join(root, 'out') });
  require('./support/emitted-bowl-oracle').verifyEmittedBowl(result, doc, (Array.isArray(tool) ? tool : [tool]));
  const programs = result.files.map(f => fs.readFileSync(path.join(root, 'out', doc.id.slice(0, 8), f.name), 'utf8'));
  return { result, programs };
}
test('Ava pre-cut rounded blank publishes a roundover with analytic no-gouge contacts', async t => {
  const { result, programs } = await run(t);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(programs.length, 1);
  assert.equal(result.files[0].stage, 'edge');
  assert.equal(result.files[0].tool.radiusMm, 4);
  assert.deepEqual(result.holding, { mode: 'precut-jig', fixtureRecordId: 'synthetic-ava', verified: true });
  // Independent straight-edge oracle: right side x=28, centre x=29.
  const cuts = sampleCuts(result);
  assert.ok(cuts.some(([x, y, z]) => x === 29 && Math.abs(y) <= 12 && z === -5));
  for (const [x, y, z] of cuts.filter(([x, y, z]) => Math.abs(y) < 12 && x >= 28 && z < 0)) {
    for (const worldZ of [-4, -2, 0]) {
      const h = worldZ - z - 1;
      if (h < 0 || h > 4) continue;
      const q = 1 + 4 - Math.sqrt(16 - h * h);
      const allowed = 28 - (4 - Math.sqrt(16 - (worldZ + 4) ** 2));
      assert.ok(x - q >= allowed - 0.0002);
    }
  }
});

function sampleCuts(result) {
  const cuts = [];
  for (const tp of result.toolpaths) {
    let previous = [0,0,0];
    for (const move of tp.moves) for (const next of move.points) {
      if (move.kind === 'cut') {
        const n = Math.max(1, Math.ceil(Math.hypot(...next.map((v,i) => v-previous[i])) / 0.5));
        for (let k=1; k<=n; k++) cuts.push(next.map((v,i) => previous[i]+(v-previous[i])*k/n));
      }
      previous = next;
    }
  }
  return cuts;
}
for (const tip of [0,2]) test(`tip ${tip}: fixed offset and full-radius partial passes, air entry and linking`, async t => {
  const doc = design(), tool = cutter('roundover');
  doc.layers[0].tool.tipDiameterMm = tool.tipDiameterMm = tip;
  const { result, programs } = await run(t, doc, tool);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const cuts = sampleCuts(result), a = tip/2;
  for (const depth of [1,2,3,4]) {
    assert.ok(cuts.some(([x,y,z]) => Math.abs(x-(28+a)) < 0.0001 && Math.abs(y)<10 && z === -(depth+1)));
    // At the intermediate top contact, use R=4, never R=depth.
    const topRemoval = 4-Math.sqrt(16-depth*depth);
    // Measure the emitted centre against the independently computed contact.
    const pass = cuts.filter(([x,y,z]) => x>=28 && Math.abs(y)<10 && Math.abs(z+depth+1)<1e-6);
    const contact = Math.min(...pass.map(([x]) => x-(a+4-Math.sqrt(16-depth*depth))));
    assert.ok(Math.abs(contact-(28-topRemoval))<0.0002);
  }
  convexOracle(result, doc.blank.outline.points, tip, 1);
  let prev = [0,0,0]; let plunges=0;
  for (const move of result.toolpaths[0].moves) for (const p of move.points) {
    if (p[2] < prev[2] && p[2]<0) { assert.ok(p[0]-5>28); assert.equal(p[0],prev[0]); plunges++; }
    if (move.kind === 'rapid' && p[2]<0) assert.fail('Rapid below stock');
    prev=p;
  }
  assert.equal(plunges,4);
  assert.ok(programs[0].includes('Z references physical tip'));
});
for (const oval of [false,true]) test(oval ? 'oval blank' : 'analytic circle blank', async t => {
  const points = Array.from({length:256},(_,i) => [round(25*Math.cos(i*Math.PI/128)), round((oval?18:25)*Math.sin(i*Math.PI/128))]);
  const doc = design(points);
  if (!oval) doc.blank = {shape:'circle',diameterMm:50,thicknessMm:25,material:'maple',origin:'center'};
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  // Independent circular oracle at every sampled emitted cut and height.
  convexOracle(result, points, 2, 1);
  if (!oval) for (const [x,y,z] of sampleCuts(result)) for (const w of [-4,-2,0]) {
    const h=w-z-1;
    if (h<0 || h>4 || z>=0) continue;
    const q=5-Math.sqrt(16-h*h), band=4-Math.sqrt(16-(w+4)**2);
    assert.ok(Math.hypot(x,y)-q >= 25-band-0.02);
  }
});
for (const [name, code, mutate] of [
  ['missing holding','holding-required',d=>delete d.holding],
  ['wrong reference','holding-reference-invalid',d=>d.holding.edgeLayerId='absent'],
  ['missing fixture','holding-unverified',d=>d.holding.fixtureRequirement='absent'],
  ['inset edge','edge-boundary-mismatch',d=>d.layers[0].geometry[0].points=d.layers[0].geometry[0].points.map(p=>p.map(v=>round(v*0.95)))],
  ['partial depth intent','field-invalid',d=>d.layers[0].depthMm=2],
  ['tabs intersect edge','field-invalid',d=>d.layers[0].tabs={heightMm:23,widthMm:3,spacingMm:20}],
]) test(name,async t=>{
  const doc=design(); mutate(doc); const {result,programs}=await run(t,doc);
  assert.equal(result.ok,false); assert.ok(result.checks.some(c=>c.code===code),JSON.stringify(result.checks)); assert.deepEqual(programs,[]);
});
test('unverified fixture and malformed fixture records refuse', async t=>{
  const profile=JSON.parse(fs.readFileSync(path.join(fixtures,'profile-test.json')));
  profile.fixtures[0].verified=false;
  let r=await run(t,design(),cutter('roundover'),profile);
  assert.ok(r.result.checks.some(c=>c.code==='holding-unverified'));
  profile.fixtures[0].verified='true';
  r=await run(t,design(),cutter('roundover'),profile);
  assert.equal(r.result.ok,false); assert.ok(r.result.checks.some(c=>c.code==='field-invalid'));
});
test('wrong installed datum refuses geometry',async t=>{
  const tool=cutter('roundover');tool.datum.kind='tip';
  const {result}=await run(t,design(),tool);
  assert.ok(result.checks.some(c=>c.code==='tool-geometry-incomplete'),JSON.stringify(result.checks));
});
test('tight concave outside corner refuses by name',async t=>{
  const doc=design([[-25,-20],[25,-20],[25,20],[2,20],[2,18],[0,18],[0,20],[-25,20]]);
  const {result}=await run(t,doc);
  assert.ok(result.checks.some(c=>c.code==='edge-inaccessible'),JSON.stringify(result.checks));
});
test('0.2 through cut still requires holding',async t=>{
  const doc=design();delete doc.holding;
  doc.layers=[{id:'release',operation:'profile',side:'outside',through:true,tool:{kind:'flat',diameterMm:3},geometry:doc.layers[0].geometry}];
  const {result}=await run(t,doc);
  assert.ok(result.checks.some(c=>c.code==='holding-required'));
});


test('pocket, V-carve and blind profile precede the separately numbered edge file',async t=>{
  const doc=design(), edge=doc.layers[0];
  const tools=JSON.parse(fs.readFileSync(path.join(fixtures,'tools-test.json'))).slice(1);
  tools[0].model={id:'ava-flat',version:'1',source:'Synthetic Ava'};
  const v={id:'ava-v',kind:'v',angleDeg:90,tipDiameterMm:0,diameterMm:6,cutLengthMm:10,
    model:{id:'ava-v',version:'1',source:'Synthetic Ava'},materials:{maple:{feed:500,plunge:100,stepdownMm:1,stepover:0.2}}};
  const box=(x,y,w,h)=>[{closed:true,points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]}];
  doc.layers=[edge,
    {id:'blind',operation:'profile',side:'on',depthMm:1,tool:{kind:'flat',diameterMm:3.175},geometry:box(-5,-5,10,2)},
    {id:'letters',operation:'v-carve',tool:{kind:'v',angleDeg:90},geometry:box(-3,3,2,3)},
    {id:'pocket',operation:'pocket',depthMm:2,tool:{kind:'flat',diameterMm:3.175},geometry:box(-10,-10,20,4)}];
  const {result}=await run(t,doc,[cutter('roundover'),...tools,v]);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.stage),['clear','carve','blind','edge']);
  assert.equal(result.files[3].name,'4-ava-roundover.nc');
  assert.deepEqual(result.layers.find(l=>l.id==='edge').uses,[{file:4,toolId:'ava-roundover',role:'cut'}]);
});
test('channel-skin cannot use an unrelated pre-cut fixture record',async t=>{
  const doc=JSON.parse(fs.readFileSync(path.join(fixtures,'accept-key-tray-0.2.json')));
  const {result}=await run(t,doc,cutter('roundover'));
  assert.equal(result.ok,false);
  assert.ok(result.checks.some(c=>c.code==='holding-unverified'));
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.toolpaths, []);
});

// Independent convex oracle: intersect shifted analytic edge lines to form
// the retained polygon at each height, then measure Euclidean distance from
// each sampled emitted centre to that polygon (including acute vertices).
function convexOracle(result, ring, tip, b) {
  const sections=Array.from({length:9},(_,i)=>{
    const w=-4+i/2, band=4-Math.sqrt(16-(w+4)**2);
    const lines=ring.map((a,i)=>{
      const c=ring[(i+1)%ring.length],dx=c[0]-a[0],dy=c[1]-a[1],len=Math.hypot(dx,dy);
      return {p:[a[0]-dy/len*band,a[1]+dx/len*band],d:[dx,dy]};
    });
    const polygon=lines.map((line,i)=>{
      const prev=lines[(i+lines.length-1)%lines.length];
      const cross=(a,b)=>a[0]*b[1]-a[1]*b[0];
      const delta=line.p.map((v,k)=>v-prev.p[k]);
      const t=cross(delta,line.d)/cross(prev.d,line.d);
      // Consecutive collinear edges share the same inward support line.
      return Number.isFinite(t) ? prev.p.map((v,k)=>v+t*prev.d[k]) : line.p;
    });
    return {w,polygon};
  });
  for (const [x,y,z] of sampleCuts(result)) for (const {w,polygon} of sections) {
    const h=w-z-b;
    if (h<0 || h>4) continue;
    const cutterRadius=tip/2+4-Math.sqrt(16-h*h);
    let distance=Infinity,inside=true;
    for (let i=0;i<polygon.length;i++) {
      const a=polygon[i], c=polygon[(i+1)%polygon.length];
      const dx=c[0]-a[0],dy=c[1]-a[1];
      if(dx*(y-a[1])-dy*(x-a[0])<0) inside=false;
      const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy)/(dx*dx+dy*dy || 1)));
      distance=Math.min(distance,Math.hypot(x-a[0]-t*dx,y-a[1]-t*dy));
    }
    assert.ok((inside?0:distance) >= cutterRadius-0.0003, `gouge at ${[x,y,z,w]}`);
  }
}
test('roundover b=3.5: deepest Z word is -(R+b) and lateral rapids keep physical tip clearance',async t=>{
  const doc=design(),tool=cutter('roundover');
  doc.layers[0].tool.datum.tipBelowDatumMm=tool.datum.tipBelowDatumMm=3.5;
  const {result,programs}=await run(t,doc,tool);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  const zs=[...programs[0].matchAll(/\bZ(-?[\d.]+)/g)].map(m=>Number(m[1]));
  assert.equal(Math.min(...zs),-7.5);
  let prev=[0,0,0], count=0;
  for(const move of result.toolpaths[0].moves) for(const p of move.points) {
    if(move.kind==='rapid' && (p[0]!==prev[0] || p[1]!==prev[1])) {
      assert.ok(Math.min(prev[2],p[2])>=3);count++;
    }
    prev=p;
  }
  assert.ok(count>0);
  convexOracle(result,doc.blank.outline.points,2,3.5);
});
test('refused edge result omits holding even after fixture admission',async t=>{
  const doc=design();doc.layers[0].geometry[0].points=doc.layers[0].geometry[0].points.map(p=>p.map(v=>round(v*0.95)));
  const {result}=await run(t,doc);
  assert.equal(result.ok,false);
  assert.equal(Object.hasOwn(result,'holding'),false);
});

for (const [name,points] of [
  ['rectangle',[[-25,-20],[25,-20],[25,20],[-25,20]]],
  ['acute triangle',[[-25,-18],[25,-18],[20,18]]]
]) test(name+' uses the tip-frame convex no-gouge oracle',async t=>{
  const {result}=await run(t,design(points));
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  convexOracle(result,points,2,1);
});
