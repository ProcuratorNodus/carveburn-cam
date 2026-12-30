// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const baseline = require('./fixtures/direction-base.json').kinds;
const hash = text => createHash('sha256').update(text).digest('hex');
const { readProgram, signature } = require('./support/winding');
const { holdingDesign, holdingTools, runHolding } = require('./support/holding-data');
const { designFor, circle } = require('./support/bowl-data');
function fixtures() {
  const holding = holdingDesign();
  const out = [{name:'holding',doc:holding,kinds:['bowl rings','V-carve','perimeter channel','edge roundover','release'],signs:[1,0,-1,-1,-1]}];
  for (const side of ['outside','inside']) {
    const doc=designFor(circle(25,96));
    doc.layers=[{id:'profile',operation:'profile',side,depthMm:2,tool:{kind:'flat',diameterMm:6.35},geometry:[circle(25,96)]}];
    out.push({name:side+' profile',doc,kinds:[side+' profile'],signs:[side==='outside'?-1:1]});
  }
  const doc=designFor(circle(25,96)); doc.blank.thicknessMm=8;
  doc.layers=[{id:'tabs',operation:'profile',side:'outside',through:true,tool:{kind:'flat',diameterMm:6.35},geometry:[circle(25,96)],tabs:{spacingMm:35,widthMm:8,heightMm:2}}];
  out.push({name:'tabbed through',doc,kinds:['tabbed through'],signs:[-1]});
  const pocket=designFor(circle(25,96));
  const neck={closed:true,points:[[-20,-10],[-5,-10],[-5,-1],[5,-1],[5,-10],[20,-10],[20,10],[5,10],[5,1],[-5,1],[-5,10],[-20,10]]};
  pocket.layers=[6.35,1.5875].map((d,i)=>({id:'p'+i,operation:'pocket',depthMm:2,tool:{kind:'flat',diameterMm:d},geometry:[neck],...(i?{restOf:'p0'}:{})}));
  out.push({name:'pocket',doc:pocket,kinds:['pocket walls and rings','rest-tier rings'],signs:[1,1]});
  return out;
}
const tools=holdingTools(); tools.push({...structuredClone(tools[2]),id:'ava-small',diameterMm:1.5875});
for (const fixture of fixtures()) test(fixture.name+' climbs on the kept wall',async t=>{
  const output=await runHolding(t,fixture.doc,tools);
  assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
  for (const [i,program] of output.programs.entries()) await t.test(fixture.kinds[i], () => {
    const kind=fixture.kinds[i], laps=readProgram(program).laps;
    const counts={cw:laps.filter(a=>a<0).length,ccw:laps.filter(a=>a>0).length};
    t.diagnostic(kind+': '+JSON.stringify(counts));
    const base = baseline[kind];
    assert.equal(laps.length,base.laps,kind+' base lap count');
    if (fixture.signs[i]) {
      assert.ok(laps.length,kind+' has closed laps');
      assert.ok(laps.every(a=>Math.sign(a)===fixture.signs[i]),kind+' climb');
    }
    assert.equal(hash(signature(program).join('\n')),base.segmentsSha256,kind+' base XYZ segment multiset');
    assert.deepEqual(readProgram(program).plunges,base.plunges,kind+' ordered base plunge XY');
    assert.ok(Math.abs(output.result.files[i].estimateMin-base.estimate)<1e-10,kind+' base estimate');
    if (!['perimeter channel','edge roundover','release'].includes(kind))
      assert.equal(hash(program),base.programSha256,kind+' base bytes');

  });

});
test('probe tessellates both arc directions and splits repeated laps',()=>{
  for(const [g,sign] of [['G2',-1],['G3',1]]) {
    const p='G0 X1 Y0 Z1\nG1 Z-1\n'+`${g} X1 Y0 I-1 J0\n${g} X1 Y0 I-1 J0\n`;
    const laps=readProgram(p).laps;
    assert.equal(laps.length,2);
    for(const area of laps) assert.ok(Math.abs(area-sign*Math.PI)<0.001);
  }
});

for (const fixture of fixtures()) test(fixture.name+' conventional reverses the same walks',async t=>{
  const climb=await runHolding(t,fixture.doc,tools);
  fixture.doc.layers.forEach(layer => { if (layer.operation !== 'v-carve') layer.direction = 'conventional'; });
  const conventional=await runHolding(t,fixture.doc,tools);
  assert.equal(conventional.result.ok,true,JSON.stringify(conventional.result.checks));
  assert.equal(conventional.programs.length,climb.programs.length,'same program count');
  for(const [i,program] of conventional.programs.entries()) {
    const kind=fixture.kinds[i], laps=readProgram(program).laps;
    if(fixture.signs[i]) {
      assert.ok(laps.length,kind+' closed laps');
      assert.ok(laps.every(a=>Math.sign(a)===-fixture.signs[i]),kind+' conventional');
      assert.deepEqual(signature(program),signature(climb.programs[i]),kind+' same XYZ segments');
      assert.ok(Math.abs(conventional.result.files[i].estimateMin-climb.result.files[i].estimateMin)<1e-10);
    } else assert.equal(program,climb.programs[i]);
  }
});

// These documents enter through readDesign in runHolding; no worker result is injected.
const { readDesign } = require('../src/design');
const { rect, cut, design } = require('./support/through-review-data');
const { assertSameData } = require('./support/same-output');
function keptWallFixtures() {
  const rows = [];
  for (const operation of ['pocket', 'bowl-pocket']) {
    const island = circle(operation === 'pocket' ? 25 : 15,96); island.points.reverse();
    const doc = designFor([circle(35,96), island], {depthMm:operation === 'pocket' ? 2 : 8});
    Object.assign(doc.layers[0], {operation, ...(operation === 'pocket' ? {tool:{kind:'flat',diameterMm:6.35}} : {})});
    rows.push({name:operation+' island', doc, mixed:true});
  }
  const counter = circle(12,96); counter.points.reverse();
  rows.push({name:'clockwise counter through profile', doc:design([cut('Ava',[circle(35,96),counter])]), mixed:true});
  const collapsed = designFor(rect(0,0,12,8), {depthMm:1.5});
  collapsed.layers = [{id:'Ava',operation:'pocket',depthMm:1.5,tool:{kind:'flat',diameterMm:4},
    geometry:[{closed:true,points:[[0,0],[8,0],[8,4],[12,4],[12,8],[0,8]]}]}];
  rows.push({name:'collapsedPocket',doc:collapsed,sign:1,collapsed:true});
  const floor = designFor(rect(-12,-12,24,24));
  floor.layers = [{id:'Ava',operation:'v-carve',tool:{kind:'v',angleDeg:90},depthLimitMm:2,
    floorTool:{kind:'flat',diameterMm:6.35},geometry:[rect(-12,-12,24,24)]}];
  rows.push({name:'V floor pocket',doc:floor,sign:1,floor:true});
  rows.push({name:'inside tabbed through',doc:design([cut('Ava',circle(25,96),'inside')]),sign:1});
  return rows;
}
for (const row of keptWallFixtures()) test(row.name+' measures kept-wall climb', async t => {
  assert.deepEqual(readDesign(JSON.stringify(row.doc)).checks, []);
  let calls = 0;
  if (row.collapsed) {
    const pocket = require('../src/pocket'), original = pocket.collapsedPocket;
    t.mock.method(pocket,'collapsedPocket',(...args) => { calls++; return original(...args); });
  }
  const rowTools = [...tools, {...structuredClone(tools[2]),id:'ava-four',diameterMm:4}];
  const output = await runHolding(t,row.doc,rowTools);
  assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
  if (row.collapsed) assert.ok(calls > 0,'supported document reached collapsedPocket');
  const index = row.floor ? output.result.files.findIndex(f => f.tool.kind === 'flat') : 0;
  assert.ok(index >= 0,'wall program published');
  if (row.floor) assert.ok(output.result.layers[0].uses.some(u => u.role === 'floor'),'internal V floor reached');
  const program = output.programs[index], laps = readProgram(program).laps;
  assert.ok(signature(program).length,'emitted XYZ segments');
  const cw = laps.filter(a => a < 0).length, ccw = laps.filter(a => a > 0).length;
  t.diagnostic(JSON.stringify({cw,ccw}));
  assert.ok(laps.length,'closed kept-wall laps');
  if (row.mixed) {
    // Island/counter loops enclose less area than the outer wall loops.
    // Islands: CW; pocket outer holes: CCW. Through: counter CCW, outline CW.
    const through = row.doc.layers[0].operation === 'profile';
    assert.ok(cw > 0 && ccw > 0,'both retained walls measured');
    const small = through ? laps.filter(a => a > 0) : laps.filter(a => a < 0);
    const large = through ? laps.filter(a => a < 0) : laps.filter(a => a > 0);
    assert.ok(Math.max(...small.map(Math.abs)) < Math.min(...large.map(Math.abs)), 'inner wall winding distinguished by enclosed area');
  } else assert.ok(laps.every(a => Math.sign(a) === row.sign),'kept wall climb');
});
for (const placement of ['auto','fixed']) for (const side of ['outside','inside'])
  test(placement+' placement tabs '+side+' conventional keeps bridges and plunges', async t => {
    const tabs = {placement,widthMm:6,heightMm:2,minPartWidthMm:12.7,
      ...(placement === 'fixed' ? {at:[[0,25],[0,-25]]} : {})};
    const doc = design([cut('Ava',circle(25,96),side,tabs)]);
    const climb = await runHolding(t,doc,tools);
    assert.equal(climb.result.ok,true,JSON.stringify(climb.result.checks));
    doc.layers[0].direction = 'conventional';
    const conventional = await runHolding(t,doc,tools);
    assert.equal(conventional.result.ok,true,JSON.stringify(conventional.result.checks));
    assert.equal(conventional.programs.length,climb.programs.length,'same program count');
    assertSameData(conventional.result.freedRegions,climb.result.freedRegions,'same freed regions');
    assertSameData(conventional.result.tabs,climb.result.tabs,'same physical tab placements');
    for (const [i,program] of conventional.programs.entries()) {
      const actual = readProgram(program), before = readProgram(climb.programs[i]);
      assert.ok(before.entries.length > 0,'entry plunges measured separately from tab descents');
      assert.deepEqual(actual.entries,before.entries,'same ordered entry plunge XY');
      assert.deepEqual(signature(program),signature(climb.programs[i]),'same XYZ segments including raised bridges');
      assert.ok(actual.laps.length > 0);
      assert.ok(actual.laps.every(a => Math.sign(a) === (side === 'outside' ? 1 : -1)),'conventional winding');
      assert.ok(Math.abs(conventional.result.files[i].estimateMin-climb.result.files[i].estimateMin)<1e-10,'same estimate');
    }
  });

test('entry probe distinguishes the stock plunge from a tab descent', () => {
  const program = 'G0 X1 Y0 Z5\nG1 Z0\nG1 Z-8\nG1 X2\nG1 Z-6\nG1 X3\nG1 Z-8\n';
  const measured = readProgram(program);
  assert.deepEqual(measured.entries, [[1,0]]);
  assert.deepEqual(measured.plunges, [[1,0],[1,0],[3,0]]);
});

const directional = layer => ['pocket','bowl-pocket','perimeter-channel','edge-roundover'].includes(layer.operation) || layer.operation === 'profile' && layer.side !== 'on';
for (const fixture of fixtures()) for (const direction of ['climb','conventional'])
  test(fixture.name+' reader accepts '+direction, () => {
    fixture.doc.layers.filter(directional).forEach(layer => { layer.direction = direction; });
    assert.deepEqual(readDesign(JSON.stringify(fixture.doc)).checks, []);
  });
for (const value of ['CLIMB','',null,0,true,{},[]]) test('reader refuses direction '+JSON.stringify(value), () => {
  const doc = fixtures()[1].doc;
  assert.deepEqual(readDesign(JSON.stringify(doc)).checks, [], 'valid without direction');
  doc.layers[0].direction = value;
  assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid' &&
    c.message === 'layers[0].direction is invalid for this format'));
});
for (const operation of ['v-carve','drill','engrave','profile-on','0.1']) test('reader refuses direction on '+operation, () => {
  const doc = fixtures()[1].doc, layer = doc.layers[0];
  if (operation === '0.1') doc.version = '0.1';
  else if (operation === 'profile-on') layer.side = 'on';
  else {
    layer.operation = operation; delete layer.side;
    if (operation === 'drill') layer.geometry = [[0,0]];
    if (operation === 'v-carve') { layer.tool = {kind:'v',angleDeg:90}; delete layer.depthMm; }
  }
  assert.deepEqual(readDesign(JSON.stringify(doc)).checks, [], 'valid without direction');
  layer.direction = 'conventional';
  assert.ok(readDesign(JSON.stringify(doc)).checks.some(c => c.code === 'field-invalid' &&
    c.message === 'layers[0].direction is invalid for this format'));
});
test('direction switch uses the layer field and defaults to climb', () => {
  const { directionFor } = require('../src/direction');
  assert.equal(directionFor({}), 'climb');
  assert.equal(directionFor({direction:'conventional'}), 'conventional');
  assert.equal(directionFor({direction:'climb'}), 'climb');
});
for (const row of keptWallFixtures().filter(r => !r.floor)) test(row.name+' document conventional reverses kept walls', async t => {
  const rowTools = [...tools, {...structuredClone(tools[2]),id:'ava-four',diameterMm:4}];
  const climb = await runHolding(t,row.doc,rowTools);
  row.doc.layers.filter(directional).forEach(l => { l.direction = 'conventional'; });
  const conventional = await runHolding(t,row.doc,rowTools);
  assert.equal(conventional.result.ok,true,JSON.stringify(conventional.result.checks));
  assert.equal(conventional.programs.length,climb.programs.length);
  for (let i=0;i<climb.programs.length;i++) {
    assert.deepEqual(readProgram(conventional.programs[i]).laps.map(Math.sign), readProgram(climb.programs[i]).laps.map(a => -Math.sign(a)));
    assert.deepEqual(signature(conventional.programs[i]),signature(climb.programs[i]));
  }
});
for (const target of ['bowl','channel','edge','release']) test('holding '+target+' alone owns its direction', async t => {
  const doc = holdingDesign();
  const climb = await runHolding(t,doc,tools);
  doc.layers.find(l => l.id === target).direction = 'conventional';
  const output = await runHolding(t,doc,tools);
  assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
  assert.equal(output.programs.length,climb.programs.length);
  for (const [i,program] of output.programs.entries()) {
    if (output.result.layers.find(l => l.id === target).uses.some(u => u.file === i+1)) {
      assert.ok(readProgram(climb.programs[i]).laps.length > 0, 'target ownership probe has closed laps');
      assert.deepEqual(readProgram(program).laps.map(Math.sign),readProgram(climb.programs[i]).laps.map(a => -Math.sign(a)));
    }
    else assertSameData(program,climb.programs[i],'unrelated layer stays climb');
  }
});
for (const index of [0,1]) test('rest tier '+index+' owns its direction', async t => {
  const doc = fixtures().find(f => f.name === 'pocket').doc;
  const climb = await runHolding(t,doc,tools);
  doc.layers[index].direction = 'conventional';
  const output = await runHolding(t,doc,tools);
  assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
  assert.equal(output.programs.length,climb.programs.length);
  for (const [i,program] of output.programs.entries()) {
    if (i === index) assert.deepEqual(readProgram(program).laps.map(Math.sign),readProgram(climb.programs[i]).laps.map(a => -Math.sign(a)));
    else assertSameData(program,climb.programs[i],'other rest tier stays climb');
  }
});

test('a V floor pocket under a conventional pocket stays climb', async t => {
  const doc = designFor(rect(-30,-30,60,60));
  doc.layers = [
    {id:'parent',operation:'pocket',depthMm:4,tool:{kind:'flat',diameterMm:6.35},geometry:[rect(-30,-30,60,60)]},
    {id:'Ava',operation:'v-carve',tool:{kind:'v',angleDeg:90},startDepthMm:4,floorLayerId:'parent',
      depthLimitMm:2,floorTool:{kind:'flat',diameterMm:6.35},geometry:[rect(-12,-12,24,24)]}
  ];
  assert.deepEqual(readDesign(JSON.stringify(doc)).checks, []);
  const climb = await runHolding(t,doc,tools);
  assert.equal(climb.result.ok,true,JSON.stringify(climb.result.checks));
  doc.layers[0].direction = 'conventional';
  const output = await runHolding(t,doc,tools);
  assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
  assert.equal(output.programs.length,climb.programs.length,'same program count');
  const child = output.result.layers.find(l => l.id === 'Ava');
  assert.equal(child.startDepthMm,4,'V-carve starts on the supporting floor');
  const floorUse = child.uses.find(u => u.role === 'floor');
  assert.ok(floorUse,'internal V floor published');
  const floorIndex = floorUse.file - 1;
  const floorLaps = readProgram(output.programs[floorIndex]).laps;
  assert.ok(floorLaps.length > 0,'internal floor has closed laps');
  assert.ok(floorLaps.every(a => a > 0),'internal V floor stays climb');
  const parentIndex = output.result.layers.find(l => l.id === 'parent').uses[0].file - 1;
  assert.notEqual(floorIndex,parentIndex,'supporting pocket and V floor measured separately');
  for (const [i,program] of output.programs.entries()) {
    if (i === parentIndex) {
      const before = readProgram(climb.programs[i]).laps;
      assert.ok(before.length > 0 && before.every(a => a > 0),'parent control climbs');
      assert.deepEqual(readProgram(program).laps.map(Math.sign),before.map(() => -1),'parent is conventional');
      assert.deepEqual(signature(program),signature(climb.programs[i]),'parent keeps its segments');
    } else assert.equal(program,climb.programs[i],'V strokes and internal floor remain byte-identical');
  }
});

for (const placement of ['auto','fixed'])
  test(placement+' conventional placement tabs with a counter keep the same cuts', async t => {
    const counter = circle(14,180); counter.points.reverse();
    const tabs = {placement,widthMm:6,heightMm:2,minPartWidthMm:12.7,
      ...(placement === 'fixed' ? {at:[[0,35],[0,-35],[0,14],[0,-14]]} : {})};
    const doc = design([cut('Ava',[circle(35,180),counter],'outside',tabs)]);
    const climb = await runHolding(t,doc,tools);
    assert.equal(climb.result.ok,true,JSON.stringify(climb.result.checks));
    assert.ok(climb.result.tabs.some(p => p.sound && Math.hypot(...p.at) > 34),'outline has sound tabs');
    assert.ok(climb.result.tabs.some(p => p.sound && Math.hypot(...p.at) < 15),'counter has sound tabs');
    assert.ok(climb.result.freedRegions.length > 0,'freed-region comparison is nonempty');
    doc.layers[0].direction = 'conventional';
    const output = await runHolding(t,doc,tools);
    assert.equal(output.result.ok,true,JSON.stringify(output.result.checks));
    assert.equal(output.programs.length,climb.programs.length,'same program count');
    assertSameData(output.result.tabs,climb.result.tabs,'same physical outline and counter tabs');
    assertSameData(output.result.freedRegions,climb.result.freedRegions,'same freed regions');
    // The 25 mm radius threshold lies between the compensated counter and outline.
    const classify = laps => ({outline:laps.filter(a => Math.abs(a) > Math.PI*25*25),
      counter:laps.filter(a => Math.abs(a) <= Math.PI*25*25)});
    const beforeAll = classify(climb.programs.flatMap(p => readProgram(p).laps));
    const afterAll = classify(output.programs.flatMap(p => readProgram(p).laps));
    for (const [wall,sign] of [['outline',-1],['counter',1]]) {
      assert.ok(beforeAll[wall].length > 0,wall+' closed laps measured');
      assert.ok(beforeAll[wall].every(a => Math.sign(a) === sign),wall+' control climbs');
      assert.equal(afterAll[wall].length,beforeAll[wall].length,wall+' same lap count');
      assert.ok(afterAll[wall].every(a => Math.sign(a) === -sign),wall+' conventional winding');
    }
    for (const [i,program] of output.programs.entries()) {
      const before = readProgram(climb.programs[i]), actual = readProgram(program);
      assert.ok(before.entries.length > 0,'entry plunges measured');
      assert.deepEqual(actual.entries,before.entries,'same ordered entry plunge XY');
      assert.deepEqual(signature(program),signature(climb.programs[i]),'same XYZ segments including raised bridges');
      assert.ok(Math.abs(output.result.files[i].estimateMin-climb.result.files[i].estimateMin)<1e-10,'same estimate');
    }
  });
