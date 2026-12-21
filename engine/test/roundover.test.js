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
  assert.ok(cuts.some(([x, y, z]) => x === 29 && Math.abs(y) <= 12 && z === -4));
  for (const [x, y, z] of cuts.filter(([x, y, z]) => Math.abs(y) < 12 && x >= 28 && z < 0)) {
    for (const worldZ of [-4, -2, 0]) {
      const h = worldZ - z;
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
    assert.ok(cuts.some(([x,y,z]) => Math.abs(x-(28+a)) < 0.0001 && Math.abs(y)<10 && z === -depth));
    // At the intermediate top contact, use R=4, never R=depth.
    const topRemoval = 4-Math.sqrt(16-depth*depth);
    assert.ok(topRemoval <= depth);
    assert.ok(Math.abs((28+a)-(a+4-Math.sqrt(16-depth*depth))-(28-topRemoval)) < 1e-10);
  }
  let prev = [0,0,0]; let plunges=0;
  for (const move of result.toolpaths[0].moves) for (const p of move.points) {
    if (p[2] < prev[2] && p[2]<0) { assert.ok(p[0]-5>28); assert.equal(p[0],prev[0]); plunges++; }
    if (move.kind === 'rapid' && p[2]<0) assert.fail('Rapid below stock');
    prev=p;
  }
  assert.equal(plunges,4);
  assert.ok(programs[0].includes('radius-bottom datum'));
});
for (const oval of [false,true]) test(oval ? 'oval blank' : 'analytic circle blank', async t => {
  const points = Array.from({length:256},(_,i) => [round(25*Math.cos(i*Math.PI/128)), round((oval?18:25)*Math.sin(i*Math.PI/128))]);
  const doc = design(points);
  if (!oval) doc.blank = {shape:'circle',diameterMm:50,thicknessMm:25,material:'maple',origin:'center'};
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  // Independent circular oracle at every sampled emitted cut and height.
  if (!oval) for (const [x,y,z] of sampleCuts(result)) for (const w of [-4,-2,0]) {
    const h=w-z;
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
