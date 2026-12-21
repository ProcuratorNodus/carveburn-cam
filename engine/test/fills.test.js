// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { runDesign } = require('../src/job');
const { bowlTool, rounded } = require('./support/bowl-data');
const fixtures = path.join(__dirname, 'fixtures');
const box = (w, x = -w / 2) => ({ closed: true, points: [[x, -5], [x+w, -5], [x+w, 5], [x, 5]] });
const policy = { id: 'ava-solid@1', epoxyMinDepthMm: 0.8, paintMinDepthMm: 0.3 };
async function run(t, change = () => {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-fills-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.version = '0.2';
  doc.blank = { shape: 'rect', widthMm: 119, heightMm: 119, thicknessMm: 25.4, material: 'maple', origin: 'center' };
  doc.geometryToleranceMm = 0.02;
  doc.layers = [{ id: 'ava', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, depthLimitMm: 8, geometry: [box(2)] }];
  doc.fills = [{ id: 'ava-fill', layerId: 'ava', outerPathIndex: 0, kind: 'epoxy', colour: '#aAbBcC', minCarveDepthMm: 0.1 }];
  const profile = JSON.parse(fs.readFileSync(path.join(fixtures, 'profile-test.json')));
  profile.fillPolicy = structuredClone(policy);
  const materials = { maple: { feed: 900, plunge: 250, stepdownMm: 1, stepover: 0.4 } };
  const tools = ['v', 'flat'].map(kind => ({ id: 'ava-'+kind, kind, diameterMm: kind === 'v' ? 12.7 : 1,
    ...(kind === 'v' ? { angleDeg: 60, tipDiameterMm: 0 } : {}), cutLengthMm: 25, materials,
    model: { id: 'ava-'+kind, version: '1', source: 'Synthetic Ava drawing' } }));
  change(doc, profile, tools);
  for (const [name, data] of Object.entries({ design: doc, profile, tools })) fs.writeFileSync(path.join(root, name+'.json'), JSON.stringify(data));
  const result = await runDesign({ designPath: path.join(root,'design.json'), profilePath: path.join(root,'profile.json'), toolsPath: path.join(root,'tools.json'), outDir: path.join(root,'out') });
  const dir = path.join(root,'out',doc.id.slice(0,8));
  return { result, doc, programs: result.files.map(f => fs.readFileSync(path.join(dir,f.name),'utf8')), dir };
}
function passes(r) { assert.equal(r.ok, true, JSON.stringify(r.checks)); }
function refuses(r, code) {
  assert.equal(r.ok,false); assert.ok(r.checks.some(c => c.code === code), JSON.stringify(r.checks));
  assert.deepEqual(r.files,[]); assert.deepEqual(r.toolpaths,[]);
}
test('epoxy on a bold Ava V label publishes', async t => passes((await run(t)).result));
test('epoxy on a pocket publishes', async t => passes((await run(t, d => {
  Object.assign(d.layers[0], { operation:'pocket', tool:{kind:'flat',diameterMm:1}, depthMm:1 }); delete d.layers[0].depthLimitMm;
})).result));
test('finish publishes exactly', async t => {
  const {result,doc} = await run(t,d => { delete d.fills; d.finish={id:'ava-clear@1'}; });
  passes(result); assert.deepEqual(result.production,{fills:[],finish:doc.finish});
});
for (const kind of ['epoxy','paint']) test(kind+' requires maker policy', async t => {
  const {result,dir} = await run(t,(d,p) => { d.fills[0].kind=kind; delete p.fillPolicy; });
  refuses(result,'fill-policy-missing'); assert.ok(!fs.readdirSync(dir).some(f => f.endsWith('.nc')));
});
test('none requires no policy and copies exactly; production never changes program bytes', async t => {
  const baseline = await run(t,d => { delete d.fills; });
  for (const change of [d => {}, d => {d.fills[0].colour='#123456'; d.finish={id:'ava-satin@2'};},
    (d,p) => {d.fills=[{id:'explicit-none',layerId:'ava',outerPathIndex:0,kind:'none'}]; delete p.fillPolicy;}]) {
    const value = await run(t,change); passes(value.result);
    assert.deepEqual(value.programs,baseline.programs);
    assert.deepEqual(value.result.production,{fills:value.doc.fills,...(value.doc.finish?{finish:value.doc.finish}:{})});
  }
});
test('thin Ava script refuses epoxy despite large depth limit; paint passes', async t => {
  const thin = d => {d.layers[0].geometry=[box(0.6)];};
  const epoxy = await run(t,thin); refuses(epoxy.result,'fill-depth-insufficient');
  assert.ok(epoxy.result.checks.some(c => c.message.includes('ava-fill') && c.message.includes('component 0') && c.layer==='ava'));
  passes((await run(t,d => {thin(d); d.fills[0].kind='paint';})).result);
});
test('document minimum can raise maker minimum', async t => {
  refuses((await run(t,d => {d.fills[0].minCarveDepthMm=2;})).result,'fill-depth-insufficient');
});
test('each selected disjoint component proves its own depth', async t => {
  const {result} = await run(t,d => {
    d.layers[0].geometry=[box(2,-8),box(0.6,5)];
    d.fills.push({...d.fills[0],id:'thin-fill',outerPathIndex:1});
  });
  refuses(result,'fill-depth-insufficient');
  assert.deepEqual(result.checks.filter(c => c.code==='fill-depth-insufficient').map(c=>c.message.includes('thin-fill')), [true]);
});
test('depth-qualified V line without tolerance-sized area refuses', async t => {
  // 0.6-wide 60-degree V reaches 0.5196 at its medial line, but has
  // less than 0.04-wide qualified area at 0.51 mm depth.
  refuses((await run(t,d => {d.layers[0].geometry=[box(0.6)]; d.fills[0].kind='paint'; d.fills[0].minCarveDepthMm=0.51;})).result,'fill-depth-insufficient');
});
test('capped V with complete floor tool passes exactly at cap', async t => {
  const {result} = await run(t,d => {Object.assign(d.layers[0],{geometry:[box(6)],depthLimitMm:0.8,floorTool:{kind:'flat',diameterMm:1}});});
  passes(result); assert.ok(result.layers[0].uses.some(u=>u.role !== 'cut'));
});
for (const width of [0.6,2]) test('bowl-floor label uses local depth, width '+width, async t => {
  const {result} = await run(t,(d,p,tools) => {
    tools.push(bowlTool());
    d.layers.unshift({id:'bowl',operation:'bowl-pocket',tool:{kind:'bowl',diameterMm:12.7,cornerRadiusMm:3.175},depthMm:6,geometry:[rounded(90,60,10)]});
    Object.assign(d.layers[1],{startDepthMm:6,floorLayerId:'bowl',geometry:[box(width)]});
  });
  if(width===2) passes(result); else refuses(result,'fill-depth-insufficient');
});
test('pocket holes cannot supply area and nested islands are separate components', async t => {
  const {result} = await run(t,d => {
    Object.assign(d.layers[0],{operation:'pocket',tool:{kind:'flat',diameterMm:1},depthMm:0.8,
      geometry:[box(12),{closed:true,points:[[-4,-3],[-4,3],[4,3],[4,-3]]},
        {closed:true,points:[[-2,-1],[2,-1],[2,1],[-2,1]]}]});
    delete d.layers[0].depthLimitMm;
    d.fills.push({...d.fills[0],id:'island-fill',outerPathIndex:2});
  }); passes(result);
});
test('strict versioned positive maker policy', async t => {
  for (const policy of [null,{}, {id:'ava',epoxyMinDepthMm:0.8,paintMinDepthMm:0.3},
    {id:'ava@1',epoxyMinDepthMm:0,paintMinDepthMm:0.3}, {id:'ava@1',epoxyMinDepthMm:0.8,paintMinDepthMm:-1},
    {id:'ava@1',epoxyMinDepthMm:0.8,paintMinDepthMm:0.3,extra:true}]) {
    refuses((await run(t,(d,p)=>{p.fillPolicy=policy;})).result,'field-invalid');
  }
});
test('a pocket declared just below the effective minimum refuses', async t => {
  const {result} = await run(t,d => {
    Object.assign(d.layers[0],{operation:'pocket',tool:{kind:'flat',diameterMm:1},depthMm:0.7999});
    delete d.layers[0].depthLimitMm;
  }); refuses(result,'fill-depth-insufficient');
});
test('V cap below maker minimum refuses despite a broad floor', async t => {
  refuses((await run(t,d => {Object.assign(d.layers[0],{geometry:[box(6)],depthLimitMm:0.7,floorTool:{kind:'flat',diameterMm:1}});})).result,'fill-depth-insufficient');
});
