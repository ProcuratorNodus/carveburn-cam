// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const { rounded } = require('./support/bowl-data');
const { cut, design, tabs } = require('./support/through-review-data');
const { runHolding, holdingTools, holdingProfile } = require('./support/holding-data');

function sign() {
  const doc = design([cut('sign', rounded(279.4,177.8,12.7), 'outside', tabs(6,2,80))]);
  Object.assign(doc.blank, {widthMm:304.8,heightMm:203.2});
  return doc;
}
async function run(t, doc) {
  const profile = holdingProfile();
  profile.workMm.x = profile.workMm.y = 400;
  return runHolding(t,doc,holdingTools(),profile);
}
test('large tabbed 0.2 sign: the smaller frame is stock and only the part is freed', async t => {
  const {result, programs} = await run(t,sign());
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.freedRegions.length,1);
  assert.ok(result.freedRegions[0].areaMm2 > 49000);
  assert.deepEqual(result.freedRegions[0].heldBy,{mode:'tabs',layerIds:['sign']});
  assert.ok(programs.length > 0);
});

test('a residual frame just over one kerf wide anchors sound tabs', async t => {
  const doc = sign();
  // 12.8 mm inset minus 6.35 mm kerf leaves a 6.45 mm frame.
  Object.assign(doc.blank,{widthMm:305,heightMm:203.4});
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(result.freedRegions.length,1);
  assert.equal(result.freedRegions[0].heldBy.mode,'tabs');
});
test('an almost consumed frame is stock but does not bypass the tab width proof', async t => {
  const doc = sign();
  Object.assign(doc.blank,{widthMm:292.2,heightMm:190.6}); // 0.05 mm residual frame
  const {result} = await run(t,doc);
  assert.equal(result.ok,false);
  assert.equal(result.freedRegions.length,1,'the frame is stock even when too thin for these tabs');
  assert.equal(result.freedRegions[0].heldBy,null);
  assert.ok(result.checks.some(c => c.code === 'part-unretained'));
});
const { rect, circle } = require('./support/through-review-data');
test('kerfs running off two sides leave no piece with half the blank edge', async t => {
  const doc = design([cut('part',rect(-49.5,-40,99,80),'outside',tabs(6,2,30))]);
  doc.blank.widthMm = doc.blank.heightMm = 100;
  const {result,programs} = await run(t,doc);
  assert.equal(result.ok,false);
  assert.ok(result.checks.some(c => c.code === 'part-unretained'));
  assert.ok(result.freedRegions.length >= 3);
  assert.ok(result.freedRegions.every(r => r.heldBy === null));
  assert.deepEqual(programs,[]);
});
test('a circular blank anchors a larger circular product through its smaller frame', async t => {
  const doc = design([cut('part',circle(145,180),'outside',tabs(6,2,80))]);
  doc.blank = {shape:'circle',diameterMm:330,thicknessMm:8,origin:'center',material:'maple'};
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(result.freedRegions.length,1);
  assert.equal(result.freedRegions[0].heldBy.mode,'tabs');
});
test('two large parts share one smaller frame, whose holes do not count as blank edge', async t => {
  const doc = design([cut('left',rect(-80,-45,70,90),'outside',tabs(6,2,40)),
    cut('right',rect(10,-45,70,90),'outside',tabs(6,2,40))]);
  Object.assign(doc.blank,{widthMm:180,heightMm:110});
  const {result} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.freedRegions.map(r => r.layer),['left','right']);
  assert.ok(result.freedRegions.every(r => r.heldBy.mode === 'tabs'));
});

// Isolate the strict threshold from cutter discretisation: a synthetic swept
// strip cuts the blank in two. The bottom piece has exactly 200 mm of 400 mm
// perimeter at y=0, and two grid units more at y=0.0001.
const { releaseCells } = require('../src/holding');
function splitAt(y) {
  const doc = design([]);
  doc.blank.widthMm = doc.blank.heightMm = 100;
  const sweep = rect(-51,y,102,2).points.map(([x,y]) => ({X:Math.round(x*10000),Y:Math.round(y*10000)}));
  const job = {layer:cut('split',rect(-51,y,102,2)),cuts:[]};
  return releaseCells(doc,new Map([['split',job]]),() => [sweep]);
}
test('exactly half the blank edge is not stock; one grid unit beyond half is', () => {
  assert.equal(splitAt(0).stock,null);
  assert.ok(splitAt(0.0001).stock);
  assert.equal(splitAt(-1).stock,null);
});

test('MEASURE ONLY: 0.1 admits a near-edge outline with tabs reaching no frame', async t => {
  const doc = design([cut('part',rect(-49.5,-49.5,99,99),'outside',tabs(6,2,30))]);
  doc.version = '0.1';
  doc.blank.widthMm = doc.blank.heightMm = 100;
  const {result,programs} = await run(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(Object.hasOwn(result,'freedRegions'),false);
  assert.ok(programs.length);
});

test('a one-grid-unit kerf at the blank edge leaves no contact', () => {
  const doc = design([]);
  doc.blank.widthMm = doc.blank.heightMm = 100;
  const outer = rect(-51,-51,102,102).points;
  const inner = rect(-49.9999,-49.9999,99.9998,99.9998).points.reverse();
  const sweep = [outer,inner].map(path => path.map(([x,y]) => ({X:Math.round(x*10000),Y:Math.round(y*10000)})));
  const job = {layer:cut('edge',rect(-50,-50,100,100)),cuts:[]};
  assert.equal(releaseCells(doc,new Map([['edge',job]]),() => sweep).stock,null);
});
