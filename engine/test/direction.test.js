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
  const direction=require('../src/direction');
  t.mock.method(direction,'directionFor',()=> 'conventional');
  const conventional=await runHolding(t,fixture.doc,tools);
  assert.equal(conventional.result.ok,true,JSON.stringify(conventional.result.checks));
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
