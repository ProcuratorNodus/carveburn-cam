// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM

const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

const ACCEPT = readFileSync(join(__dirname, 'fixtures/accept-0.1.json'), 'utf8');
const REFUSE_0_2 = readFileSync(join(__dirname, 'fixtures/refuse-0.2.json'), 'utf8');
// Load within each test so the initial missing implementation fails each case.
const readDesign = json => require('../src/design').readDesign(json);
const errors = result => result.checks.filter(check => check.severity === 'error');
const codes = result => errors(result).map(check => check.code);

function edit(change) {
  const doc = JSON.parse(ACCEPT);
  change(doc);
  return JSON.stringify(doc);
}

const path = (points, closed = true) => ({ closed, points });
const pocket = geometry => ({ id: 'name', operation: 'pocket', tool: { kind: 'flat' }, depthMm: 2, geometry });
const engrave = geometry => ({ ...pocket(geometry), operation: 'engrave' });
const drill = depthMm => ({ id: 'drill', operation: 'drill', tool: { kind: 'drill' }, depthMm, geometry: [[0, 0]] });
const square = (x, y, size) => path([[x, y], [x + size, y], [x + size, y + size], [x, y + size]]);
const withVersion = version => edit(doc => { doc.version = version; });
const withOpenPath = id => edit(doc => { doc.layers.find(layer => layer.id === id).geometry[0].closed = false; });
const withReversedHole = () => edit(doc => { doc.layers[0].geometry[1].points.reverse(); });
const withPoint = point => edit(doc => { doc.layers = [pocket([path([[0, 0], point, [0, 5]])])]; });
const withBowTie = () => edit(doc => { doc.layers = [pocket([path([[0, 0], [5, 5], [0, 5], [5, 0]])])]; });
const withOverlap = () => edit(doc => { doc.layers = [pocket([square(0, 0, 5), square(2, 2, 5)])]; });
const withDuplicateId = () => edit(doc => { doc.layers[1].id = doc.layers[0].id; });
const withDepthAndThrough = () => edit(doc => { doc.layers[1].depthMm = 1; });
const withDrillDepth = depth => edit(doc => { doc.layers = [drill(depth)]; });

function notchedBlank(doc) {
  delete doc.blank.diameterMm;
  doc.blank.shape = 'outline';
  doc.blank.outline = path([[-20, -20], [20, -20], [20, 20], [5, 20], [5, 0], [-5, 0], [-5, 20], [-20, 20]]);
}

function withNotchedBlankAndChord() {
  return edit(doc => {
    notchedBlank(doc);
    doc.layers = [engrave([path([[-10, 10], [10, 10]], false)])];
  });
}

test('the accepted fixture reads with no errors', () => assert.deepEqual(errors(readDesign(ACCEPT)), []));
test('0.2 and 1.0 are refused', () => {
  assert.ok(codes(readDesign(REFUSE_0_2)).includes('version-unsupported'));
  assert.ok(codes(readDesign(withVersion('1.0'))).includes('version-unsupported'));
});
test('an open path in a pocket layer is refused', () => assert.ok(codes(readDesign(withOpenPath('name'))).includes('geometry-open')));
test('a hole wound the wrong way is refused', () => assert.ok(codes(readDesign(withReversedHole())).includes('geometry-orientation')));
test('a point off the 101.6 mm blank is refused', () => assert.ok(codes(readDesign(withPoint([60, 0]))).includes('geometry-outside-blank')));
test('a segment crossing the notch of a concave blank is refused', () => assert.ok(codes(readDesign(withNotchedBlankAndChord())).includes('geometry-outside-blank')));
test('a bow-tie path is refused', () => assert.ok(codes(readDesign(withBowTie())).includes('geometry-self-intersects')));
test('two overlapping contours in one layer are refused', () => assert.ok(codes(readDesign(withOverlap())).includes('geometry-overlaps')));
test('a duplicate layer id, and depth with through, are refused', () => {
  assert.ok(codes(readDesign(withDuplicateId())).includes('field-invalid'));
  assert.ok(codes(readDesign(withDepthAndThrough())).includes('field-invalid'));
});
test('a blind drill deeper than the stock limit is refused', () => assert.ok(codes(readDesign(withDrillDepth(17))).includes('depth-beyond-stock')));

test('the long-point fixture is refused with field-invalid', () => {
  const json = readFileSync(join(__dirname, 'fixtures/refuse-long-point-0.1.json'), 'utf8');
  const result = readDesign(json);
  assert.equal(result.doc, null);
  assert.ok(errors(result).some(check => check.code === 'field-invalid' &&
    check.message === 'A point must be a pair of finite numbers'));
});

test('schema and fixtures match the frozen shop bytes at 7f00ec7', () => {
  const hashes = {
    '../schema/design.schema.json': '814d89873a9b0d6fefdd283c5affb3d1620e5a4ad33f867e24f7d568d118f2a6',
    'fixtures/accept-curved-0.1.json': '1747500527dc96b1731cb5dc71cb93be3055eac432d61f4d298fa33cb4178cb1',
    'fixtures/accept-0.1.json': 'b594f0a0fd00fe56d79e5422331a0fc7610147aab252623cb10ca46f891b432d',
    'fixtures/refuse-0.2.json': '7fa714e5ba79644991543402dc29b692e0029c7d9845fb15eb112a07bbe817f6',
    'fixtures/refuse-long-point-0.1.json': '7cd473c18cb84e266425ccef51d2e0b78cbe796f3d6b94773739fa0eae18a796'
  };
  for (const [file, hash] of Object.entries(hashes)) {
    assert.equal(createHash('sha256').update(readFileSync(join(__dirname, file))).digest('hex'), hash, file);
  }
});

test('the reader returns a document only for valid JSON in the listed format', () => {
  assert.deepEqual(readDesign(ACCEPT).doc, JSON.parse(ACCEPT));
  for (const [json, code] of [['{', 'field-invalid'], ['null', 'field-invalid'], [edit(doc => { doc.format = 'other'; }), 'format-unknown']]) {
    const result = readDesign(json);
    assert.equal(result.doc, null);
    assert.ok(codes(result).includes(code));
    for (const check of result.checks) assert.equal(typeof check.message, 'string');
  }
});

test('required fields, finite numbers and field ranges are checked', () => {
  const invalid = [
    doc => { delete doc.id; }, doc => { doc.id = 'bad'; }, doc => { doc.createdAt = '2026-02-30T00:00:00Z'; },
    doc => { delete doc.source.template; }, doc => { doc.source.inputs = []; }, doc => { doc.source.kind = 'bad'; },
    doc => { delete doc.blank.material; }, doc => { doc.blank.origin = 'bad'; }, doc => { doc.blank.diameterMm = 0; },
    doc => { doc.blank.thicknessMm = 3; }, doc => { doc.limits.minFloorMm = -1; }, doc => { doc.limits.minFloorMm = 19.05; },
    doc => { doc.geometryToleranceMm = 0; }, doc => { doc.geometryToleranceMm = 0.0201; }, doc => { delete doc.layers; },
    doc => { doc.layers[0].tool.maxDiameterMm = -1; }, doc => { doc.layers[0].tool = { kind: 'v' }; },
    doc => { doc.layers[0].depthMm = 0; }, doc => { doc.layers[1].through = false; },
    doc => { doc.layers[1].side = 'bad'; }, doc => { doc.layers[1].tabs.heightMm = 0; },
    doc => { doc.layers[0].geometry[0].points[0] = [1]; }, doc => { doc.layers[0].geometry[0].points[0] = [1, 2, 3]; },
    doc => { doc.layers[0].geometry[0].points = [[0, 0], [1, 0]]; }
  ];
  for (const change of invalid) assert.ok(codes(readDesign(edit(change))).includes('field-invalid'), change.toString());
  assert.ok(codes(readDesign(ACCEPT.replace('"Ava"', '1e999'))).includes('field-invalid'));
});

test('blind depths use the default floor and V-carve limits do not set a fixed depth', () => {
  for (const operation of ['pocket', 'engrave', 'profile', 'drill']) {
    const json = edit(doc => {
      delete doc.limits;
      const layer = operation === 'drill' ? drill(17) : { ...pocket([square(0, 0, 3)]), operation, depthMm: 17 };
      if (operation === 'profile') layer.side = 'inside';
      doc.layers = [layer];
    });
    assert.ok(codes(readDesign(json)).includes('depth-beyond-stock'), operation);
  }
  assert.deepEqual(errors(readDesign(edit(doc => {
    doc.layers = [{ id: 'v', operation: 'v-carve', tool: { kind: 'v', angleDeg: 60 }, depthLimitMm: 30, geometry: [square(0, 0, 3)] }];
  }))), []);
  assert.deepEqual(errors(readDesign(withDrillDepth(16.05))), []);
  assert.deepEqual(errors(readDesign(edit(doc => {
    doc.blank.thicknessMm = 0.3;
    doc.limits.minFloorMm = 0.1;
    doc.layers = [drill(0.2)];
  }))), []);
});

test('rounded duplicate vertices and backtracking segments are refused', () => {
  for (const points of [[[0, 0], [0.00001, 0], [2, 2]], [[0, 0], [2, 0], [2, 2], [0, 0]]]) {
    assert.ok(codes(readDesign(edit(doc => { doc.layers = [pocket([path(points)])]; }))).includes('field-invalid'));
  }
  assert.ok(codes(readDesign(edit(doc => {
    doc.layers = [engrave([path([[0, 0], [3, 0], [1, 0]], false)])];
  }))).includes('geometry-self-intersects'));
});

test('nested islands, disjoint layers and open line geometry are allowed', () => {
  assert.deepEqual(errors(readDesign(edit(doc => {
    const hole = square(-5, -5, 10);
    hole.points.reverse();
    doc.layers = [pocket([square(-10, -10, 20), hole, square(-2, -2, 4)]),
      { ...engrave([path([[0, 0], [1, 1]], false)]), id: 'line' }];
  }))), []);
  assert.ok(codes(readDesign(edit(doc => {
    doc.layers = [pocket([square(0, 0, 5), square(5, 0, 5)])];
  }))).includes('geometry-overlaps'));
});

test('concave blank checks include the closing segment and accept edge tolerance', () => {
  const withLine = (points, closed = false) => edit(doc => {
    notchedBlank(doc);
    doc.layers = [engrave([path(points, closed)])];
  });
  assert.ok(codes(readDesign(withLine([[-10, 10], [-10, -10], [10, -10], [10, 10]], true))).includes('geometry-outside-blank'));
  assert.deepEqual(errors(readDesign(withLine([[-5.01, 10], [-4.99, 10]]))), []);
  assert.deepEqual(errors(readDesign(withLine([[-10, 10], [-10, -10], [10, -10], [10, 10]]))), []);
  assert.deepEqual(errors(readDesign(withLine([[-20.01, -10], [-20.01, 10]]))), []);
  assert.ok(codes(readDesign(withLine([[-20.03, -10], [-20.03, 10]]))).includes('geometry-outside-blank'));
  // A narrow notch can be covered entirely by the tolerance of its two edges.
  for (const width of [0.03, 0.05]) {
    const result = readDesign(edit(doc => {
      notchedBlank(doc);
      doc.blank.outline.points[3][0] = -5 + width;
      doc.blank.outline.points[4][0] = -5 + width;
      doc.layers = [engrave([path([[-10, 10], [10, 10]], false)])];
    }));
    assert.equal(codes(result).includes('geometry-outside-blank'), width > 0.04);
  }
});

test('corner origins, circle tolerance and drill points obey the blank boundary', () => {
  assert.deepEqual(errors(readDesign(edit(doc => {
    doc.blank = { ...doc.blank, shape: 'rect', origin: 'bottom-left', widthMm: 10, heightMm: 10 };
    delete doc.blank.diameterMm;
    doc.layers = [pocket([square(0, 0, 10)])];
  }))), []);
  assert.deepEqual(errors(readDesign(edit(doc => {
    doc.blank = { ...doc.blank, shape: 'rect', origin: 'bottom-left', widthMm: 1, heightMm: 1 };
    delete doc.blank.diameterMm;
    doc.layers = [{ ...drill(2), geometry: [[1.02, 0.5]] }];
  }))), []);
  for (const [x, ok] of [[50.819, true], [50.821, false]]) {
    const result = readDesign(edit(doc => { doc.layers = [{ ...drill(2), geometry: [[x, 0]] }]; }));
    assert.equal(codes(result).includes('geometry-outside-blank'), !ok);
  }
});
