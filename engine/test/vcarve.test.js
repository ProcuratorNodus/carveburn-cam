// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { loadLegacy } = require('../src/legacy');
const { generateGcode } = require('../src/gcode');
const { pathsToToolpathObject } = require('../src/shapes');
const { cutSegments } = require('./helpers');
const { runDesign } = require('../src/job');
const { loadProfile, checkProgram } = require('../src/profile');
const { tmpdir } = require('node:os');
const implementation = path.resolve(__dirname, '../src/vcarve.js');
const vCarveJob = (...args) => {
  assert.ok(fs.existsSync(implementation), 'missing production V-carve adapter');
  return require(implementation).vCarveJob(...args);
};

const options = { angleDeg: 60, bitDiameterMm: 12.7, tipDiameterMm: 0,
  cutLengthMm: 25, depthLimitMm: 3, stockThicknessMm: 50.8, minFloorMm: 3,
  passDepthMm: 1, flatToolDiameterMm: 6.35 };
const stroke = [{ closed: true, points: [[0, 0], [2, 0], [2, 20], [0, 20]] }];
function roundedBar() {
  const points = [];
  for (const [cy, start] of [[10, Math.PI], [30, 0]]) {
    for (let i = 0; i <= 90; i++) {
      const a = start + Math.PI * i / 90;
      points.push([10 + 10 * Math.cos(a), cy + 10 * Math.sin(a)].map(n => Number(n.toFixed(4))));
    }
  }
  return [{ closed: true, points }];
}

// The same stroke with round ends: a 0.2 mm tip cannot reach a square corner.
const roundedStroke = [{ closed: true, points: [[1, 180], [19, 0]].flatMap(([cy, start]) =>
  Array.from({ length: 25 }, (_, i) => {
    const a = (start + i * 7.5) * Math.PI / 180;
    return [1 + Math.cos(a), cy + Math.sin(a)].map(n => Number(n.toFixed(4)));
  })) }];

test('V-carve adapter limits the rounded 20 mm bar and hands the floor region to the pocket', () => {
  const result = vCarveJob(roundedBar(), options);
  assert.equal(result.limitMm, 3);
  assert.equal(result.limitedBy, 'look');
  assert.ok(result.vPaths.flat().every(p => p.z >= -3 && p.z <= 0));
  const contour = result.vPaths.find(p => p.length > 30 && p.every(q => q.z === -3));
  assert.ok(contour);
  assert.ok(Math.abs(Math.min(...contour.map(p => p.x)) - 1.73205) < 0.01);
  assert.deepEqual(contour[0], contour.at(-1));
  assert.ok(result.flatPocket);
  assert.ok(Math.abs(Math.min(...result.flatPocket.geometry.flatMap(p => p.points.map(q => q[0]))) - 1.73205) < 0.01);
});

test('V-carve adapter keeps natural stroke depth and applies the flat tip correction', () => {
  for (const [tipDiameterMm, expected] of [[0, 1.73205], [0.2, 1.55885]]) {
    const result = vCarveJob(roundedStroke, { ...options, tipDiameterMm });
    assert.equal(result.flatPocket, undefined);
    assert.ok(Math.abs(Math.min(...result.vPaths.flat().map(p => p.z)) + expected) < 0.01);
    assert.ok(result.vPaths.flat().every(p => p.z > -3));
  }
});

test('flat V tip enters corners only after its radius fits inside the stroke', () => {
  const { vPaths } = vCarveJob(stroke, { ...options, tipDiameterMm: 0.09 });
  for (const line of vPaths) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      const p = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
      if (p.z >= 0) continue;
      const radiusAtSurface = 0.045 - p.z * Math.tan(Math.PI / 6);
      assert.ok(radiusAtSurface <= Math.min(p.x, 2 - p.x, p.y, 20 - p.y) + 0.0002,
        `tip gouges stroke at ${JSON.stringify(p)}`);
    }
  }
});

test('a wide stroke cannot hide a disjoint stroke narrower than the V tip', () => {
  const thin = { closed: true, points: [[5, 0], [5.1, 0], [5.1, 20], [5, 20]] };
  assert.throws(() => vCarveJob([...stroke, thin], { ...options, tipDiameterMm: 0.2 }), { code: 'stroke-narrower-than-tip' });
});

test('V-carve adapter selects look, stock and bit limits with deterministic ties and tip reach', () => {
  for (const [extra, limit, by] of [
    [{ depthLimitMm: 15 }, 10.99852, 'bit'],
    [{ stockThicknessMm: 12.7, minFloorMm: 6.35, depthLimitMm: 8 }, 6.35, 'stock'],
    [{}, 3, 'look'],
    [{ depthLimitMm: undefined }, 10.99852, 'bit'],
    [{ depthLimitMm: 15, tipDiameterMm: 0.2 }, 10.82532, 'bit'],
    [{ depthLimitMm: 15, tipDiameterMm: 0.2, cutLengthMm: 9 }, 9, 'bit'],
    [{ depthLimitMm: 3, stockThicknessMm: 6 }, 3, 'look'],
    [{ depthLimitMm: undefined, stockThicknessMm: 12, cutLengthMm: 9 }, 9, 'stock']
  ]) {
    const result = vCarveJob(roundedStroke, { ...options, ...extra });
    assert.ok(Math.abs(result.limitMm - limit) < 0.01);
    assert.equal(result.limitedBy, by);
  }
});

test('V-carve adapter requires floor tools and accepts floors needing V cleanup', () => {
  assert.throws(() => vCarveJob(roundedBar(), { ...options, flatToolDiameterMm: undefined }), { code: 'needs-flat-bit' });
  const squareBar = [{ closed: true, points: [[0, 0], [20, 0], [20, 40], [0, 40]] }];
  assert.ok(vCarveJob(squareBar, options).flatPocket);
  // Two rooms joined by a floor neck too narrow for the clearance bit.
  const lobe = [{ closed: true, points: [[0, 0], [20, 0], [20, 7], [30, 7], [30, 13], [20, 13], [20, 20], [0, 20]] }];
  assert.ok(vCarveJob(lobe, options).flatPocket);
});

test('V-carve adapter steps every point down by at most pass depth and never above stock', () => {
  const result = vCarveJob(stroke, { ...options, passDepthMm: 0.40005 });
  const seen = new Map();
  for (const p of result.vPaths.flat()) {
    const key = `${p.x},${p.y}`;
    const previous = seen.get(key) ?? 0;
    assert.ok(previous - p.z <= 0.40005 + 1e-9);
    assert.ok(p.z <= 0 && p.z >= -3);
    seen.set(key, Math.min(previous, p.z));
  }
});

test('V-carve refuses a depth below writer resolution and a bundle zero-count failure', () => {
  assert.throws(() => vCarveJob(stroke, { ...options, depthLimitMm: 0.00001 }), { code: 'field-invalid' });
  assert.throws(() => bundledVCarve([]), { code: 'program-unsafe' });
});

async function runV(t, change = () => {}) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'cb-v-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixtures = path.join(__dirname, 'fixtures');
  const doc = JSON.parse(fs.readFileSync(path.join(fixtures, 'accept-0.1.json')));
  doc.blank.thicknessMm = 50.8;
  const cutout = doc.layers.find(l => l.through);
  doc.layers = [{ id: 'name', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 },
    depthLimitMm: 3, floorTool: { kind: 'flat', diameterMm: 6.35 }, geometry: roundedBar() }, cutout];
  const materials = { maple: { feed: 1000, plunge: 300, stepdownMm: 1, stepover: 0.4 } };
  const tools = [{ id: 'v-60', kind: 'v', angleDeg: 60, tipDiameterMm: 0, diameterMm: 12.7, cutLengthMm: 25, materials },
    { id: 'flat-6.35', kind: 'flat', diameterMm: 6.35, cutLengthMm: 60, materials }];
  change(doc, tools);
  const designPath = path.join(root, 'design.json'), toolsPath = path.join(root, 'tools.json');
  fs.writeFileSync(designPath, JSON.stringify(doc));
  fs.writeFileSync(toolsPath, JSON.stringify(tools));
  const profilePath = path.join(fixtures, 'profile-test.json');
  const result = await runDesign({ designPath, toolsPath, profilePath, outDir: path.join(root, 'out') });
  return { result, doc, root, profile: loadProfile(profilePath), dir: path.join(root, 'out', doc.id.slice(0, 8)) };
}

test('V-carve job emits checked flat, V, flat files, correct floor boundary and pass depths', async t => {
  const { result, dir, profile } = await runV(t);
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['flat-6.35', 'v-60', 'flat-6.35']);
  assert.equal(result.layers[0].limitMm, 3);
  assert.equal(result.layers[0].limitedBy, 'look');
  assert.equal(result.layers[0].uses.length, 2);
  assert.deepEqual(result.layers[0].uses.map(u => u.role), ['floor', 'v']);
  for (const file of result.files) {
    const checked = checkProgram(fs.readFileSync(path.join(dir, file.name), 'utf8'), profile, { clearance: { min: 3, max: 15 }, minZ: -51.3 });
    assert.equal(checked.ok, true, checked.errors.join('\n'));
  }
  const flatPoints = result.toolpaths[0].moves.filter(m => m.kind === 'cut').flatMap(m => m.points).filter(p => p[2] === -3);
  assert.ok(Math.abs(Math.min(...flatPoints.map(p => p[0])) - 4.90705) < 0.01);
  const vPoints = result.toolpaths[1].moves.filter(m => m.kind === 'cut').flatMap(m => m.points);
  assert.ok(vPoints.every(p => p[2] >= -3));
});

test('V-carve jobs report stock limit warning and omit unnecessary floor file', async t => {
  const { result } = await runV(t, doc => {
    doc.blank.thicknessMm = 4;
    doc.layers = [doc.layers[0]];
    doc.layers[0].geometry = [{ closed: true, points: [[0, 0], [0.5, 0], [0.5, 20], [0, 20]] }];
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.layers[0].limitedBy, 'stock');
  assert.ok(result.checks.some(c => c.code === 'depth-limited' && c.severity === 'warning'));
});

test('natural V stroke has no flat file and writes the 0.2 mm tip depth', async t => {
  const { result } = await runV(t, (doc, tools) => {
    doc.layers = [doc.layers[0]];
    doc.layers[0].geometry = roundedStroke;
    tools[0].tipDiameterMm = 0.2;
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f => f.tool.id), ['v-60']);
  const z = result.toolpaths[0].moves.flatMap(m => m.points.map(p => p[2]));
  assert.ok(Math.abs(Math.min(...z) + 1.55885) < 0.01);
});

test('V wedge keeps changing Z in the checked final program moves', async t => {
  const { result, dir, profile } = await runV(t, doc => {
    doc.layers = [doc.layers[0]];
    doc.layers[0].geometry = [{ closed: true, points: [[-3, 0], [3, 0], [0.5, 20], [-0.5, 20]] }];
    delete doc.layers[0].depthLimitMm;
    delete doc.layers[0].floorTool;
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const program = fs.readFileSync(path.join(dir, result.files[0].name), 'utf8');
  assert.equal(checkProgram(program, profile, { clearance: { min: 3, max: 15 }, minZ: -6 }).ok, true);
  let position = [0, 0, 0], feed = 0;
  for (const rawBlock of program.split('\n')) {
    const block = rawBlock.trim();
    if (!/^G[01]\b/.test(block)) continue;
    const next = [...position];
    for (const [, letter, value] of block.split(';')[0].matchAll(/([XYZF])(-?\d+(?:\.\d+)?)/g)) {
      if (letter === 'F') feed = Number(value);
      else next['XYZ'.indexOf(letter)] = Number(value);
    }
    const length = Math.hypot(...next.map((v, i) => v - position[i]));
    if (/^G1\b/.test(block) && length) {
      assert.ok(feed * Math.abs(next[2] - position[2]) / length <= 300.01,
        `Z component exceeds plunge: ${block}; from=${position}; feed=${feed}`);
    }
    position = next;
  }
  const runs = result.toolpaths[0].moves.filter(m => m.kind === 'cut');
  let previousDepth = Infinity;
  for (const y of [4, 8, 12, 16]) {
    const depths = runs.flatMap(run => run.points.slice(1).flatMap((b, i) => {
      const a = run.points[i];
      if (Math.abs(a[0]) > 0.001 || Math.abs(b[0]) > 0.001 || a[1] === b[1]) return [];
      const f = (y - a[1]) / (b[1] - a[1]);
      return f >= 0 && f <= 1 ? [-(a[2] + f * (b[2] - a[2]))] : [];
    }));
    assert.ok(depths.length);
    const depth = Math.max(...depths);
    assert.ok(Math.abs(depth - (3 - y / 8) / Math.sqrt(1 + 1 / 64) / Math.tan(Math.PI / 6)) < 0.05);
    assert.ok(depth < previousDepth);
    previousDepth = depth;
  }
});

test('V-carve job refuses a missing floor bit without publishing code', async t => {
  const { result, dir } = await runV(t, doc => {
    doc.layers = [doc.layers[0]];
    delete doc.layers[0].floorTool;
  });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some(c => c.code === 'needs-flat-bit'));
  assert.deepEqual(fs.readdirSync(dir), ['result.json']);
});

// Probe the shipped ABI directly, without enabling the job operation. A wrong
// stride, scale, angle or result from the bundle must fail these acceptance tests.
const { bundledVCarve } = require('../src/vcarve');

test('bundled V-carve: 20 mm I, 2 mm stroke, 60 degree bit has 1.732 mm depth', t => {
  const paths = bundledVCarve([[[0, 0], [2, 0], [2, 20], [0, 20]]]);
  const points = paths.flat();
  assert.ok(points.length > 0);
  assert.ok(points.every(p => Object.values(p).every(Number.isFinite)));
  const depth = -Math.min(...points.map(p => p.z));
  t.diagnostic(`deepest depth: ${depth} mm; paths: ${paths.length}; points: ${points.length}`);
  assert.ok(Math.abs(depth - 1.7320508075688772) <= 0.05, `depth ${depth}`);
});

test('bundled V-carve: 6 to 1 mm wedge depth decreases through generateGcode', t => {
  const paths = bundledVCarve([[[-3, 0], [3, 0], [0.5, 20], [-0.5, 20]]]);
  const centre = paths.flat().filter(p => Math.abs(p.x) < 0.001 && p.y >= 4 && p.y <= 18)
    .sort((a, b) => a.y - b.y);
  // Sample the centre span, away from the end-cap branches. Interpolate the
  // returned segments so a valid straight two-endpoint span also qualifies.
  const samples = [4, 8, 12, 16].map(y => {
    for (const line of paths) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        if (Math.abs(a.x) > 0.001 || Math.abs(b.x) > 0.001 || a.y === b.y) continue;
        const f = (y - a.y) / (b.y - a.y);
        if (f >= 0 && f <= 1) return { x: 0, y, z: a.z + f * (b.z - a.z) };
      }
    }
    assert.fail(`no centre span at y=${y}; centre vertices=${centre.length}`);
  });
  samples.forEach((p, i) => {
    const depth = (3 - p.y / 8) / Math.sqrt(1 + 1 / 64) / Math.tan(Math.PI / 6);
    assert.ok(Math.abs(-p.z - depth) <= 0.05, `wedge at ${p.y}: ${p.z}`);
    if (i) assert.ok(p.z > samples[i - 1].z, 'depth must decrease toward narrow end');
  });
  const { THREE } = loadLegacy();
  const inflated = new THREE.Group();
  inflated.userData.toolDia = 12.7;
  for (const points of paths) {
    const geometry = new THREE.Geometry();
    geometry.vertices = points.map(p => new THREE.Vector3(p.x, p.y, p.z));
    inflated.add(new THREE.Line(geometry, new THREE.LineBasicMaterial()));
  }
  const tp = { userData: { camOperation: 'CNC: V-carve', camToolDia: 12.7, inflated } };
  const gcode = generateGcode(tp, 0, { feed: 1000, plunge: 300, zClearance: 5 }, {});
  const moves = [];
  let modal = { x: 0, y: 0, z: 0 };
  for (const line of gcode.split('\n')) {
    if (!/^G[01]\b/.test(line)) continue;
    modal = { ...modal };
    for (const [, axis, value] of line.matchAll(/([XYZ])(-?\d+(?:\.\d+)?)/g)) modal[axis.toLowerCase()] = Number(value);
    if (/^G1\b/.test(line)) moves.push(modal);
  }
  for (const p of paths.flat().filter(p => p.z < 0)) {
    assert.ok(moves.some(q => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < 0.0002),
      `writer lost XYZ ${JSON.stringify(p)}`);
  }
  t.diagnostic(`wedge samples: ${JSON.stringify(samples)}; cutting moves: ${moves.length}`);
});

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  const f = length2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0;
  return Math.hypot(p.x - a.x - f * dx, p.y - a.y - f * dy);
}

test('Task 11 bar floor: round flat cutter and sharp V contour leave floor material', async t => {
  // A witness inside the specified floor, away from the contour AND the
  // original medial lines. At Z=-3 a sharp V tip has zero sweep radius.
  // This catches weakening floor-not-cleared to ignore ordinary corners.
  const inset = 3 * Math.tan(Math.PI / 6);
  const radius = 6.35 / 2;
  const witness = { x: inset + 0.1, y: inset + 0.3 };
  const floor = [[inset, inset], [20 - inset, inset], [20 - inset, 40 - inset], [inset, 40 - inset]];
  const { THREE, runWorker } = loadLegacy();
  const request = pathsToToolpathObject([{ points: floor, closed: true }], {
    camOperation: 'CNC: Pocket', camToolDia: 6.35, camStepover: 40,
    camUnion: 'Yes', camZDepth: 3, camZStep: 3, tRampPlunge: 'No'
  }, THREE);
  const output = await runWorker(JSON.stringify(request.toJSON()), 0);
  const segments = cutSegments(output);
  assert.ok(segments.length > 0);
  const minX = Math.min(...segments.flat().map(p => p.x));
  assert.ok(Math.abs(minX - 4.907050807568877) < 0.01, `flat boundary ${minX}`);
  const clearance = Math.min(...segments.map(([a, b]) => distanceToSegment(witness, a, b))) - radius;
  assert.ok(clearance > 1, `witness remains ${clearance} mm outside flat sweep`);
  const contourDistance = Math.min(...floor.map(([x, y], i) => {
    const [nx, ny] = floor[(i + 1) % floor.length];
    return distanceToSegment(witness, { x, y }, { x: nx, y: ny });
  }));
  assert.ok(contourDistance > 0.09);
  const vPaths = bundledVCarve([[[0, 0], [20, 0], [20, 40], [0, 40]]]);
  // Even retaining every centreline, clamped to the limit, cannot reach it.
  const vDistance = Math.min(...vPaths.flatMap(line => line.slice(1).map((b, i) =>
    distanceToSegment(witness, line[i], b))));
  assert.ok(vDistance > 0.1, `V centreline distance ${vDistance}`);
  // No legal flat centre can be closer than the nearest corner of the
  // eroded rectangle, independent of the worker's choice of pocket passes.
  const bestPossibleFlatGap = Math.hypot(radius - 0.1, radius - 0.3) - radius;
  assert.ok(bestPossibleFlatGap > 1);
  t.diagnostic(JSON.stringify({ insetMm: inset, flatBoundaryMm: minX, witness,
    flatSweepGapMm: clearance, bestPossibleFlatGapMm: bestPossibleFlatGap,
    vContourDistanceMm: contourDistance, vCentrelineDistanceMm: vDistance }));
});

const reviewOutline = points => ({ closed: true, points: points.map(p => p.map(n => +n.toFixed(4))) });
const reviewA = [reviewOutline([[-9,0],[-2,0],[-2,.4],[-4,.4],[-3,4],[3,4],[4,.4],[2,.4],[2,0],[9,0],[9,.4],[7,.4],[2,18],[-2,18],[-7,.4],[-9,.4]]),
  reviewOutline([[0,14],[2,7],[-2,7]])];
function programSegments(text) {
  let p = [0,0,0], mode;
  const segments = [];
  for (const line of text.split('\n')) {
    const next = [...p]; let moved = false;
    for (const [,word,value] of line.split(';')[0].matchAll(/([GXYZ])\s*(-?[.\d]+)/g)) {
      if (word === 'G' && [0,1].includes(+value)) mode = +value;
      if ('XYZ'.includes(word)) { next['XYZ'.indexOf(word)] = +value; moved = true; }
    }
    if (moved && mode === 1) segments.push([p,next]);
    p = next;
  }
  return segments;
}
async function reviewJob(t, change) {
  const job = await runV(t, (doc, tools) => {
    doc.layers = [doc.layers[0]]; doc.layers[0].id = 'Ava';
    // Distinct material objects allow independently testing both tools' recipes.
    tools[1].materials = structuredClone(tools[1].materials);
    change(doc, tools);
  });
  job.programs = job.result.files.map(f => programSegments(fs.readFileSync(path.join(job.dir,f.name),'utf8')));
  return job;
}
test('R1 notch cutter clears the outline throughout written segments', async t => {
  const geometry = [reviewOutline([[-30,-27],[30,-27],[30,-1.5],[.15,0],[30,1.5],[30,27],[-30,27],[-30,1.5],[-.15,0],[-30,-1.5]])];
  const {result,programs} = await reviewJob(t, (d,tools) => {
    d.layers[0].geometry = geometry; delete d.layers[0].depthLimitMm;
    d.layers[0].tool.angleDeg = tools[0].angleDeg = 90; tools[0].diameterMm = 38.1;
  });
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  let max = -Infinity;
  for (const [a,b] of programs[0]) for (let i=0;i<=20;i++) {
    const p = {x:a[0]+(b[0]-a[0])*i/20,y:a[1]+(b[1]-a[1])*i/20,z:a[2]+(b[2]-a[2])*i/20};
    if (p.z >= 0) continue;
    const edges = geometry[0].points;
    const clearance = Math.min(...edges.map(([x,y],j) => distanceToSegment(p,{x,y},{x:edges[(j+1)%edges.length][0],y:edges[(j+1)%edges.length][1]})));
    max = Math.max(max,-p.z-clearance);
  }
  assert.ok(max<=.01,`radial gouge ${max}`);
});
test('R3 attached serif narrower than tip refuses the whole letter', async t => {
  const {result,dir} = await reviewJob(t,(d,tools) => { d.layers[0].geometry=reviewA; delete d.layers[0].depthLimitMm; tools[0].tipDiameterMm=.6; });
  assert.equal(result.ok,false);
  assert.ok(result.checks.some(c=>c.code==='stroke-narrower-than-tip'));
  assert.deepEqual(fs.readdirSync(dir),['result.json']);
});
test('R4 every written V and flat pass respects 0.40006 mm stepdown', async t => {
  for (const narrow of [true,false]) {
    const {result,programs} = await reviewJob(t,(d,tools)=>{
      if(narrow)d.layers[0].geometry=stroke;
      for(const tool of tools)tool.materials.maple.stepdownMm=.40006;
    });
    assert.equal(result.ok,true,JSON.stringify(result.checks));
    for(const segments of programs){
      const seen=new Map();
      for(const [,b] of segments){
        if(b[2]>=0)continue;
        const key=b.slice(0,2).join(',');
        assert.ok((seen.get(key)??0)-b[2]<=.40006+1e-9,`step at ${b}`);
        seen.set(key,Math.min(seen.get(key)??0,b[2]));
      }
    }
  }
});
test('R5 decimal tie selects look without warning and writes a shared floor',async t=>{
  const {result,programs}=await reviewJob(t,d=>{d.blank.thicknessMm=4.6;d.limits.minFloorMm=1.6;});
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(result.layers[0].limitedBy,'look');
  assert.ok(!result.checks.some(c=>c.code==='depth-limited'));
  assert.deepEqual(programs.map(s=>s.reduce((z,[,b])=>Math.min(z,b[2]),0)),[-3,-3]);
});
test('R6 rounded bar with 500 passes publishes',async t=>{
  const {result}=await reviewJob(t,(d,tools)=>{tools[0].materials.maple.stepdownMm=.006;});
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.equal(result.files.length,2);
});
test('R7 tip-only floor publishes without an empty flat file',async t=>{
  const {result}=await reviewJob(t,(d,tools)=>{
    d.layers[0].geometry=roundedStroke; d.layers[0].depthLimitMm=.5;
    d.layers[0].tool.angleDeg=tools[0].angleDeg=90;tools[0].tipDiameterMm=.8;
  });
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.tool.kind),['v']);
});
test('R2 flat tolerance stays 0.01 mm; larger corners get V cleanup',async t=>{
  const {result}=await reviewJob(t,d=>{
    d.geometryToleranceMm=.0001;
    d.layers[0].geometry=[reviewOutline(Array.from({length:48},(_,i)=>[12*Math.cos(i*2*Math.PI/48),12*Math.sin(i*2*Math.PI/48)]))];
  });
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  // An octagon's corner has a larger residue: this interior witness is
  // >0.01 from even the ideal flat sweep, the contour and the radial V line.
  const halfExterior = Math.PI / 8, radius = 6.35 / 2;
  assert.ok(Math.hypot(radius / Math.cos(halfExterior) - .05, .04) - radius > .01);
  assert.ok(.05 * Math.cos(halfExterior) - .04 * Math.sin(halfExterior) > .01);
  const {result:bad,programs}=await reviewJob(t,d=>{
    d.geometryToleranceMm=.0001;
    d.layers[0].geometry=[reviewOutline(Array.from({length:8},(_,i)=>[12*Math.cos(i*2*Math.PI/8),12*Math.sin(i*2*Math.PI/8)]))];
  });
  assert.equal(bad.ok,true,JSON.stringify(bad.checks));
  // That witness beside the corner at (12,0). The floor contour passes 0.0309 mm
  // from it and the radial line 0.04 mm, so only an emitted cleanup row, at most
  // half a pitch (0.0289 mm) away, brings a full-depth V cut closer.
  const v = programs[bad.files.findIndex(f=>f.tool.kind==='v')];
  const depth = Math.min(...v.flat().map(p=>p[2])), tan = Math.tan(Math.PI/6);
  const witness = {x:12+depth*tan/Math.cos(halfExterior)-.05,y:.04};
  const nearest = Math.min(...v.filter(([a,b])=>a[2]===depth && b[2]===depth)
    .map(([a,b])=>distanceToSegment(witness,{x:a[0],y:a[1]},{x:b[0],y:b[1]})));
  assert.ok(nearest<=.05*tan+.0002,`no cleanup cut within half a pitch of the witness: ${nearest}`);
});


const squareBar = [{closed:true, points:[[0,0],[20,0],[20,40],[0,40]]}];
const squareO = [reviewOutline([[-20,-20],[20,-20],[20,20],[-20,20]]),
  reviewOutline([[-8,-8],[-8,8],[8,8],[8,-8]])];
for (const [name, geometry] of [['square bar', squareBar], ['square O', squareO]]) {
  test(`CB-V2 ${name} publishes cleared floor corners in flat, V, flat order`, async t => {
    const {result,dir,profile} = await runV(t, (doc,tools) => {
      doc.layers[0].geometry = geometry;
      tools[0].materials = structuredClone(tools[0].materials);
      tools[0].materials.maple.stepdownMm = .40006;
    });
    assert.equal(result.ok,true,JSON.stringify(result.checks));
    assert.deepEqual(result.files.map(f=>f.tool.kind),['flat','v','flat']);
    const text = fs.readFileSync(path.join(dir,result.files[1].name),'utf8');
    assert.equal(checkProgram(text,profile,{clearance: { min: 3, max: 15 }, minZ:-3}).ok,true);
    let position=[0,0,0],feed=0;
    for(const block of text.split('\n')) {
      if(!/^G[01]\b/.test(block))continue;
      const next=[...position];
      for(const [,axis,value] of block.split(';')[0].matchAll(/([XYZF])(-?[\d.]+)/g)) {
        if(axis==='F')feed=+value;else next['XYZ'.indexOf(axis)]=+value;
      }
      const length=Math.hypot(...next.map((v,i)=>v-position[i]));
      if(/^G1\b/.test(block)&&length) {
        assert.ok(feed*Math.abs(next[2]-position[2])/length<=300.01,'V Z feed exceeds plunge');
        assert.ok(feed*Math.hypot(next[0]-position[0],next[1]-position[1])/length<=1000.01,'V XY feed exceeds recipe');
      }
      position=next;
    }
    const segments = programSegments(text);
    const floorRuns = segments.filter(([a,b])=>a[2]===-3 && b[2]===-3);
    const inset = 3*Math.tan(Math.PI/6);
    const witness = name === 'square bar' ? {x:inset+.1,y:inset+.3} : {x:-20+inset+.1,y:-20+inset+.3};
    const bottom=name==='square bar'?inset:-20+inset;
    const contourIndex=segments.findLastIndex(([a,b])=>a[2]===-3&&b[2]===-3&&
      Math.abs(a[1]-bottom)<.001&&Math.abs(b[1]-bottom)<.001&&Math.abs(a[0]-b[0])>10);
    const cornerIndex=segments.findIndex(([a,b])=>a[2]===-3&&b[2]===-3&&a[1]===b[1]&&
      a[1]>bottom+.01&&a[1]<bottom+.4);
    assert.ok(contourIndex>=0&&cornerIndex>contourIndex,'corner rows must follow the contour');
    const gap = Math.min(...floorRuns.map(([a,b])=>distanceToSegment(witness,{x:a[0],y:a[1]},{x:b[0],y:b[1]})));
    assert.ok(gap<=.05*Math.tan(Math.PI/6),`uncleared witness: ${gap}`);
    const seen = new Map();
    for(const [a,b] of segments) {
      if(b[2]>=0)continue;
      const key=b.slice(0,2).join(',');
      assert.ok((seen.get(key)??0)-b[2]<=.40006+1e-9);
      seen.set(key,Math.min(seen.get(key)??0,b[2]));
      for(let i=0;i<=10;i++) {
        const p={x:a[0]+(b[0]-a[0])*i/10,y:a[1]+(b[1]-a[1])*i/10,z:a[2]+(b[2]-a[2])*i/10};
        if(p.z>=0)continue;
        assert.ok(name==='square bar' ? p.x>=-.01&&p.x<=20.01&&p.y>=-.01&&p.y<=40.01 :
          Math.abs(p.x)<=20.01&&Math.abs(p.y)<=20.01&&(Math.abs(p.x)>=7.99||Math.abs(p.y)>=7.99));
        const clearance=Math.min(...geometry.flatMap(o=>o.points.map(([x,y],j)=>{
          const q=o.points[(j+1)%o.points.length];
          return distanceToSegment(p,{x,y},{x:q[0],y:q[1]});
        })));
        assert.ok(-p.z*Math.tan(Math.PI/6)-clearance<=.01,`cutter crosses outline at ${JSON.stringify(p)}`);
      }
    }
  });
}

test('CB-V2 residue coverage enforces half-spacing and keeps flat tolerance at 0.01 mm', () => {
  const {floorCorners,verifyFloor} = require('../src/vcarve');
  const pocket = {geometry:[{closed:true,points:[[0,0],[10,0],[10,10],[0,10]]}],depthMm:3,diameterMm:6.35};
  const flat = [[{x:3.175,y:3.175,z:-3},{x:6.825,y:3.175,z:-3}],
    [{x:6.825,y:3.175,z:-3},{x:6.825,y:6.825,z:-3}],
    [{x:6.825,y:6.825,z:-3},{x:3.175,y:6.825,z:-3}],
    [{x:3.175,y:6.825,z:-3},{x:3.175,y:3.175,z:-3}]];
  for(const [angleDeg,tipDiameterMm] of [[60,0],[90,.2]]) {
    const spacing=.1*Math.tan(angleDeg*Math.PI/360)+tipDiameterMm;
    const corners=floorCorners(pocket,flat,{angleDeg,tipDiameterMm,passDepthMm:.40006});
    const final=corners.filter(l=>l.every(p=>p.z===-3));
    assert.ok(final.length>10);
    for(const line of final)for(let i=1;i<line.length;i++) {
      const a=line[i-1],b=line[i],mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
      const flatDistance=Math.min(...flat.map(([u,v])=>distanceToSegment(mid,u,v)));
      assert.ok(flatDistance>=pocket.diameterMm/2+.01-.0002,'V pass leaves the residue');
    }
    verifyFloor(pocket,flat,tipDiameterMm,final,spacing);
    assert.throws(()=>verifyFloor(pocket,flat,tipDiameterMm,[],spacing),{code:'floor-not-cleared'});
    assert.throws(()=>verifyFloor(pocket,flat,tipDiameterMm,final,spacing/10),{code:'floor-not-cleared'});
    const ys=[...new Set(final.filter(l=>l.length===2&&l[0].y===l[1].y).map(l=>l[0].y))].sort((a,b)=>a-b);
    assert.ok(ys.length>2);
    const pitch=(Math.floor(spacing*10000)-2)/10000;
    assert.ok(pitch<=spacing);
    // Empty rows through already flat-cleared material do not become V paths.
    for(const y of ys)assert.ok(Math.abs(y/pitch-Math.round(y/pitch))<.0001);
    assert.ok(corners.flat().every(p=>p.x>=0&&p.x<=10&&p.y>=0&&p.y<=10&&p.z>=-3&&p.z<0));
  }
  const strip={geometry:[{closed:true,points:[[-5,-.5],[5,-.5],[5,.5],[-5,.5]]}],depthMm:3,diameterMm:.98};
  const line=[[{x:-5,y:0,z:-3},{x:5,y:0,z:-3}]];
  verifyFloor(strip,line,0);
  assert.throws(()=>verifyFloor({...strip,diameterMm:.94},line,0),{code:'floor-not-cleared'});
});

test('CB-V2 a floor narrower than the flat bit is cleared by V passes alone',async t=>{
  const {result,programs}=await reviewJob(t,d=>{
    d.layers[0].geometry=[reviewOutline([[-10,-10],[10,-10],[10,10],[-10,10]]),
      reviewOutline([[-8,-8],[-8,8],[8,8],[8,-8]])];
    d.layers[0].depthLimitMm=.6;
  });
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.tool.kind),['v']);
  assert.equal(programs[0].reduce((z,[,b])=>Math.min(z,b[2]),0),-.6);
  assert.deepEqual(result.layers[0].uses.map(u=>u.role),['v']);
  assert.deepEqual(result.files.map(f=>f.name), ['1-v-60.nc']);
  assert.equal(result.toolpaths[0].file, 1);
  assert.equal(result.layers[0].uses[0].file, 1);
});

test('CB-V2 V clearing covers a small separate floor the flat worker cannot enter',async t=>{
  const {result}=await reviewJob(t,d=>{
    d.layers[0].geometry=[...squareBar,{closed:true,points:[[25,0],[30,0],[30,20],[25,20]]}];
  });
  assert.equal(result.ok,true,JSON.stringify(result.checks));
  assert.deepEqual(result.files.map(f=>f.tool.kind),['flat','v']);
});

test('CB-V4 published square floor avoids a separate plunge for every cleanup row', async t => {
  const {result,dir,profile} = await runV(t, doc => {
    doc.layers = [doc.layers[0]];
    doc.layers[0].geometry = squareBar;
  });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  const file = result.files.find(f => f.tool.kind === 'v');
  const text = fs.readFileSync(path.join(dir,file.name), 'utf8');
  assert.equal(checkProgram(text,profile,{clearance: { min: 3, max: 15 }, minZ:-3}).ok,true);
  const entries = (text.match(/Direct Plunge/g) ?? []).length;
  t.diagnostic(`V entries: ${entries}`);
  assert.ok(entries < 80, `excessive cleanup entries: ${entries}`);
  assert.equal(Math.min(...programSegments(text).flatMap(s=>s.map(p=>p[2]))), -3);
});
