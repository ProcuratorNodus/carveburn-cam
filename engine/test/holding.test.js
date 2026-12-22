// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { holdingDesign, holdingTools, holdingProfile, runHolding } = require('./support/holding-data');
const { probe, flatProfile, fixtures, wallDistance } = require('./support/bowl-data');
const { readDesign } = require('../src/design');
const { validateProfile } = require('../src/profile');

test('Ava channel skin publishes bowl, floor label, channel, roundover, release', async t => {
  const { result, programs } = await runHolding(t);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.stage), ['clear','carve','channel','edge','release']);
  assert.equal(programs.length, 5);
  assert.deepEqual(result.files.map(f => f.name), ['1-ava-bowl-12.7.nc','2-ava-v.nc','3-ava-flat.nc','4-ava-roundover.nc','5-ava-flat.nc']);
  assert.deepEqual(result.holding, { mode: 'channel-skin', fixtureRecordId: 'synthetic-ava', verified: true });
  result.files.forEach((f, i) => {
    assert.deepEqual(f.dependsOn, result.files.slice(0,i).map(p => p.name));
    assert.equal(f.sha256, createHash('sha256').update(programs[i]).digest('hex'));
    assert.equal(programs[i].split('\n').map(l=>l.replace(/;.*/, '').trim()).find(Boolean),'G21');
  });
  const profile = holdingProfile();
  assert.equal(result.inputs.profileSha256, createHash('sha256').update(JSON.stringify(profile)).digest('hex'));
  skinOracle(result, holdingDesign());
  // Whole annulus probes: edge midpoints and normals, including curved corners.
  const edge = holdingDesign().layers[2].geometry[0].points, probes = [];
  for (let i=0; i<edge.length; i++) {
    const a=edge[i], b=edge[(i+1)%edge.length], dx=b[0]-a[0], dy=b[1]-a[1], n=Math.hypot(dx,dy);
    for (const d of [0.025,0.5,2,4,6,7.975]) probes.push([(a[0]+b[0])/2+d*dy/n,(a[1]+b[1])/2-d*dx/n]);
  }
  const channelOnly = { toolpaths: [result.toolpaths[2]] };
  for (const z of probe(channelOnly, flatProfile(6.35/2), probes)) assert.ok(Math.abs(z+23.4)<0.0001, String(z));
  // Product and stock outside the channel have no flat-channel removal.
  for (const z of probe(channelOnly, flatProfile(6.35/2), [[39.97,0],[0,39.97],[48.03,0],[0,48.03]])) assert.equal(z,0);
  const finalOnly = { toolpaths: [result.toolpaths[4]] };
  for (const z of probe(finalOnly, flatProfile(6.35/2), [[40.01,0],[0,40.01],[-40.01,0],[0,-40.01]])) assert.ok(z < -25.4);
  for (const z of probe(finalOnly, flatProfile(6.35/2), [[39.97,0],[0,39.97],[-39.97,0],[0,-39.97]])) assert.equal(z,0);
});

// Linear moves attain their lowest Z at an endpoint. Check both endpoints
// in the physical tip frame; every non-release segment preserves skin.
function skinOracle(result, doc) {
  const skinTop = -doc.blank.thicknessMm+doc.holding.skinMm;
  for (const [i,tp] of result.toolpaths.entries()) {
    const tool = result.files[i].tool;
    let previous = [0,0,0], plunges = 0;
    for (const move of tp.moves) for (const p of move.points) {
      if (move.kind === 'rapid' && p[2]<0) assert.fail('Rapid below stock');
      if (move.kind === 'cut' && result.files[i].stage !== 'release') {
        assert.ok(Math.min(previous[2],p[2]) >= skinTop-1e-9);
        if (tool.kind === 'roundover' && p[2]<previous[2] && p[2]<0) {
          const radius = tool.radiusMm+tool.tipDiameterMm/2;
          // Independent straight right-side entry: the whole cylinder fits.
          assert.ok(p[0]-radius>40 && p[0]+radius<40+doc.layers.find(l=>l.id==='channel').widthMm);
          assert.equal(p[0],previous[0]); assert.equal(p[1],previous[1]); plunges++;
        }
      }
      previous = p;
    }
    if (tool.kind === 'roundover') assert.ok(plunges>0);
  }
}

async function refusal(t, code, changeDoc = () => {}, changeTools = () => {}, changeProfile = () => {}) {
  const doc=holdingDesign(), tools=holdingTools(), profile=holdingProfile();
  changeDoc(doc); changeTools(tools); changeProfile(profile);
  const { result, dir, programs } = await runHolding(t, doc, tools, profile);
  assert.equal(result.ok,false);
  assert.ok(result.checks.some(c => c.code === code), JSON.stringify(result.checks));
  assert.deepEqual(result.files,[]); assert.deepEqual(result.toolpaths,[]); assert.deepEqual(programs,[]);
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
}
for (const [name,code,change] of [
  ['wrong channel id','holding-reference-invalid',d=>d.holding.channelLayerId='bowl'],
  ['wrong edge id','holding-reference-invalid',d=>d.holding.edgeLayerId='release'],
  ['wrong release id','holding-reference-invalid',d=>d.holding.releaseLayerId='bowl'],
  ['edge shifted','edge-boundary-mismatch',d=>d.layers[3].geometry[0].points.forEach(p=>p[0]=+(p[0]+0.1).toFixed(4))],
  ['release shifted','edge-boundary-mismatch',d=>d.layers[4].geometry[0].points.forEach(p=>p[0]=+(p[0]+0.1).toFixed(4))],
  ['skin equals stock','holding-region-removed',d=>d.holding.skinMm=d.blank.thicknessMm],
  ['skin below maker minimum','holding-region-removed',d=>d.holding.skinMm=1.9999],
  ['skin missing','field-invalid',d=>delete d.holding.skinMm],
  ['channel outside blank','geometry-outside-blank',d=>d.layers[2].widthMm=16],
  ['channel narrower than flat','edge-inaccessible',d=>d.layers[2].widthMm=6],
  ['channel enters retained product within matching tolerance','holding-region-removed',d=>d.layers[2].geometry[0].points.forEach(p=>p[0]=+(p[0]-0.01).toFixed(4))],
  ['unknown after','sequence-invalid',d=>d.layers[0].after=['unknown']],
  ['self after','sequence-invalid',d=>d.layers[2].after=['channel']],
  ['duplicate after','sequence-invalid',d=>d.layers[3].after=['channel','channel']],
  ['early release request','sequence-invalid',d=>d.layers[3].after=['release']],
  ['early channel request','sequence-invalid',d=>d.layers[1].after=['channel']],
  ['second release','operation-not-supported',d=>d.layers.push({...structuredClone(d.layers[4]),id:'second'})],
  ['inside through profile','operation-not-supported',d=>d.layers.push({...structuredClone(d.layers[4]),id:'inside',side:'inside'})],
  ['through drill','operation-not-supported',d=>d.layers.push({id:'hole',operation:'drill',through:true,tool:{kind:'drill'},geometry:[[20,20]]})],
  ['retained slug','operation-not-supported',d=>d.layers[4].geometry.push({closed:true,points:[[20,20],[20,21],[21,21],[21,20]]})],
  ['release tabs','operation-not-supported',d=>d.layers[4].tabs={heightMm:2,widthMm:8,spacingMm:40}],
  ['tabs-only holding','operation-not-supported',d=>d.holding={mode:'tabs',fixtureRequirement:'synthetic-ava'}],
  ['channel explicit depth','field-invalid',d=>d.layers[2].depthMm=23.4],
  ['channel through','field-invalid',d=>d.layers[2].through=true],
  ['channel tabs','field-invalid',d=>d.layers[2].tabs={heightMm:2,widthMm:8,spacingMm:40}],
  ['channel V tool','operation-not-supported',d=>d.layers[2].tool={kind:'v',angleDeg:90}],
]) test('holding refuses '+name, async t => refusal(t, code, change));

for (const [name,code,change] of [
  ['unverified fixture','holding-unverified',p=>p.fixtures[0].verified=false],
  ['missing skin minimum','holding-unverified',p=>delete p.fixtures[0].minSkinMm],
  ['missing release retention','holding-unverified',p=>delete p.fixtures[0].retainsAfterRelease],
  ['waste frame only','holding-unverified',p=>p.fixtures[0].retainsAfterRelease=false],
  ['negative minimum','field-invalid',p=>p.fixtures[0].minSkinMm=-2],
  ['nonboolean retention','field-invalid',p=>p.fixtures[0].retainsAfterRelease='true'],
]) test('fixture refuses '+name, async t => refusal(t,code,undefined,undefined,change));

test('legacy fixture records remain valid; new supplied fields are strict', () => {
  const p=holdingProfile(); delete p.fixtures[0].minSkinMm; delete p.fixtures[0].retainsAfterRelease;
  assert.equal(validateProfile(p),p);
  for (const value of [0,NaN,Infinity,'2',null]) {
    const q=structuredClone(p); q.fixtures[0].minSkinMm=value;
    assert.throws(()=>validateProfile(q),/minSkinMm/);
  }
});

test('full roundover envelope must fit, even though its contour fits', async t => {
  await refusal(t,'edge-inaccessible',d=>{d.layers[3].tool.tipDiameterMm=2;},tools=>{
    tools[1].tipDiameterMm=2;
  });
});
test('physical extension cannot touch the skin', async t => {
  await refusal(t,'holding-region-removed',d=>d.layers[3].tool.datum.tipBelowDatumMm=21,
    tools=>{ tools[1].datum.tipBelowDatumMm=21; tools[1].usableReachMm=25; });
});
test('deep product cuts cannot spend the holding skin budget', async t => {
  await refusal(t,'holding-region-removed',d=>{
    d.holding.skinMm=8;
    d.layers.push({id:'deep',operation:'engrave',depthMm:20,tool:{kind:'flat',diameterMm:6.35},
      geometry:[{closed:false,points:[[24,-3],[24,3]]}]});
  });
});
test('waste-side floor exemption never applies to a product pocket', async t => {
  await refusal(t,'depth-beyond-stock',d=>{ d.layers[0].depthMm=23.4; d.layers[1].startDepthMm=23.4; });
});
test('finite tip and physical extension enter a wider cleared channel', async t => {
  const doc=holdingDesign(), tools=holdingTools();
  doc.layers[2].widthMm=10;
  for (const tool of [doc.layers[3].tool,tools[1]]) {
    tool.tipDiameterMm=2; tool.datum.tipBelowDatumMm=2;
  }
  const {result}=await runHolding(t,doc,tools);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  skinOracle(result,doc);
});
test('channel roundover b=3.5 writes tip Z, clears rapids and preserves skin until release', async t => {
  const doc=holdingDesign(), tools=holdingTools(), profile=holdingProfile();
  // The tip is 0.025 mm above the skin. Counting b twice would refuse this.
  doc.holding.skinMm=18.7;
  doc.layers[0].depthMm=doc.layers[1].startDepthMm=3.5;
  doc.layers[2].widthMm=10;
  for (const tool of [doc.layers[3].tool,tools[1]]) {
    tool.tipDiameterMm=2; tool.datum.tipBelowDatumMm=3.5;
  }
  const {result,programs}=await runHolding(t,doc,tools,profile);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.stage),['clear','carve','channel','edge','release']);
  const edgeIndex=result.files.findIndex(f=>f.stage==='edge');
  const words=[...programs[edgeIndex].matchAll(/\bZ(-?[\d.]+)/g)].map(m=>Number(m[1]));
  assert.equal(Math.min(...words),-(tools[1].radiusMm+3.5));
  // Read the emitted words independently: all coordinates are physical-tip Z.
  for (const program of programs) {
    let previous=[0,0,0], laterals=0;
    for (const line of program.split('\n')) {
      const code=line.replace(/;.*/,''), next=previous.slice();
      for (const [i,axis] of ['X','Y','Z'].entries()) {
        const word=new RegExp(axis+'(-?[\\d.]+)').exec(code);
        if (word) next[i]=Number(word[1]);
      }
      if (/^G0\b/.test(code) && (next[0]!==previous[0] || next[1]!==previous[1])) {
        assert.ok(Math.min(previous[2],next[2])>=profile.clearanceMm.min);
        laterals++;
      }
      previous=next;
    }
    assert.ok(laterals>0);
  }
  skinOracle(result,doc);
  const skinTop=-doc.blank.thicknessMm+doc.holding.skinMm;
  const edgePoints=result.toolpaths[edgeIndex].moves.flatMap(m=>m.points);
  assert.ok(edgePoints.every(p=>p[2]>skinTop));
  const release=result.toolpaths.at(-1).moves.filter(m=>m.kind==='cut').flatMap(m=>m.points);
  assert.ok(release.some(p=>p[2]<-doc.blank.thicknessMm));
});
for (const b of [6.825,6.8251]) test('tip at or below channel skin refuses b='+b, async t => {
  await refusal(t,'holding-region-removed',d=>{
    d.holding.skinMm=15.4; d.layers[3].tool.datum.tipBelowDatumMm=b;
  },tools=>{tools[1].datum.tipBelowDatumMm=b;});
});
test('release references accept a contour mismatch within geometry tolerance', async t => {
  const doc=holdingDesign();
  doc.layers[4].geometry[0].points.forEach(p=>{p[0]=+(p[0]+0.019).toFixed(4);});
  const {result}=await runHolding(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
});
test('release honours an admitted zero-breakthrough profile at the stock bottom', async t => {
  const profile=holdingProfile(); profile.breakthroughMm=0;
  const {result}=await runHolding(t,undefined,undefined,profile);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  const depths=result.toolpaths.at(-1).moves.filter(m=>m.kind==='cut').flatMap(m=>m.points.map(p=>-p[2]));
  assert.equal(Math.max(...depths),25.4);
});
test('circular stock and product keep channel compensation outside the product', async t => {
  const doc=holdingDesign();
  doc.blank={shape:'circle',diameterMm:110,thicknessMm:25.4,material:'maple',origin:'center'};
  const {circle}=require('./support/bowl-data');
  for (const l of doc.layers.slice(2)) l.geometry=[circle(40,128)];
  const {result}=await runHolding(t,doc);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  skinOracle(result,doc);
});
test('channel output rounds toward thicker skin and respects fractional stepdown', async t => {
  const doc=holdingDesign(), tools=holdingTools();
  doc.holding.skinMm=2.00006; tools[2].materials.maple.stepdownMm=4.00006;
  const {result}=await runHolding(t,doc,tools);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  const depths=[...new Set(result.toolpaths[2].moves.filter(m=>m.kind==='cut').flatMap(m=>m.points.map(p=>-p[2])).filter(z=>z>0))].sort((a,b)=>a-b);
  assert.equal(depths.at(-1),23.3999);
  for (let i=1;i<depths.length;i++) assert.ok(depths[i]-depths[i-1]<=4.00006);
  skinOracle(result,doc);
});

test('same-stage after is stable; a cycle refuses', () => {
  const d=holdingDesign();
  const a={...structuredClone(d.layers[0]),id:'a'}, b={...structuredClone(a),id:'b',after:['a']};
  d.layers=[b,...d.layers,a];
  const {schedule}=require('../src/schedule');
  assert.deepEqual(schedule(d.layers.map(l=>({...l,toolId:l.id})), '0.2').flatMap(f=>f.layerIds), ['bowl','a','b','label','channel','edge','release']);
  a.after=['b'];
  assert.ok(readDesign(JSON.stringify(d)).checks.some(c=>c.code==='sequence-invalid'));
});

test('six stages preserve repeated bits and document-order-independent retention', async t => {
  const d=holdingDesign();
  const blind={id:'blind',operation:'profile',side:'on',depthMm:1,tool:{kind:'flat',diameterMm:6.35},
    geometry:[{closed:false,points:[[24,-4],[24,4]]}]};
  d.layers=[d.layers[4],d.layers[3],blind,d.layers[2],d.layers[1],d.layers[0]];
  const {result}=await runHolding(t,d);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.stage),['clear','carve','blind','channel','edge','release']);
  assert.deepEqual(result.files.map(f=>f.tool.id),['ava-bowl-12.7','ava-v','ava-flat','ava-flat','ava-roundover','ava-flat']);
});

test('complete section 10 key tray publishes all bowls, labels and holding stages', async t => {
  const doc=JSON.parse(fs.readFileSync(path.join(fixtures,'accept-key-tray-0.2.json')));
  const tools=holdingTools(), profile=holdingProfile();
  // Keep the worked geometry and recipes at their full size; use a synthetic
  // test window, as in the existing bowl-floor worked-example test.
  profile.workMm.x=profile.workMm.y=500; profile.jig.originMm=[250,250];
  profile.jig.xyWindowMm={minX:-200,maxX:200,minY:-200,maxY:200};
  profile.fixtures[0].id=doc.holding.fixtureRequirement;
  Object.assign(tools[0],{diameterMm:19.05,cornerRadiusMm:6.35}); tools[0].materials.maple.stepover=0.3;
  tools[3].diameterMm=12.7; tools[3].cutLengthMm=25;
  const {result,programs}=await runHolding(t,doc,tools,profile);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.stage),['clear','carve','channel','edge','release']);
  assert.equal(programs.length,5);
  assert.deepEqual(result.production,{fills:doc.fills,finish:doc.finish});
  for (const [i,tp] of result.toolpaths.entries()) {
    if (i===4) continue;
    for (const move of tp.moves) for (const p of move.points) assert.ok(p[2]>=-23.4-1e-9);
  }
  for (const l of result.layers) assert.equal(l.uses.length,1);
  const edge=doc.layers.find(l=>l.id==='edge').geometry;
  const actual=probe({toolpaths:[result.toolpaths[2]]},flatProfile(6.35/2),[[156,0],[-156,0],[0,156],[0,-156]]);
  assert.ok(actual.every(z=>Math.abs(z+23.4)<0.0001));
  assert.ok(wallDistance(edge,0,0)>0);
});
