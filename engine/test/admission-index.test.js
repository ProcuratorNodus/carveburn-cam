// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { readDesign } = require('../src/design');
const { readDesign: exhaustive } = require('./support/admission-base.cjs');

const fixture = require('./fixtures/accept-0.1.json');
const ring = (points, closed = true) => ({ points, closed });
const box = (x, y, w, h = w) => ring([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
  .map(p => p.map(n => Number(n.toFixed(4)))));
function document(geometry, operation = 'pocket') {
  const doc = structuredClone(fixture);
  doc.layers = [{ id: 'ava', operation, geometry, depthMm: 2, tool: { kind: 'flat' } }];
  delete doc.render;
  return doc;
}
function parity(doc, label) {
  const json = JSON.stringify(doc);
  const actual = readDesign(json);
  assert.deepEqual(actual, exhaustive(json), label);
  return actual;
}

// Compile at the real module location so only admission is instrumented, with
// ordinary CommonJS dependencies and no timing-dependent assertions.
function countedReader(filename = require.resolve('../src/design')) {
  let source = fs.readFileSync(filename, 'utf8');
  assert.ok(source.includes('function segmentsIntersect('));
  source = 'const admissionCounts = { intersections: 0 };\n' + source.replace(
    'function segmentsIntersect([a, b], [c, d]) {',
    'function segmentsIntersect([a, b], [c, d]) { admissionCounts.intersections++;');
  source += `
    admissionCounts.work = [];
    if (typeof admissionWork === 'function') {
      const original = admissionWork;
      admissionWork = function () {
        const work = original();
        admissionCounts.work.push(work);
        return work;
      };
    }
    module.exports.admissionCounts = admissionCounts;
    module.exports.admissionGeometry = { readPath, insidePolygon,
      createWork: typeof admissionWork === 'function' ? admissionWork : () => undefined };
  `;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = module.paths;
  loaded._compile(source, filename);
  return loaded.exports;
}

test('all design fixtures have the complete d1d70a9 admission answer', t => {
  let count = 0;
  for (const file of fs.readdirSync(path.join(__dirname, 'fixtures'), { recursive: true })) {
    if (!file.endsWith('.json')) continue;
    const json = fs.readFileSync(path.join(__dirname, 'fixtures', file), 'utf8');
    if (JSON.parse(json).format !== 'carveburn.design') continue;
    assert.deepEqual(readDesign(json), exhaustive(json), file);
    count++;
  }
  assert.equal(count, 41, 'all frozen design fixtures were exercised');
  t.diagnostic(`${count} design fixtures, including every check field and document`);
});

test('long parallel segments with overlapping X and Y bounds have a finite admission ceiling', t => {
  const reader = countedReader();
  const geometry = Array.from({ length: 6000 }, (_, i) => {
    const offset = i / 10000;
    return ring([[-10, Number((-10 + offset).toFixed(4))], [10, Number((10 + offset).toFixed(4))]], false);
  });
  const start = performance.now();
  const doc = document(geometry, 'engrave');
  doc.layers.push({ ...doc.layers[0], id: 'later', geometry: [ring([[0, 0], [4, 0], [2, 0]], false)] });
  const result = reader.readDesign(JSON.stringify(doc));
  assert.equal(result.doc, null);
  assert.deepEqual(result.checks, [{ code: 'geometry-too-dense', severity: 'error', layer: 'ava',
    message: 'Geometry is too dense to verify within the admission work limit' },
  { code: 'geometry-self-intersects', severity: 'error', layer: 'later', message: 'Path crosses, touches or retraces itself' }]);
  assert.equal(reader.admissionCounts.work.length, 2);
  assert.equal(reader.admissionCounts.work[0].used, 50000001);
  assert.ok(reader.admissionCounts.intersections <= 12500000);
  t.diagnostic(`6000 long parallel segments: ${(performance.now() - start).toFixed(1)} ms, ` +
    `${reader.admissionCounts.work[0].used} charged visits, ${reader.admissionCounts.intersections} exact predicates`);
  // The budget is local to each layer and invocation. Refusing one layer must
  // not suppress an ordinary later layer's checks or poison a subsequent read.
  const small = document(geometry.slice(0, 30), 'engrave');
  assert.deepEqual(reader.readDesign(JSON.stringify(small)), exhaustive(JSON.stringify(small)));
});

test('the probe parity cases retain their complete answers', () => {
  const outer = box(10, 10, 10), hole = box(12, 12, 2);
  hole.points.reverse();
  const cases = [[outer], [outer, hole], [outer, box(18, 18, 3)],
    [outer, box(20, 20, 3)], [outer, box(20, 14, 3)],
    [outer, box(12, 12, 2)], [outer, outer],
    [ring([[10, 10], [20, 10], [15, 10], [20, 20], [10, 20]])],
    [ring([[10, 10], [20, 20], [20, 10], [10, 20]])],
    [ring([[10, 10], [10, 10], [12, 12]])],
    [outer, hole, box(12.2, 12.2, 0.5)]];
  for (const [index, geometry] of cases.entries()) parity(document(geometry), `probe ${index}`);
});

test('named boundary cases exercise the expected contact and orientation refusals', () => {
  const reversed = box(-5, -5, 10);
  reversed.points.reverse();
  const cases = [
    ['touching edges', [box(0, 0, 5), box(5, 0, 5)], 'pocket', ['geometry-overlaps']],
    ['point contact', [box(0, 0, 5), box(5, 5, 2)], 'pocket', ['geometry-overlaps']],
    ['shared endpoints', [ring([[0, 0], [1, 1]], false), ring([[1, 1], [2, 0]], false)],
      'engrave', ['geometry-overlaps']],
    ['collinear overlap', [ring([[0, 0], [4, 0]], false), ring([[2, 0], [6, 0]], false)],
      'engrave', ['geometry-overlaps']],
    ['adjacent retrace', [ring([[0, 0], [4, 0], [2, 0]], false)], 'engrave', ['geometry-self-intersects']],
    ['closing retrace', [ring([[0, 0], [4, 0], [4, 4], [0, 4], [2, 0]])], 'pocket', ['geometry-self-intersects']],
    ['crossing contours', [ring([[-5, -5], [5, 5]], false), ring([[-5, 5], [5, -5]], false)],
      'engrave', ['geometry-overlaps']],
    ['orientation flip', [reversed], 'pocket', ['geometry-orientation']],
    ['nested holes', [box(-10, -10, 20), reversed, box(-2, -2, 4)], 'pocket', []],
    ['open area', [ring([[0, 0], [4, 0], [4, 4]], false)], 'pocket', ['geometry-open']],
    ['open line', [ring([[0, 0], [4, 0], [4, 4]], false)], 'engrave', []],
    ['separated by one grid unit', [box(0, 0, 1), box(1.0001, 0, 1)], 'pocket', []]
  ];
  for (const [name, geometry, operation, expected] of cases) {
    assert.deepEqual(parity(document(geometry, operation), name).checks.map(c => c.code), expected, name);
  }
});

test('nesting box queries preserve exact ray crossings at vertices and former bucket boundaries', t => {
  const current = countedReader().admissionGeometry;
  const old = countedReader(require.resolve('./support/admission-base.cjs')).admissionGeometry;
  const outlines = [box(0, 0, 64).points,
    [[0, 0], [64, 0], [64, 64], [40, 64], [40, 16], [24, 16], [24, 64], [0, 64]]];
  let queries = 0;
  for (const outline of outlines) {
    const points = outline.flatMap((a, index) => {
      const b = outline[(index + 1) % outline.length];
      return Array.from({ length: 64 }, (_, i) => a.map((v, axis) => v + (b[axis] - v) * i / 64));
    });
    for (const vertices of [points, points.toReversed()]) {
      const work = current.createWork();
      const fail = (...args) => assert.fail(JSON.stringify(args));
      const actual = current.readPath(ring(vertices), true, fail, work);
      const expected = old.readPath(ring(vertices), true, fail);
      const ys = Array.from({ length: 129 }, (_, i) => i / 2).flatMap(y => [y - 0.0001, y, y + 0.0001]);
      for (const y of ys) for (const x of [-1, 0, 0.0001, 24, 32, 40, 63.9999, 64, 65]) {
        const point = { xy: [x, y], grid: [x, y].map(n => BigInt(Math.round(n * 10000))) };
        assert.equal(current.insidePolygon(point, actual.segments, work), old.insidePolygon(point, expected.segments),
          `ray crossing at ${x},${y}`);
        queries++;
      }
    }
  }
  t.diagnostic(`${queries} exact ray comparisons across inclusive query boundaries`);
});

test('cached blank units preserve decimal tolerances, origins, corners and large-coordinate fallback', () => {
  for (const shape of ['circle', 'rect']) for (const origin of ['center', 'bottom-left', 'bottom-right', 'top-left', 'top-right']) {
    for (const tolerance of [0.02, 0.0001, 0.00003, 1e-9]) {
      const doc = document([]);
      const size = 2.3456789012345;
      doc.blank = { shape, origin, thicknessMm: 19.05, material: 'maple',
        ...(shape === 'circle' ? { diameterMm: size } : { widthMm: size, heightMm: 4.00001 }) };
      doc.geometryToleranceMm = tolerance;
      doc.layers = [{ id: 'ava', operation: 'drill', tool: { kind: 'drill' }, depthMm: 1,
        geometry: [-4.0201, -4.02, -2.3458, -2.3457, -2.3456, -1.1729, -1.1728, 0, 0.0001,
          1.1728, 1.1729, 2.3456, 2.3457, 2.3458, 4.02, 4.0201, 1e20, -1e20]
          .flatMap(x => [0, 1, 2.0001, -2.0001].map(y => [x, y])) }];
      parity(doc, `blank ${shape}/${origin}/${tolerance}`);
    }
  }
  for (const diameterMm of [2e20, 200000000000000200000, 1e-9]) {
    const doc = document([]);
    doc.blank = { shape: 'circle', origin: 'center', thicknessMm: 19.05, material: 'maple', diameterMm };
    doc.layers = [{ id: 'ava', operation: 'drill', tool: { kind: 'drill' }, depthMm: 1,
      geometry: [[1e20, 0], [-1e20, 0], [100000000000000100000, 0], [0, 0], [0.0001, 0]] }];
    parity(doc, `large/tiny blank ${diameterMm}`);
  }
  const doc = document([]);
  doc.blank = { shape: 'circle', origin: 'center', thicknessMm: 19.05, material: 'maple', diameterMm: 200000000000000.03 };
  doc.geometryToleranceMm = 0.001;
  doc.layers = [{ id: 'ava', operation: 'drill', tool: { kind: 'drill' }, depthMm: 1,
    geometry: [[100000000000000.02, 0]] }];
  assert.deepEqual(parity(doc, 'large fractional toFixed/toString disagreement').checks.map(c => c.code),
    ['geometry-outside-blank']);
});

test('generated contacts, retraces, nesting, orientations and open paths match the oracle', t => {
  const shapes = [
    box(-10, -10, 20), box(-8, -8, 16), box(-5, -5, 10), box(-2, -2, 4),
    box(10, 10, 2), box(10, 0, 2), box(0, 0, 2),
    ring([[0, 0], [4, 0], [2, 0], [4, 4], [0, 4]]), // adjacent retrace
    ring([[0, 0], [4, 0], [4, 4], [0, 4], [2, 0]]), // closing retrace
    ring([[0, 0], [4, 4], [0, 4], [4, 0]]),
    ring([[0, 0], [4, 0], [4, 4], [2, 0], [0, 4]]), // nonadjacent point contact
    ring([[0, 0], [4, 0], [4, 4], [1, 0], [3, 0], [0, 4]]), // collinear overlap
    ring([[0, 0], [4, 0], [4, 4], [0, 0], [0, 4]]), // shared endpoint
    ring([[0, 0], [4, 0], [8, 0]]), // forward collinear
    ring([[0, 0], [2, 0], [2, 0]]), // repeated consecutive point
    ring([[0, 0], [4, 0.0001], [8, 0.0003]]),
    ring([[0, 0], [0.00001, 0], [1, 1]])
  ];
  let count = 0;
  for (let i = 0; i < shapes.length; i++) for (let j = 0; j < shapes.length; j++) {
    for (const operation of ['pocket', 'engrave']) {
      const geometry = structuredClone([shapes[i], shapes[j], shapes[(i + j) % shapes.length]]);
      if (i % 2) geometry[0].points.reverse();
      if (j % 2) geometry[1].closed = false;
      if (i % 3 === 0) geometry.reverse();
      parity(document(geometry, operation), `contacts ${i}/${j}/${operation}`);
      count++;
    }
  }
  // Deterministic arbitrary paths exercise box ties, vertical edges, multiple
  // simultaneous refusals and report ordering without pre-filtering validity.
  let state = 713;
  const random = n => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % n; };
  for (let i = 0; i < 500; i++) {
    const geometry = Array.from({ length: 1 + random(5) }, () => ring(
      Array.from({ length: 2 + random(10) }, () => [random(31) - 15, random(31) - 15]), Boolean(random(2))));
    parity(document(geometry, i % 2 ? 'engrave' : 'pocket'), `random ${i}`);
    count++;
  }
  const nested = [box(-15, -15, 30), box(-10, -10, 20), box(-5, -5, 10)];
  nested[1].points.reverse();
  for (let rotation = 0; rotation < 3; rotation++) {
    parity(document(nested), `nested ${rotation}`);
    nested.push(nested.shift());
    count++;
  }
  t.diagnostic(`${count} generated differential documents`);
});

test('dense synthetic Ava art visits only nearby edge pairs for self and inter-contour checks', t => {
  const circle = (n, x, radius) => ring(Array.from({ length: n }, (_, i) => {
    const a = i * 2 * Math.PI / n;
    return [x + radius * Math.cos(a), radius * Math.sin(a)].map(v => Number(v.toFixed(4)));
  }));
  const hole = circle(1024, 0, 10);
  hole.points.reverse();
  const cases = [[circle(4096, 0, 20)],
    Array.from({ length: 32 }, (_, i) => circle(128, -31 + i * 2, 0.4)),
    [circle(2048, 0, 20), hole, circle(1024, 0, 4)]];
  for (const geometry of cases) {
    const json = JSON.stringify(document(geometry));
    const reader = countedReader();
    const answer = reader.readDesign(json);
    assert.deepEqual(answer, exhaustive(json));
    assert.ok(answer.doc);
    const edges = geometry.reduce((sum, p) => sum + p.points.length, 0);
    t.diagnostic(`${geometry.length} rings / ${edges} edges: ${reader.admissionCounts.intersections} predicate pairs`);
    assert.ok(reader.admissionCounts.intersections < edges * 8,
      `admission offered ${reader.admissionCounts.intersections} pairs for ${edges} edges`);
    assert.equal(reader.admissionCounts.work.length, 1);
    const work = reader.admissionCounts.work[0];
    t.diagnostic(`${work.pairs} visited box candidates; ${work.used} total charged visits`);
    assert.ok(work.pairs < edges * 32, `index visited ${work.pairs} candidates for ${edges} edges`);
  }
});

test('a long early edge cannot hold expired cross-contour ranges in the candidate scan', t => {
  const samples = 2048;
  const grid = v => Number(v.toFixed(4));
  const first = ring(Array.from({ length: samples + 1 }, (_, i) => [grid(-19 + 38 * i / samples), 15]), false);
  const second = ring([[-20, 20], [20, 20], [20, 10],
    ...Array.from({ length: samples }, (_, i) => [grid(20 - 40 * (i + 1) / samples), 10])], false);
  const json = JSON.stringify(document([first, second], 'engrave'));
  const reader = countedReader(), result = reader.readDesign(json);
  assert.deepEqual(result, exhaustive(json));
  assert.ok(result.doc);
  const edges = first.points.length + second.points.length - 2;
  const work = reader.admissionCounts.work[0];
  t.diagnostic(`${edges} edges; ${work.used} charged visits, ${work.pairs} box candidates`);
  assert.ok(work.used < edges * 32, `cross-contour verification used ${work.used} visits for ${edges} edges`);
});


test('sparse islands and hatch keep the base answer', async t => {
  const islands = n => Array.from({ length: n }, (_, i) => box(i % 100, Math.floor(i / 100), 0.5));
  const hatch = ring(Array.from({ length: 10200 }, (_, i) => {
    const y = Number((i * 0.01).toFixed(4));
    return i % 2 ? [[20, y], [0, y]] : [[0, y], [20, y]];
  }).flat(), false);
  for (const [name, geometry, operation] of [
    ['5800 pocket islands', islands(5800), 'pocket'],
    ['10001 engrave islands', islands(10001), 'engrave'],
    ['10200 hatch rungs', [hatch], 'engrave']
  ]) await t.test(name, () => {
    const doc = document(geometry, operation);
    doc.blank = { shape: 'rect', widthMm: 110, heightMm: 110, thicknessMm: 19.05,
      material: 'maple', origin: 'bottom-left' };
    const json = JSON.stringify(doc), reader = countedReader();
    const expected = exhaustive(json), actual = reader.readDesign(json);
    assert.ok(expected.doc, 'the frozen oracle admits the sparse geometry');
    assert.deepEqual(expected.checks, []);
    // Check admission before deepEqual to keep a failing log free of the huge document.
    assert.ok(actual.doc, `sparse art refused: ${JSON.stringify(actual.checks)}`);
    assert.deepEqual(actual, expected);
    const edges = geometry.reduce((sum, p) => sum + p.points.length - (p.closed ? 0 : 1), 0);
    const work = reader.admissionCounts.work[0];
    t.diagnostic(`${name}: ${work.used} work / ${edges} edges`);
    assert.ok(work.used < 32 * edges, `${work.used} visits for ${edges} edges`);
  });
});

test('blank-outline admission exhaustion has no layer and leaves later checks independent', t => {
  // Noncrossing slanted rungs have overlapping X/Y boxes. The return around
  // the outside closes the outline without a shortcut crossing the rungs.
  const points = Array.from({ length: 12000 }, (_, i) =>
    [i % 2 ? 10 : -10, Number(((i % 2 ? 10 : -10) + i / 10000).toFixed(4))]);
  points.push([11, 12], [11, -11], [-11, -11], [-11, -10]);
  const doc = document([ring([[100, 100], [104, 100], [102, 100]], false)], 'engrave');
  doc.blank = { shape: 'outline', outline: ring(points), thicknessMm: 19.05, material: 'maple', origin: 'center' };
  const reader = countedReader(), result = reader.readDesign(JSON.stringify(doc));
  assert.equal(result.doc, null);
  assert.deepEqual(result.checks, [
    { code: 'geometry-too-dense', severity: 'error',
      message: 'Geometry is too dense to verify within the admission work limit' },
    { code: 'geometry-self-intersects', severity: 'error', layer: 'ava',
      message: 'Path crosses, touches or retraces itself' }
  ]);
  assert.equal(reader.admissionCounts.work.length, 2);
  assert.equal(reader.admissionCounts.work[0].used, 50000001);
  assert.ok(reader.admissionCounts.work[1].used < 32);
  assert.deepEqual(reader.readDesign(JSON.stringify(document([box(0, 0, 1)]))),
    exhaustive(JSON.stringify(document([box(0, 0, 1)]))));
  t.diagnostic('real 50M blank-outline budget exhausted; null region skips blank containment');
});


test('spatial contour order retains overlap and orientation report order', () => {
  const geometry = Array.from({ length: 20 }, (_, i) => {
    const contour = box(20 - 2 * i, 0, 2);
    if (i % 3 === 0) contour.points.reverse();
    return contour;
  });
  const result = parity(document(geometry), 'reverse spatial order across multiple tree leaves');
  assert.equal(result.checks.filter(c => c.code === 'geometry-overlaps').length, 19);
  // The oracle's boundary-point nesting includes contacts with reversed
  // neighbours; its original ray rule yields thirteen orientation checks.
  assert.equal(result.checks.filter(c => c.code === 'geometry-orientation').length, 13);
});
