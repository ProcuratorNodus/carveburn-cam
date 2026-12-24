// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const { spawnSync } = require('node:child_process');
const file = path.resolve(__dirname, '../src/vcarve.js');
function seam(replace = s => s) {
  const m = new Module(file, module); m.filename = file; m.paths = module.paths;
  m._compile(replace(fs.readFileSync(file, 'utf8')) + '\nmodule.exports.seam={componentVCarve,clearSegments};', file);
  return m.exports;
}
const tan = Math.tan(Math.PI / 6);
const options = { angleDeg:60,bitDiameterMm:25,cutLengthMm:30,stockThicknessMm:50,minFloorMm:3,depthLimitMm:8,passDepthMm:2,flatToolDiameterMm:3.175 };
test('review row 59 CLI refuses uncovered sibling with a boundary witness and no NC', t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cb-proof-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const tools = [{id:'v-60',kind:'v',diameterMm:12.7,angleDeg:60,cutLengthMm:12,materials:{maple:{feed:1500,plunge:500,stepdownMm:1,stepover:.4}}}];
  tools.push(...[3.175,6.35].map(d=>({id:'flat-'+d,kind:'flat',diameterMm:d,cutLengthMm:25.4,materials:{maple:{feed:1500,plunge:500,stepdownMm:1,stepover:.4}}})));
  fs.writeFileSync(path.join(dir,'tools.json'),JSON.stringify(tools));
  // The wood between this hole and its outline is 0.0001 mm wide, so no pass
  // can cover it: neither a corner cut nor the finer-site retry helps.
  const design=structuredClone(require('./fixtures/ava-review-coverage.json'));
  design.layers[0].geometry=[[[20,-5],[30,-5],[30,5],[20,5]],[[-10,-10],[10,-10],[10,10],[-10,10]],[[-9.9999,-4],[-9.9999,4],[-5,4],[-5,-4]]]
    .map(points=>({closed:true,points}));
  // The refused V layer must also withhold the program of the profile layer.
  assert.deepEqual(design.layers.map(l=>l.operation),['v-carve','profile']);
  design.blank={thicknessMm:19.05,material:'maple',origin:'center',shape:'rect',widthMm:200,heightMm:200};
  fs.writeFileSync(path.join(dir,'design.json'),JSON.stringify(design));
  spawnSync(process.execPath,[path.resolve(__dirname,'../bin/cb-engine.js'),'run','--design',path.join(dir,'design.json'),'--tools',path.join(dir,'tools.json'),'--profile',path.join(__dirname,'fixtures/profile-test.json'),'--out',path.join(dir,'out'),'--stamp','2000-01-01T00:00:00Z']);
  const dest=path.join(dir,'out',design.id.slice(0,8));
  const result=JSON.parse(fs.readFileSync(path.join(dest,'result.json')));
  assert.equal(result.ok,false);
  const check=result.checks.find(c=>c.code==='vcarve-coverage-insufficient');
  assert.ok(check,JSON.stringify(result.checks)); assert.equal(check.at.length,2);
  assert.deepEqual(fs.readdirSync(dest),['result.json']);
});
test('native fallback Lora is refused at the component boundary', () => {
  const g=require('./fixtures/ava-review-fallback.json').layers[0].geometry.slice(0,-1);
  assert.throws(()=>seam().seam.componentVCarve(g,60,150),e=>e.code==='program-unsafe');
});
test('in-window 10 by 2 fault never passes a rejected graph to the decoder', () => {
  const v=seam(s=>s.replace('return decoded;',`return [[{x:1,y:1,z:0},{x:1,y:1,z:-1},{x:3,y:1,z:-1},{x:3,y:1,z:0}], [{x:14,y:1,z:0},{x:14,y:1,z:-1},{x:14,y:1,z:0}]];`));
  assert.throws(()=>v.vCarveJob([{closed:true,points:[[0,0],[10,0],[10,2],[0,2]]}],options),e=>e.code==='program-unsafe');
});
test('missing interval between the old 0.1 mm samples cannot certify', () => {
  const v=seam(), rings=[[[0,0],[1,0],[1,.02],[0,.02]]],p=(x,z=-.01/tan)=>({x,y:.01,z});
  const intact=[[p(.01,0),p(.01),p(.4),p(.45),p(.5),p(.99),p(.99,0)]];
  assert.equal(v.medialCovers(rings,intact,tan),true);
  intact[0][3].z=.01;
  assert.equal(v.medialCovers(rings,v.stripMedial(rings,intact,tan),tan),false);
});
test('row 54 exact move midpoint stays within allowance after NC rounding', () => {
  const v=seam(),outlines=require('./fixtures/ava-review-clearance.json').layers[0].geometry;
  const line=[{x:3.23640832,y:43.15643648,z:-2.8544},{x:3.31739904,y:43.13923328,z:-2.8844}];
  const cleared=v.seam.clearSegments([line],outlines,tan,0,true)[0];
  const { THREE }=require('../src/legacy').loadLegacy();
  const inflated=new THREE.Group(), geometry=new THREE.Geometry();
  geometry.vertices=cleared.map(p=>new THREE.Vector3(p.x,p.y,p.z));
  inflated.add(new THREE.Line(geometry,new THREE.LineBasicMaterial()));
  const nc=require('../src/gcode').generateGcode({userData:{camOperation:'CNC: V-carve',camToolDia:12.7,inflated}},0,{feed:1500,plunge:500,zClearance:5},{});
  const points=[]; let modal={x:0,y:0,z:5};
  for(const raw of nc.split('\n')) {
    const line=raw.trim();
    if(!/^G[01]\b/.test(line)) continue;
    modal={...modal,...Object.fromEntries([...line.matchAll(/([XYZ])(-?[\d.]+)/g)].map(m=>[m[1].toLowerCase(),+m[2]]))};
    if(/^G1\b/.test(line) && modal.z<0) points.push(modal);
  }
  assert.ok(points.length>=2,nc);
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],x=(a.x+b.x)/2,y=(a.y+b.y)/2,z=(a.z+b.z)/2;
    assert.ok(-z*tan-Math.hypot(x-2.6016,y-41.6356)<=.0005, nc);
  }
});

for (const [kind,p] of Object.entries({nonfinite:{x:NaN,y:1,z:-1},above:{x:1,y:1,z:.5},outside:{x:-.005,y:1,z:-1},reach:{x:1,y:1,z:-20},clearance:{x:1,y:1,z:-3}})) {
  test(`failed repair refuses residual ${kind} at the component boundary`, () => {
    const v=seam(s=>s.replace('return decoded;',`return [[{x:1,y:1,z:0}, {x:${p.x},y:${p.y},z:${p.z}}, {x:1,y:1,z:0}]];`));
    assert.throws(()=>v.seam.componentVCarve([{closed:true,points:[[0,0],[10,0],[10,2],[0,2]]}],60,100),e=>e.code==='program-unsafe' && e.message.includes('cannot preserve'));
  });
}
