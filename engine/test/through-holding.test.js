// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { readDesign } = require('../src/design');
const { schedule } = require('../src/schedule');
const { holdingTools, holdingProfile, runHolding } = require('./support/holding-data');
const { designFor, circle } = require('./support/bowl-data');

const tabs = () => ({ spacingMm: 35, widthMm: 8, heightMm: 2 });
const cut = (id, radius, side = 'outside', tabbed = true) => ({ id, operation: 'profile',
  side, through: true, tool: { kind: 'flat', diameterMm: 6.35 }, geometry: [circle(radius, 96)],
  ...(tabbed ? { tabs: tabs() } : {}) });
function coaster(tabbed = true) {
  const doc = designFor(circle(35));
  doc.blank.thicknessMm = 8;
  doc.layers = [cut('outline', 35, 'outside', tabbed)];
  return doc;
}
function fixture(doc) { doc.holding = { mode: 'fixture', fixtureId: 'synthetic-ava' }; return doc; }
async function run(t, doc, profile = holdingProfile()) {
  return runHolding(t, doc, holdingTools(), profile);
}
function refused(output, code, layer) {
  assert.equal(output.result.ok, false, JSON.stringify(output.result.checks));
  const check = output.result.checks.find(c => c.code === code && (!layer || c.layer === layer));
  assert.ok(check, JSON.stringify(output.result.checks));
  if (code === 'part-unretained') assert.ok(check.at?.length === 2 && check.at.every(Number.isFinite));
  assert.deepEqual(fs.readdirSync(output.dir), ['result.json']);
  assert.deepEqual(output.result.files, []);
  assert.deepEqual(output.result.toolpaths, []);
}

test('0.2 coaster outline with tabs publishes and records held area', async t => {
  const doc = coaster();
  assert.ok(readDesign(JSON.stringify(doc)).doc);
  const { result, dir, programs } = await run(t, doc);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.freedRegions.length, 1);
  const region = result.freedRegions[0];
  assert.equal(region.layer, 'outline');
  assert.ok(region.areaMm2 > 3800 && region.areaMm2 < 3850);
  assert.deepEqual(region.heldBy, { mode: 'tabs', layerIds: ['outline'] });
  assert.ok(programs[0].includes('Z-6.0000'));
  assert.deepEqual(JSON.parse(fs.readFileSync(dir + '/result.json')).freedRegions, result.freedRegions);
});
test('0.2 bare outline refuses part-unretained even if profile has an undeclared fixture', async t => {
  const output = await run(t, coaster(false));
  refused(output, 'part-unretained', 'outline');
  assert.ok(output.result.checks.some(c => c.code === 'holding-required'));
});
test('0.2 verified declared retaining fixture publishes an outline without tabs', async t => {
  const { result, dir } = await run(t, fixture(coaster(false)));
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.freedRegions[0].heldBy, { mode: 'fixture', fixtureRecordId: 'synthetic-ava' });
  const execution = JSON.parse(fs.readFileSync(dir + '/execution.json'));
  assert.equal(execution.fixture.retainsAfterRelease, true);
});
for (const bad of ['unverified', 'nonretaining', 'unknown']) test('fixture does not retain: ' + bad, async t => {
  const doc = fixture(coaster(false)), profile = holdingProfile();
  if (bad === 'unverified') profile.fixtures[0].verified = false;
  if (bad === 'nonretaining') profile.fixtures[0].retainsAfterRelease = false;
  if (bad === 'unknown') doc.holding.fixtureId = 'missing-ava';
  refused(await run(t, doc, profile), 'part-unretained', 'outline');
});
for (const [counterTabs, retaining] of [[false, false], [true, false], [false, true]]) {
  test(`letter O: counter tabs=${counterTabs}, retaining fixture=${retaining}`, async t => {
    const doc = coaster();
    doc.layers.push(cut('counter', 12, 'inside', counterTabs));
    if (retaining) fixture(doc);
    const output = await run(t, doc);
    if (!counterTabs && !retaining) { refused(output, 'part-unretained', 'counter'); return; }
    const { result } = output;
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.equal(result.freedRegions.length, 2);
    assert.ok(result.freedRegions.every(r => r.areaMm2 > 0 && r.heldBy));
    const core = result.freedRegions.find(r => r.layer === 'counter');
    assert.ok(core.areaMm2 > 90 && core.areaMm2 < 110);
    assert.equal(core.heldBy.mode, retaining ? 'fixture' : 'tabs');
    assert.ok(result.layers.find(l => l.id === 'counter').uses[0].file <= result.layers[0].uses[0].file);
    const files = result.files.filter(f => f.stage === 'release');
    assert.ok(files.length);
  });
}
test('inside counter tabs cannot hold an untabbed outside release', async t => {
  const doc = coaster(false); doc.layers.push(cut('counter', 12, 'inside'));
  refused(await run(t, doc), 'part-unretained', 'outline');
});
test('inside-only through cuts also require retention', async t => {
  const doc = coaster(false); doc.layers = [cut('counter', 12, 'inside', false)];
  refused(await run(t, doc), 'part-unretained', 'counter');
});
test('multiple disjoint outside releases each need tabs or the declared fixture', async t => {
  const doc = coaster();
  doc.layers = [cut('left', 12), cut('right', 12)];
  doc.layers[0].geometry[0].points.forEach(p => { p[0] = +(p[0]-25).toFixed(4); });
  doc.layers[1].geometry[0].points.forEach(p => { p[0] = +(p[0]+25).toFixed(4); });
  const output = await run(t, doc);
  assert.equal(output.result.ok, true, JSON.stringify(output.result.checks));
  assert.equal(output.result.freedRegions.length, 2);
  delete doc.layers[1].tabs;
  refused(await run(t, doc), 'part-unretained', 'right');
});
test('multiple contours in one through layer include every counter', async t => {
  const doc = fixture(coaster(false));
  const hole = circle(12, 96); hole.points.reverse();
  doc.layers[0].geometry.push(hole);
  const { result } = await run(t, doc);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.freedRegions.length, 2);
});
test('release scheduler puts nested through cuts and their internal work first', () => {
  const doc = coaster();
  doc.layers.push(cut('counter', 12, 'inside'), { id: 'mark', operation: 'profile', side: 'on',
    depthMm: 1, tool: {kind:'flat',diameterMm:6.35}, geometry: [{ closed: false, points: [[-1,0],[1,0]] }] });
  const plan = doc.layers.map(l => ({ ...l, toolId: l.toolId ?? l.id }));
  assert.deepEqual(schedule(plan, '0.2').flatMap(f => f.layerIds), ['mark', 'counter', 'outline']);
  doc.layers[1].after = ['outline'];
  assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'sequence-invalid'));
});
test('tabs keep stock-height validation in 0.2', async t => {
  const doc = coaster(); doc.layers[0].tabs.heightMm = 8.0001;
  refused(await run(t, doc), 'field-invalid', 'outline');
});
test('tabs require surrounding material inside the declared blank', async t => {
  const doc = coaster();
  doc.blank = {shape:'circle',diameterMm:70,thicknessMm:8,origin:'center',material:'maple'};
  refused(await run(t, doc), 'part-unretained', 'outline');
});
test('another operation cannot shave the requested holding height off the tabs', async t => {
  const doc = coaster();
  doc.limits = {minFloorMm:0.5};
  doc.layers.push({id:'tab-shaver',operation:'profile',side:'on',depthMm:7,
    tool:{kind:'flat',diameterMm:6.35},geometry:structuredClone(doc.layers[0].geometry)});
  refused(await run(t, doc), 'part-unretained', 'outline');
});
test('crossing through profiles record every enclosed cell with a retaining fixture', async t => {
  const doc = fixture(coaster(false));
  const square = (x,y,w,h) => ({closed:true,points:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]]});
  doc.layers[0].geometry = [square(-25,-15,35,30)];
  const other = cut('crossing',12,'outside',false);
  other.geometry = [square(-10,-25,35,50)];
  doc.layers.push(other);
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.ok(result.freedRegions.length >= 3,JSON.stringify(result.freedRegions));
  assert.ok(result.freedRegions.every(r => r.areaMm2 > 0 && r.heldBy.mode === 'fixture'));
});
test('emitted release files and prerequisites put counter work before the outside cut', async t => {
  const doc = fixture(coaster(false)), tools = holdingTools();
  tools.push({...structuredClone(tools[2]),id:'ava-fine',diameterMm:2});
  const counter = cut('counter',12,'inside',false);
  counter.tool.diameterMm = 2;
  doc.layers.push(counter,{id:'counter-mark',operation:'profile',side:'on',depthMm:1,
    tool:{kind:'flat',diameterMm:2},geometry:[{closed:false,points:[[-1,0],[1,0]]}]});
  const {result} = await runHolding(t,doc,tools);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id),['ava-fine','ava-fine','ava-flat']);
  assert.deepEqual(result.files.map(f => f.stage),['blind','release','release']);
  assert.deepEqual(result.files[2].dependsOn,result.files.slice(0,2).map(f => f.name));
});
test('tabs on a multi-contour release retain both the outline and its counter', async t => {
  const doc = coaster();
  const hole = circle(12,96); hole.points.reverse();
  doc.layers[0].geometry.push(hole);
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(result.freedRegions.length,2);
  assert.ok(result.freedRegions.every(r => r.heldBy.mode === 'tabs'));
});
test('fixture holding fields are strict and remain unavailable to design 0.1', () => {
  for (const holding of [{mode:'fixture'},{mode:'fixture',fixtureId:''},
    {mode:'fixture',fixtureId:'synthetic-ava',fixtureRequirement:'synthetic-ava'}]) {
    const doc = coaster(); doc.holding = holding;
    assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid'));
  }
  const doc = fixture(coaster(false)); doc.version = '0.1';
  assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid'));
});
test('one counter layer inside two separate outlines precedes both releases', () => {
  const shift = (path,x) => ({...path,points:path.points.map(([px,py]) => [+(px+x).toFixed(4),py])});
  const left = cut('left',20), right = cut('right',20), counters = cut('counters',8,'inside');
  left.geometry = [shift(left.geometry[0],-25)];
  right.geometry = [shift(right.geometry[0],25)];
  counters.geometry = [shift(counters.geometry[0],-25),shift(counters.geometry[0],25)];
  const plan = [left,right,counters].map(l => ({...l,toolId:l.id}));
  assert.deepEqual(schedule(plan,'0.2').flatMap(f => f.layerIds),['counters','left','right']);
  const doc = fixture(coaster(false)); doc.layers = [left,right,counters];
  counters.after = ['left'];
  assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'sequence-invalid'));
});
