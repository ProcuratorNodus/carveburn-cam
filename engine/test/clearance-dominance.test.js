// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
function seam(){
 const file=path.resolve(__dirname,'../src/job.js'),m=new Module(file,module);m.filename=file;m.paths=module.paths;
 m._compile(fs.readFileSync(file,'utf8')+'\n'+require('./support/clearance-base').toString().replace('function toolClearance(', 'function baseClearance(')+'\nmodule.exports.proof={toolClearance,baseClearance,radiallyDominated,cuttingRadiusRule};',file);
 return m.exports.proof;
}
const proof=seam();
const v={id:'ava-v',kind:'v',angleDeg:90,diameterMm:4,cutLengthMm:2};
function fixture({a=[0,0,-3],b=[.2,0,-3.1],radius=1,kind='v',chain=0,edge=false,bottom=2}={}){
 const tool={...v,kind,envelope:{shank:{diameterMm:radius*2,bottomMm:bottom,topMm:5},holder:{diameterMm:Math.max(6,radius*2),bottomMm:5,topMm:10}}};tool.cutLengthMm=bottom;
 const layer={id:'ava'},job={layer,tool,depth:Math.max(-a[2],-b[2]),startDepth:2,cuts:[[a,b]]};
 const doc={version:'0.2',blank:{shape:'rect',origin:'center',widthMm:edge?.2:30,heightMm:30},layers:[layer]};const jobs=new Map([['ava',job]]);
 for(let i=0;i<chain;i++){const id='ava-floor-'+i;doc.layers.at(-1).floorLayerId=id;const l={id,operation:i?'pocket':'bowl-pocket',depthMm:2};doc.layers.push(l);jobs.set(id,{layer:l,bowl:true,depth:2,tool:{kind:'flat',diameterMm:8,cutLengthMm:8},cuts:[[[0,0,-2],[.2,0,-2]]]});job.supportingPocketIds=['ava-floor-0'];}
 return {doc,jobs};
}
const rows=[
 ['level',{b:[.2,0,-3]}],['stationary',{b:[0,0,-3.1]}],['sloped',{}],
 ['clipped ramp',{a:[0,0,1]}],
 ...[1.998,1.9995,2,2.2].map(radius=>['radius '+radius,{radius}]),
 ['low wide nut',{radius:4,bottom:.5}],['flat floor',{chain:1}],['grandparent',{chain:2}],['product edge',{edge:true}],
 ['ball',{kind:'ball'}],
 ['outside surviving stock',{radius:4,a:[4,0,-3],b:[4.2,0,-3.1]}],
 ['sloped margin, deep end first',{radius:1.5,a:[0,0,-4],b:[1,0,-3]}],
 ['clipped ramp, deep end first',{kind:'flat',radius:2.5,a:[0,0,-4],b:[3,0,-1]}]
];
const deepFirst=new Set(['sloped margin, deep end first','clipped ramp, deep end first']);
let refusals=0;
for(const [name,options] of rows)test('base clearance oracle: '+name,()=>{
 const run=fn=>{const {doc,jobs}=fixture(options),r={checks:[]};fn(doc,jobs,r);return r.checks;};
 const old=run(proof.baseClearance);const refused=old.some(c=>c.code==='tool-envelope-collision');if(refused)refusals++;
 if(deepFirst.has(name))assert.ok(refused,'base refuses the deep-first ramp');
 assert.deepEqual(run(proof.toolClearance),old);
});
test('oracle exercises at least three envelope refusals',()=>assert.ok(refusals>=3));
for(const [name,a,b,r,expected] of [
 ['both ends',[0,0,-3],[1,0,-4],.9,true],
 ['shallow end',[0,0,-1.5],[1,0,-4],1,false],
 ['margin',[0,0,-3],[1,0,-4],.9995,false],
 ['above plane',[0,0,1],[1,0,-4],.1,false],
 ['boundary',[0,0,-3],[1,0,-4],.9989,true]
].flatMap(row=>[row,[row[0]+' reversed',row[2],row[1],row[3],row[4]]]))test('dominance predicate: '+name,()=>assert.equal(proof.radiallyDominated(name.startsWith('above plane')?{kind:'flat',diameterMm:4}:v,{diameterMm:r*2},a,b,2),expected));
for(const kind of ['ball','bowl','roundover'])test('shared radius rule: '+kind,()=>{
 const tool=kind==='ball'?{kind,diameterMm:4}:require('./support/cutter-data').cutter(kind);
 const plane=1,depth=kind==='roundover'?4:2;
 const radius=proof.cuttingRadiusRule(tool,plane)(depth);
 const expected=kind==='ball'?Math.sqrt(3):require('../src/cutters').cutterGeometry(tool).cuttingRadiusAtHeight(Math.min(depth-plane-(kind==='roundover'?1:0),tool.cutLengthMm));
 assert.equal(radius,expected);
 assert.equal(proof.radiallyDominated(tool,{diameterMm:2*(radius-.002)},[0,0,-depth],[1,0,-depth],plane),true);
 assert.equal(proof.radiallyDominated(tool,{diameterMm:2*(radius-.0005)},[0,0,-depth],[1,0,-depth],plane),false);
});
