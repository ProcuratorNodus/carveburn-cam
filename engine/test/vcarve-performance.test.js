// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
function seam(exhaustive = false) {
  const file = path.resolve(__dirname, exhaustive ? './support/vcarve-base.cjs' : '../src/vcarve.js');
  const m = new Module(file, module); m.filename = file; m.paths = module.paths;
  const original = fs.readFileSync(file, 'utf8');
  let source = original.replace('function edgeDistance(p, a, b) {',
    'function edgeDistance(p, a, b) { perfDistances++;');
  assert.notEqual(source, original, 'edgeDistance instrumentation rewrite did not match');
  if (exhaustive) {
    const instrumented = source;
    source = source.replace(
      'if (box[0] > x1 || box[2] < x0 || box[1] > y1 || box[3] < y0) continue;', '');
    assert.notEqual(source, instrumented, 'exhaustive clearance rewrite did not match');
  }
  m._compile(source + '\nlet perfDistances=0; module.exports.perf={clearSegments,count:()=>perfDistances};', file);
  return m.exports.perf;
}
function avaArt() {
  const points = Array.from({length:3072}, (_,i) => {
    const angle = i * 2 * Math.PI / 3072;
    return [100 * Math.cos(angle), 100 * Math.sin(angle)].map(n=>Number(n.toFixed(4)));
  });
  const outlines = [{closed:true, points}];
  for (let i=0;i<64;i++) {
    const x=-30+(i%8)*8, y=-30+Math.floor(i/8)*8;
    outlines.push({closed:true,points:[[x,y],[x,y+2],[x+2,y+2],[x+2,y]]});
  }
  return outlines;
}
test('Ava dense outline and islands avoid all-edge ternary clearance searches', () => {
  const v = seam(), art = avaArt();
  const line = Array.from({length:33},(_,i)=>({x:75+i/10,y:0,z:-1}));
  assert.deepEqual(v.clearSegments([line],art,1,0),[line]);
  assert.ok(v.count()<200000, `edgeDistance calls ${v.count()} exceed local clearance budget`);
});

for (const tip of [0, 0.2]) {
  test(`broad phase keeps an island beside the middle of a sloped move (tip ${tip})`, () => {
    const art = [{closed:true,points:[[4.9,1],[4.9,1.2],[5.1,1.2],[5.1,1]]}];
    const lines = [[{x:0,y:0,z:-4},{x:10,y:0,z:-0.5}]];
    // Endpoints already clear the island; the cone can intersect it mid-move.
    for (const reserve of [false, true]) {
      const expected = seam(true).clearSegments(lines,art,1,tip,reserve);
      assert.ok(expected[0].length > 2, 'exhaustive proof must subdivide the move');
      assert.deepEqual(seam().clearSegments(lines,art,1,tip,reserve), expected);
    }
  });
}

test('clearance broad phase agrees with exhaustive proof near edges and island corners', () => {
  const art = [{closed:true,points:[[0,0],[20,0],[20,20],[0,20]]},
    {closed:true,points:[[8,8],[8,12],[12,12],[12,8]]}];
  const lines = [
    [{x:2,y:2,z:-4},{x:18,y:2,z:-4}],
    [{x:2,y:2,z:-1},{x:8,y:7,z:-3}],
    [{x:1,y:1,z:0},{x:1,y:19,z:-1}],
    [{x:2,y:6,z:-2},{x:18,y:6,z:-2}]
  ];
  for (const tan of [0.5,1,2]) for (const tip of [0,0.2]) for (const reserve of [false,true]) {
    assert.deepEqual(seam().clearSegments(lines,art,tan,tip,reserve),
      seam(true).clearSegments(lines,art,tan,tip,reserve));
  }
});
