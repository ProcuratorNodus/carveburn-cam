// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const base = require('./support/vcarve-base.cjs');
const { covered } = require('./support/ava-retry');

function load(name,changes = [],vcarve) {
  const file = path.resolve(__dirname,'../src',name), m = new Module(file,module);
  m.filename = file; m.paths = module.paths;
  if (vcarve) m.require = id => id==='./vcarve' ? vcarve : Module.prototype.require.call(m,id);
  let source = fs.readFileSync(file,'utf8');
  for (const [from,to] of changes) {
    assert.equal(source.split(from).length,2,from);
    source = source.replace(from,to);
  }
  m._compile(source,file);
  return m.exports;
}
// The segments the last proof read, exactly as it read them.
const PROOF = '  let worst={gapMm:-Infinity}, covered=true;';
const proved = () => load('vcarve.js',[[PROOF,`  module.exports.certified = final;\n${PROOF}`]]);

const ring = points => ({closed:true,points});
const rect = (w,h) => ring([[0,0],[w,0],[w,h],[0,h]]);
const dodecagon = ring(Array.from({length:12},(_,i) =>
  [12*Math.cos(i*Math.PI/6),12*Math.sin(i*Math.PI/6)].map(n => Number(n.toFixed(4)))));
const stepdownMm = 1;
async function publish(t,runDesign,{geometry,depth,flat,tip = 0}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cb-published-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const write = (name,value) => { const f = path.join(root,name); fs.writeFileSync(f,JSON.stringify(value)); return f; };
  const doc = structuredClone(require('./fixtures/accept-0.1.json'));
  doc.layers = [{id:'ava',operation:'v-carve',tool:{kind:'v',angleDeg:60},depthLimitMm:depth,geometry,
    ...(flat ? {floorTool:{kind:'flat',diameterMm:flat}} : {})}];
  doc.blank = {thicknessMm:19.05,material:'maple',origin:'center',shape:'rect',widthMm:200,heightMm:200};
  const materials = {maple:{feed:1000,plunge:300,stepdownMm,stepover:.4}};
  const tools = [{id:'v-60',kind:'v',angleDeg:60,diameterMm:25,tipDiameterMm:tip,cutLengthMm:25,materials},
    ...[3.175,6.35].map(d => ({id:`flat-${d}`,kind:'flat',diameterMm:d,cutLengthMm:60,materials}))];
  const result = await runDesign({designPath:write('design.json',doc),toolsPath:write('tools.json',tools),
    profilePath:path.join(__dirname,'fixtures/profile-test.json'),outDir:path.join(root,'out'),stamp:'2000-01-01T00:00:00Z'});
  const dir = path.join(root,'out',doc.id.slice(0,8)), name = result.files?.find(f => f.tool.kind==='v')?.name;
  return {result,names:fs.readdirSync(dir),text:name && fs.readFileSync(path.join(dir,name),'utf8')};
}
// Every G1 move of the written program that is below the stock top. A certified
// segment can round to a single point, and the writer still emits it.
function cuts(text) {
  const moves = []; let p = {x:0,y:0,z:0}, mode = 0;
  for (const block of text.split('\n')) {
    const q = {...p};
    for (const [,word,value] of block.split(';')[0].matchAll(/([GXYZ])(-?[\d.]+)/g)) {
      if (word!=='G') q[word.toLowerCase()] = +value; else if (+value<=1) mode = +value;
    }
    if (mode===1 && Math.min(p.z,q.z)<0) moves.push([p,q]);
    p = q;
  }
  return moves;
}
const key = segment => segment.map(p => [p.x,p.y,p.z].map(n => (n+0).toFixed(4)).join()).join(' ');
const edgeGap = (x,y,[ax,ay],[bx,by]) => {
  const dx = bx-ax, dy = by-ay, s = Math.max(0,Math.min(1,((x-ax)*dx+(y-ay)*dy)/(dx*dx+dy*dy)));
  return Math.hypot(x-ax-s*dx,y-ay-s*dy);
};

const tan = Math.tan(Math.PI/6);
const jobs = [
  ['rectangle with a flat floor',{geometry:[rect(20,40)],depth:3,flat:6.35},true],
  ['shallow corners with a flat floor',{geometry:[dodecagon],depth:3,flat:6.35},true],
  ['two groups with a flat floor',{geometry:covered,depth:3,flat:3.175},true],
  ['stroke without a floor',{geometry:[rect(2,20)],depth:12},false],
  ['tipped stroke',{geometry:[rect(2,20)],depth:12,tip:.09},false],
  ['shallow corners without a floor',{geometry:covered.slice(1),depth:12},false]
];
for (const [name,job,cleaned] of jobs) test(`${name}: the written V program holds every certified cut, and what is added stays inside`,async t => {
  const v = proved(), {result,text} = await publish(t,load('job.js',[],v).runDesign,job);
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  const written = cuts(text), raise = (job.tip ?? 0)/2/tan;
  const certified = new Set(v.certified.map(s => key(s.map(p => ({...p,z:p.z+raise})))));
  const emitted = new Set(written.map(key));
  assert.ok(certified.size>0);
  assert.deepEqual([...certified].filter(k => !emitted.has(k)),[],'a certified cut is missing');
  // Cuts at the last depth that the proof never saw are the cleanup rows.
  const lowest = Math.min(...written.flat().map(p => p.z));
  const added = written.filter(s => s.every(p => p.z===lowest) && (s[0].x!==s[1].x || s[0].y!==s[1].y) &&
    !certified.has(key(s)));
  assert.equal(added.length>0,cleaned,`${added.length} added cuts`);
  const rings = job.geometry.map(o => o.points), edges = rings.flatMap(r => r.map((a,i) => [a,r[(i+1)%r.length]]));
  for (const [a,b] of written) {
    const n = Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.y-a.y)/.05));
    for (let k=0;k<=n;k++) {
      const [x,y,z] = ['x','y','z'].map(c => a[c]+(b[c]-a[c])*k/n);
      if (z>=0) continue;
      assert.ok((job.tip ?? 0)/2-z*tan<=Math.min(...edges.map(([u,w]) => edgeGap(x,y,u,w)))+.0007,`outside at ${x},${y},${z}`);
    }
  }
  // The frozen proof on the program itself, cleanup rows included.
  const witness = {};
  assert.ok(base.medialCovers(rings,written.filter(s => s.every(p => p.z<=0)).map(s => s.map(p => ({...p,z:p.z-raise}))),tan,.02,witness),JSON.stringify(witness));
});

test('a cleanup row that leaves the contour refuses the job and writes no program',async t => {
  // A full-depth row that starts on the floor's left edge, 0.01 mm nearer the outline or deeper.
  for (const move of ['{ ...line[0], x: line[0].x - 0.01 }','{ ...line[0], z: line[0].z - 0.01 }']) {
    const v = load('vcarve.js',[['  return result;\n}\n\nmodule.exports',
      `  const line = result.find(l => l[0].z===-3 && Math.abs(l[0].x-1.7321)<.001); result[result.indexOf(line)] = [${move}, ...line.slice(1)];\n  return result;\n}\n\nmodule.exports`]]);
    const {result,names} = await publish(t,load('job.js',[],v).runDesign,jobs[0][1]);
    assert.equal(result.ok,false);
    assert.deepEqual(result.checks.map(c => [c.code,c.layer,c.message]),
      [['program-unsafe','ava','A V floor cleanup row leaves the contour']]);
    assert.deepEqual(names,['result.json']);
  }
});
