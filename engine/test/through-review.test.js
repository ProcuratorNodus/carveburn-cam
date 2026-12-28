// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const channelResults = require('./golden/channel-skin-results.json');
const { holdingTools, holdingProfile, holdingDesign, runHolding } = require('./support/holding-data');
const { tabs, shift, cut, design, notch, slots, bridge, circle } = require('./support/through-review-data');
const { segments, raster } = require('./support/emitted-flat-oracle');
const run = (t,d,tools = holdingTools()) => runHolding(t,d,tools,holdingProfile());
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
// The golden hashes were recorded with a jig in the profile. Put that profile's
// digest back and drop the new placement block: no other byte may differ.
function beforeWorkArea(dir, profile = holdingProfile(), restore = () => {}) {
  const result = JSON.parse(fs.readFileSync(path.join(dir,'result.json')));
  restore(result);
  delete result.placement;
  const jig = {originMm:[100,100],xyWindowMm:{minX:-60,maxX:60,minY:-60,maxY:60}};
  result.inputs.profileSha256 = sha256(JSON.stringify(Object.fromEntries(Object.entries(profile)
    .flatMap(([key,value]) => key === 'maxFeed' ? [[key,value],['jig',jig]] : [[key,value]]))));
  return JSON.stringify(result,null,2) + '\n';
}
function refuses(o,code,layer) {
  assert.equal(o.result.ok,false,JSON.stringify(o.result.checks));
  assert.ok(o.result.checks.some(c => c.code === code && (!layer || c.layer === layer)),JSON.stringify(o.result.checks));
  assert.deepEqual(fs.readdirSync(o.dir),['result.json']);
}
function publishes(o) { assert.equal(o.result.ok,true,JSON.stringify(o.result.checks)); }
for (const nx of [-30,-10]) test(`a tab to a severed offcut does not hold the part: D4_topnotch_${nx}`,async t => {
  refuses(await run(t,notch(nx)),'part-unretained','part');
});
test('blank-edge corner scraps are freed regions, not four stock anchors: E01',async t => {
  const d = design([cut('coaster',circle(47,120),'outside',tabs(6,2,30))]);
  d.blank.widthMm = d.blank.heightMm = 100;
  const o = await run(t,d); refuses(o,'part-unretained','coaster');
  assert.ok(o.result.freedRegions.length >= 4,JSON.stringify(o.result.freedRegions));
});
test('severed notch offcuts appear even with a retaining fixture',async t => {
  const d = notch(-30); d.holding = {mode:'fixture',fixtureId:'synthetic-ava'};
  const o = await run(t,d); publishes(o);
  const actual = raster(d,o.programs);
  const stock = actual.components.toSorted((a,b) => b.edgeMm-a.edgeMm)[0];
  assert.notEqual(actual.at(0,0),stock.id,'NC raster must reproduce the loose part');
  assert.ok(o.result.freedRegions.length >= 2,'part and severed notch scrap must be listed');
});
test('a small triangular offcut cannot anchor the bulk part: D_offcut',async t => {
  const d = design([cut('part',{closed:true,points:[[-47,-47],[47,-47],[47,10],[10,47],[-47,47]]},'outside',tabs(8,2,40))]);
  d.blank.widthMm = d.blank.heightMm = 100;
  refuses(await run(t,d),'part-unretained','part');
});
for (const variant of ['tabs','fixture','onelayer']) test(`neighbouring outlines closer than the cutter refuse: C_gouge_${variant}`,async t => {
  const tab = variant === 'tabs' ? tabs() : null;
  const a = shift(circle(15,96),-16.5), b = shift(circle(15,96),16.5);
  const d = design(variant === 'onelayer' ? [cut('both',[a,b],'outside',null)] :
    [cut('left',a,'outside',tab),cut('right',b,'outside',tab)],variant !== 'tabs');
  const o = await run(t,d); refuses(o,'layer-conflict',variant === 'onelayer' ? 'both' : 'left');
});
test('nested outside profiles preserve the minimum web: H_nested_outside_wall',async t => {
  const o = await run(t,design([cut('A',circle(35,96)),cut('B',circle(28,96))]));
  refuses(o,'edge-web-too-thin','A');
});
test('one-layer neighbours preserve the web between emitted sweeps and products',async t => {
  for (const x of [18.5,20]) {
    const d = design([cut('both',[shift(circle(15,96),-x),shift(circle(15,96),x)],'outside',null)],true);
    const o = await run(t,d);
    if (x === 18.5) refuses(o,'edge-web-too-thin','both');
    else {
      publishes(o);
      const actual = raster(d,o.programs);
      assert.ok(actual.at(-5.5,0)); assert.ok(actual.at(5.5,0));
      assert.notEqual(actual.at(-20,0),actual.at(20,0));
    }
  }
});
test('one-layer counter sweep preserves its enclosing product web',async t => {
  const hole = circle(33,96); hole.points.reverse();
  const d = design([cut('O',[circle(35,96),hole],'outside',null)],true);
  refuses(await run(t,d),'edge-web-too-thin','O');
});
test('separated outlines still publish with intact products in the NC raster',async t => {
  const d = design([cut('left',shift(circle(15,96),-20)),cut('right',shift(circle(15,96),20))]);
  const o = await run(t,d); publishes(o);
  const actual = raster(d,o.programs);
  assert.equal(actual.at(-20,0),actual.at(-57,0));
  assert.equal(actual.at(20,0),actual.at(-57,0));
  // Check product material near the opposing edges, where gouging used to occur.
  assert.equal(actual.at(-5.5,0),actual.at(-20,0));
  assert.equal(actual.at(5.5,0),actual.at(20,0));
});
function fullDepthOrder(o,thickness,innerBound) {
  const cuts = segments(o.programs).filter(([a,b]) => Math.max(a[2],b[2]) <= -thickness &&
    Math.hypot(a[0]-b[0],a[1]-b[1]) > 0.001);
  const inner = ([a,b]) => [a,b].every(p => Math.max(Math.abs(p[0]),Math.abs(p[1])) < innerBound);
  const lastInner = cuts.findLastIndex(inner), firstOuter = cuts.findIndex(c => !inner(c));
  assert.ok(lastInner >= 0 && firstOuter > lastInner,`full-depth inner index ${lastInner}; outer ${firstOuter}`);
}
test('a hole inside a region framed by several slots runs first: E_slots',async t => {
  const d = slots(), o = await run(t,d); publishes(o); fullDepthOrder(o,d.blank.thicknessMm,10);
});
test('a hole framed by a C and bridge runs first: O06',async t => {
  const d = bridge(), o = await run(t,d); publishes(o); fullDepthOrder(o,d.blank.thicknessMm,10);
});
test('freed-cell prerequisites reject a cycle',async t => {
  const d = slots(); d.layers.at(-1).after = ['d'];
  refuses(await run(t,d),'sequence-invalid');
});
for (const [ow,oh,cw,ch,r] of [[8,2,8,3,12],[8,3,8,2,12],[4,2,8,2,12],[8,2,4,2,12],[6,2,8,2,16]]) {
  test(`counter tabs taller or wider than the outline tabs publish: ${ow}x${oh}, ${cw}x${ch}, r${r}`,async t => {
    const d = design([cut('outline',circle(35,96),'outside',tabs(ow,oh)),cut('counter',circle(r,96),'inside',tabs(cw,ch))]);
    const o = await run(t,d); publishes(o);
    const actual = raster(d,o.programs);
    assert.ok(actual.at(0,0));
    assert.equal(actual.at(0,0),actual.at(25,0));
    assert.equal(actual.at(0,0),actual.at(-57,0),'counter must reach stock in emitted NC');
  });
}
test('rounded O counter tabs use their own height: H01',async t => {
  const {rounded} = require('./support/bowl-data');
  const d = design([cut('outline',rounded(60,80,25),'outside',tabs(8,1.5,35)),
    cut('counter',rounded(24,44,11),'inside',tabs(6,3,20))]);
  d.blank.widthMm = d.blank.heightMm = 140;
  const o = await run(t,d); publishes(o);
  const actual = raster(d,o.programs);
  assert.ok(actual.at(0,0));
  assert.equal(actual.at(0,0),actual.at(-67,0));
});
test('one-layer O listed outline first cuts its counter to full depth first',async t => {
  const counter = circle(12,96); counter.points.reverse();
  const d = design([cut('O',[circle(35,96),counter])]);
  const o = await run(t,d); publishes(o); fullDepthOrder(o,d.blank.thicknessMm,15);
});
test('designs without through cuts omit freedRegions',async t => {
  for (const fixture of [false,true]) {
    const d = design([{id:'mark',operation:'pocket',depthMm:2,tool:{kind:'flat',diameterMm:6.35},geometry:[circle(10,72)]}],fixture);
    const o = await run(t,d); publishes(o);
    assert.equal(Object.hasOwn(o.result,'freedRegions'),false);
  }
});
test('legacy no-through refusal result is byte-identical including diagnostic order',async t => {
  const {designFor} = require('./support/bowl-data');
  const d = designFor(circle(10));
  d.layers = [{id:'clear',operation:'pocket',depthMm:1,tool:{kind:'flat',diameterMm:6.35},geometry:[circle(10,96)]},
    {id:'tiny',operation:'profile',side:'inside',depthMm:1,tool:{kind:'flat',diameterMm:6.35},geometry:[shift(circle(1,96),25)]}];
  const profile = holdingProfile(); profile.post.startGcode += '\nG0 X1000 Z5';
  const o = await runHolding(t,d,holdingTools(),profile); refuses(o,'feature-narrower-than-tool');
  // The one intended difference: the jig window's per-line refusals are gone,
  // and one outside-work-area check, last, says the start snippet is too wide.
  const windowRefusals = result => {
    const wide = result.checks.pop();
    assert.equal(wide.code,'outside-work-area');
    result.checks.splice(2,0,...[4,10,11].map(line => ({code:'program-unsafe',severity:'error',
      message:`File 1: Line ${line}: XY outside the jig window`})));
  };
  assert.equal(sha256(beforeWorkArea(o.dir,profile,windowRefusals)), channelResults.sha256['legacy-refusal-result.json']);
});
for (const small of [false,true]) test(`channel-skin result is byte-identical: ${small ? 'v02_channel_skin_small' : 'v02_channel_skin'}`,async t => {
  const d = holdingDesign();
  if (small) {
    d.holding.skinMm = 3; d.layers = d.layers.filter(l => l.id !== 'label');
    const { rounded } = require('./support/bowl-data');
    for (const l of d.layers) if (l.id !== 'bowl') l.geometry = [rounded(66,60,10)];
  }
  const o = await run(t,d); publishes(o);
  assert.equal(Object.hasOwn(o.result,'freedRegions'),false);
  const name = small ? 'channel-skin-small-result.json' : 'channel-skin-result.json';
  assert.equal(sha256(beforeWorkArea(o.dir)), channelResults.sha256[name],`complete result.json bytes must match ${channelResults.revision}`);
});
