// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');

function seam(file = '../src/vcarve.js', exhaustive = false) {
  const filename = path.resolve(__dirname, file);
  const m = new Module(filename, module);
  m.filename = filename; m.paths = module.paths;
  let source = fs.readFileSync(filename, 'utf8').replace(
    'function edgeDistance(p, a, b) {', 'function edgeDistance(p, a, b) { distances++;');
  if (exhaustive) {
    const before = source;
    source = source.replace('if (box[0] > x1 || box[2] < x0 || box[1] > y1 || box[3] < y0) continue;', '')
      .replace('  function append(', '  module.exports.exactSafe = safe;\n  function append(');
    assert.notEqual(source, before);
  }
  m._compile(source + `\nlet distances=0; module.exports.queries={inside,ringDistance,windingNumber,
    clearSegments,edgeDistance,count:()=>distances,
    ...(typeof edgeTree === 'function' ? {edgeTree,nearbyEdges,supportSafe} : {})};`, filename);
  return m.exports;
}

function avaRing(n = 4096) {
  return Array.from({length:n}, (_, i) => {
    const a = i * 2 * Math.PI / n;
    return [100 * Math.cos(a),100 * Math.sin(a)].map(x => Number(x.toFixed(4)));
  });
}

test('indexed nearest queries stay within the dense Ava edge visit budget', t => {
  const v = seam().queries, rings = [avaRing()], tree = v.edgeTree?.(rings);
  const old = seam('./support/vcarve-base.cjs').queries;
  for (let i = 0; i < 128; i++) {
    const a = i * 2 * Math.PI / 128, x = 99 * Math.cos(a), y = 99 * Math.sin(a);
    assert.equal(v.ringDistance(rings,x,y,tree), old.ringDistance(rings,x,y));
  }
  assert.ok(v.count() < 10000, `edgeDistance calls ${v.count()} exceed indexed query budget`);
  t.diagnostic(`${v.count()} exact distances; frozen base ${old.count()}`);
});

test('each nearest-tree prune excludes only edges farther than the current exact best', t => {
  const file=path.resolve(__dirname,'../src/vcarve.js');
  const m=new Module(file,module); m.filename=file; m.paths=module.paths;
  const original=fs.readFileSync(file,'utf8');
  const source=original.replace('if (lower(node.box) > best + slack) return;',
    `if (lower(node.box) > best + slack) {
      (function check(n) {
        if(n.edges) for(const e of n.edges) {
          assert.ok(edgeDistance(p,e.a,e.b)>=best); prunedEdges++;
        } else {check(n.left);check(n.right);}
      })(node); return;
    }`);
  assert.notEqual(source,original,'nearest prune observer must match');
  m._compile(`const assert=require('node:assert/strict'); let prunedEdges=0;\n`+source+
    '\nmodule.exports.probe={edgeTree,nearestEdge,count:()=>prunedEdges};',file);
  const v=m.exports.probe, rings=[avaRing(256),[[2000,0],[2400,.0001],[2400,.0002],[2000,.0002]]];
  const tree=v.edgeTree(rings);
  for(let i=0;i<96;i++) {
    const a=i*Math.PI/48;
    v.nearestEdge(tree,{x:99*Math.cos(a),y:99*Math.sin(a)});
  }
  for(const [x,y] of rings[1]) v.nearestEdge(tree,{x,y});
  assert.ok(v.count()>10000);
  t.diagnostic(`${v.count()} nearest-pruned edges checked against exact distances`);
});

function random(seed = 0x415641) {
  return () => { seed = (Math.imul(seed,1664525) + 1013904223) >>> 0; return seed / 2**32; };
}
const ring = points => ({closed:true,points});

test('distance, parity and signed winding equal the frozen queries on adversarial rings', () => {
  const current = seam().queries, base = seam('./support/vcarve-base.cjs').queries;
  const rings = [avaRing(96), [[-20,-20],[-20,20],[20,20],[20,-20]],
    [[-10,-10],[10,-10],[10,10],[-10,10]],
    [[120,0],[2400,.0001],[2400,.0002],[120,.0002]],
    [[-80,0],[-80,0],[-79.9999,0],[-80,.0001]]];
  const tree = current.edgeTree(rings), rand = random();
  const sites = [[0,0],[100,0],[-100,0],[2400,.00015]];
  for (const pts of rings) for (const [x,y] of pts) for (const delta of [0,1e-12,-1e-12,.0001,-.0001]) {
    sites.push([x+delta,y],[x,y+delta]);
  }
  for (let i=0;i<500;i++) sites.push([rand()*2700-150,rand()*240-120]);
  for (const [x,y] of sites) {
    assert.equal(current.ringDistance(rings,x,y,tree),base.ringDistance(rings,x,y),`distance ${x},${y}`);
    assert.equal(current.windingNumber(rings,x,y,tree),base.windingNumber(rings,x,y),`winding ${x},${y}`);
  }
  for (const pts of rings) {
    const poly = current.edgeTree([pts]);
    for (const [x,y] of sites) assert.equal(current.inside(pts,{x,y},poly),base.inside(pts,{x,y}),`parity ${x},${y}`);
  }
});

test('each winding/parity ray rejection has zero contribution under the original predicates', t => {
  const v=seam().queries;
  const rings=[avaRing(64),[[0,0],[0,0],[.0001,0],[0,.0001]],
    [[-2000,-.0001],[2400,0],[-2000,.0001]]];
  const tree=v.edgeTree(rings),rand=random();
  const sites=rings.flatMap(pts=>pts.flatMap(([x,y])=>[[x,y],[x+1e-12,y-1e-12]]));
  for(let i=0;i<48;i++)sites.push([rand()*5000-2500,rand()*220-110]);
  let skipped=0;
  for(const [x,y] of sites) {
    const slack=1e-9*(1+Math.abs(x)+Math.abs(y)), candidates=[];
    v.nearbyEdges(tree,x-slack,y-slack,Infinity,y+slack,candidates);
    for(const pts of rings)for(let i=0;i<pts.length;i++) {
      const a=pts[i],b=pts[(i+1)%pts.length];
      if(candidates.some(e=>e.a===a && e.b===b))continue;
      const [ax,ay]=a,[bx,by]=b,side=(bx-ax)*(y-ay)-(x-ax)*(by-ay);
      const contribution=ay<=y ? (by>y && side>0 ? 1:0) : (by<=y && side<0 ? -1:0);
      assert.equal(contribution,0);
      assert.equal((ay>y)!==(by>y) && x<(bx-ax)*(y-ay)/(by-ay)+ax,false);
      skipped++;
    }
  }
  assert.ok(skipped>1000);
  t.diagnostic(`${skipped} ray-rejected edges checked with both original predicates`);
});

test('every support-plane prune agrees with the exhaustive 48-step certificate', t => {
  const v = seam().queries, old = seam('./support/vcarve-base.cjs',true);
  const rand = random(), edges = [
    [[-2400,0],[2400,0]], [[0,0],[0,0]], [[0,0],[.00000001,.00000001]],
    [[1,-2000],[1,2000]], [[-2,-.0001],[2,.0001]]
  ];
  let pruned=0, uncertain=0;
  assert.equal(v.supportSafe({x:0,y:1e-300,z:0},{x:0,y:1e-300,z:0},[-1,0],[1,0],1,0,0),false,
    'a vanishing normal must retain the exact search');
  for (const [u,w] of edges) for (const angle of [30,60,90,120]) for (const tip of [0,.1]) {
    const tan = Math.tan(angle*Math.PI/360);
    for (const reserve of [false,true]) {
      const margin = reserve ? (Math.SQRT2+tan)*.00005 : 0;
      old.queries.clearSegments([], [ring([u,w])], tan,tip,reserve);
      // Cones at both sides of the tolerance boundary, a sloped cone whose
      // interior crosses the edge, a zero-length move, and random long moves.
      const moves = [];
      for (const delta of [-1e-6,-1e-10,0,1e-10,1e-6,.001]) {
        const y = 1 + tip - .0005 + margin + delta;
        moves.push([{x:-1,y,z:-1/tan},{x:1,y,z:-1/tan}]);
      }
      moves.push([{x:0,y:2,z:-1/tan},{x:0,y:2,z:-1/tan}],
        [{x:-10,y:-1,z:-.1/tan},{x:10,y:1,z:-2/tan}]);
      for(let i=0;i<24;i++) moves.push([
        {x:rand()*20-10,y:rand()*8-4,z:-rand()*3/tan},
        {x:rand()*20-10,y:rand()*8-4,z:-rand()*3/tan}]);
      for (const [a,b] of moves) {
        if (v.supportSafe(a,b,u,w,tan,tip,margin)) {
          pruned++;
          assert.equal(old.exactSafe(a,b),true,JSON.stringify({a,b,u,w,angle,tip,reserve}));
        } else uncertain++;
      }
    }
  }
  assert.ok(pruned>100 && uncertain>100,`positive controls: ${pruned} pruned, ${uncertain} exact`);
  t.diagnostic(`${pruned} support prunes checked against exhaustive solver; ${uncertain} retained`);
});

test('tree clearance rejections agree with exhaustive edges including coincident and thin edges', t => {
  const v=seam().queries, old=seam('./support/vcarve-base.cjs',true);
  const rings=[avaRing(64),[[1,1],[1,1],[1,1.0001]],[[1000,-.0001],[2400,0],[1000,.0001]]];
  const tree=v.edgeTree(rings), rand=random();
  let skipped=0;
  for(let i=0;i<24;i++) {
    const a={x:rand()*20-10,y:rand()*20-10,z:-rand()},b={x:rand()*20-10,y:rand()*20-10,z:-rand()};
    const tan=1, tip=.1, pad=tip-Math.min(a.z,b.z)*tan+.000001+
      (Math.hypot(b.x-a.x,b.y-a.y)+Math.abs(b.z-a.z)*tan)*1e-7;
    const candidates=[];
    v.nearbyEdges(tree,Math.min(a.x,b.x)-pad,Math.min(a.y,b.y)-pad,
      Math.max(a.x,b.x)+pad,Math.max(a.y,b.y)+pad,candidates);
    for(const pts of rings) for(let j=0;j<pts.length;j++) {
      const u=pts[j],w=pts[(j+1)%pts.length];
      if(candidates.some(e=>e.a===u && e.b===w))continue;
      skipped++;
      old.queries.clearSegments([], [ring([u,w])],tan,tip);
      assert.equal(old.exactSafe(a,b),true);
    }
  }
  assert.ok(skipped>500);
  t.diagnostic(`${skipped} tree-rejected edges checked against exhaustive solver`);
});

test('clearance subdivisions, caps and rounding reserve equal 0eeacc8 on generated moves', () => {
  const v=seam().queries, old=seam('./support/vcarve-base.cjs').queries;
  const art=[ring([[0,0],[20,0],[20,20],[0,20]]),ring([[8,8],[8,12],[12,12],[12,8]])];
  const rand=random(), lines=[];
  for(let i=0;i<30;i++) lines.push(Array.from({length:3},()=>({x:1+rand()*18,y:1+rand()*18,z:-rand()*4})));
  for(const tan of [.2679491924311227,1,1.7320508075688772]) for(const tip of [0,.1]) for(const reserve of [false,true]) {
    assert.equal(JSON.stringify(v.clearSegments(lines,art,tan,tip,reserve)),
      JSON.stringify(old.clearSegments(lines,art,tan,tip,reserve)));
  }
});
