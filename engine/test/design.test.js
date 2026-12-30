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
test('invalid 0.2 and unknown 1.0 are refused', () => {
  assert.ok(codes(readDesign(REFUSE_0_2)).includes('field-invalid'));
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

test('schema matches shop fbf35ec; fixtures match frozen bytes from shop d7870b3', () => {
  const hashes = {
    "../schema/design.schema.json": "b70be863b56f455315b2ebfd669111fbe763b16da47fed8e85161b6eec0d160f",
    "fixtures/accept-0.1.json": "b594f0a0fd00fe56d79e5422331a0fc7610147aab252623cb10ca46f891b432d",
    "fixtures/accept-curved-0.1.json": "1747500527dc96b1731cb5dc71cb93be3055eac432d61f4d298fa33cb4178cb1",
    "fixtures/accept-island-0.2.json": "9cfc1eadb9cd8120f1d7c5338c0f713db006ec655a3581f73c977c0803310141",
    "fixtures/accept-key-tray-0.2.json": "c19de38219f695e8763890164fac63b35dc4bc33fa4ebda338650d82e5ca5876",
    "fixtures/accept-mirrored-0.2.json": "0cd4e882441e35058dda0fa96b1d889f5452a1b21fe53d1c21bf79737f80ee04",
    "fixtures/accept-precut-jig-0.2.json": "56a0ebd0d4b6756f09d1f3ea6789ab7aab0cb65b0784ce956a1ced52cc930fa8",
    "fixtures/manifest.json": "e1ec9846d4acf73121a6fc4725a8d768326837478e916f529a507f0568f13847",
    "fixtures/refuse-0.2.json": "7fa714e5ba79644991543402dc29b692e0029c7d9845fb15eb112a07bbe817f6",
    "fixtures/refuse-bowl-corebox-0.2.json": "5ab3e472c2461eb26af430e13120fc64143c589cb0a2c9694663fd01b59532bf",
    "fixtures/refuse-bowl-shallow-0.2.json": "90993c72c2e99c009d8f96970452c88d557ad773740487a51fce192cc64ee22c",
    "fixtures/refuse-early-release-0.2.json": "b85994044e4f5f2d8f6310fa69e1c3e73cac95b3d5c31773a81b7eb2b9987a03",
    "fixtures/refuse-fill-conflict-0.2.json": "9dee2275d84b8d4c6e7586b17f8ab422d771a94a51d11ff60e60bf73b27636ff",
    "fixtures/refuse-fill-depth-0.2.json": "fdbf4c3ea4a8d764a7499d493e0d5b89b981e5320bd0db0461a8299c463f7ea7",
    "fixtures/refuse-fill-region-0.2.json": "ff4e9ff9806e3ae225681d4bd84161cbe1f782e26f37e7c1e0efc4aaab0079e4",
    "fixtures/refuse-fillet-overlap-0.2.json": "c3c85b711e587fd529ca14fd53ada933f474bc4967599c6201316a249161ab20",
    "fixtures/refuse-finish-0.2.json": "94c92d4858706bd736a2bccf034adffd1a17145aeedca78d4a3ccac66f65727c",
    "fixtures/refuse-floor-depth-0.2.json": "42a922fdca4030be7998a9d3a71c81f634a52b4018ca6bf02fe3843f9e9a90bb",
    "fixtures/refuse-floor-reference-0.2.json": "42aeed44669a7ee0a3f5ba29d609300d9cddb6eee6392e002eaecafc8321ac36",
    "fixtures/refuse-holding-reference-0.2.json": "d4c410eb7be07f6118a4d9ac1f3df647e1da3e2db6da9afd594b94b4e3b8422c",
    "fixtures/refuse-holding-required-0.2.json": "45eebd766c85f84fd0fd6db31f3a0d6220dd8ed2ef79afa9ac9163ae8a487d16",
    "fixtures/refuse-inaccessible-edge-0.2.json": "f29599ca6920832d065a7f5e47e79c0644582335a20fe75597766b99faca7e79",
    "fixtures/refuse-long-point-0.1.json": "7cd473c18cb84e266425ccef51d2e0b78cbe796f3d6b94773739fa0eae18a796",
    "fixtures/refuse-missing-envelope-0.2.json": "3eec166ab7fc75698e8bd070b0c230cfcf45d32e148151a9848b744a4e9ed43b",
    "fixtures/refuse-missing-recipe-0.2.json": "3eec166ab7fc75698e8bd070b0c230cfcf45d32e148151a9848b744a4e9ed43b",
    "fixtures/refuse-missing-skin-0.2.json": "8bdf3e03fdc9ec08b8c67be3d04e80da7e8b2e77e4a97d1cb18ee5b78b2e385e",
    "fixtures/refuse-roundover-datum-0.2.json": "af992c78f06c981b41b735624ed5ef87d81b981e60877e1aa5fb485a0b8696dc",
    "fixtures/refuse-smuggled-field-0.1.json": "efadf0d542254bc8995129566711fc059a88a2c0bb92aeb277a2ea4acfa62ff9",
    "fixtures/refuse-thin-web-0.2.json": "3c0d2cefee26a2c7b41add223adfa4fbd5088220dcc5178e68951c77290f30ab",
    "fixtures/refuse-unknown-version.json": "6359b15b53cbe49e6e08473c338de7772147b9609df72214eb0d880c9cef2bb1"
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
  assert.ok(codes(readDesign(edit(doc => {
    doc.blank.thicknessMm = 0.3;
    doc.limits.minFloorMm = 0.1;
    doc.layers = [drill(0.2)];
  }))).includes('depth-beyond-stock'));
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

test('schema admits placement tabs only where the reader does: 0.2 through profiles', () => {
  const schema = JSON.parse(readFileSync(join(__dirname, '../schema/design.schema.json')));
  let placement = 0, legacy = 0;
  for (const version of schema.oneOf) for (const shape of version.properties.layers.items.anyOf) {
    const p = shape.properties;
    if (p.operation.const !== 'profile' || !p.tabs) continue;
    const kinds = (p.tabs.anyOf ?? [p.tabs]).map(t => t.properties.placement?.const ?? 'legacy');
    const through = Object.hasOwn(p, 'through');
    const expected = version.properties.version.const === '0.2' && through ? ['legacy', 'auto', 'fixed'] : ['legacy'];
    assert.deepEqual(kinds, expected, version.properties.version.const + ' ' + JSON.stringify(p.side) + (through ? ' through' : ' blind'));
    if (expected.length > 1) placement++; else legacy++;
  }
  assert.deepEqual([placement, legacy], [2, 6]);
});

test('schema exposes direction only on 0.2 kept-wall operations', () => {
  const schema = JSON.parse(readFileSync(join(__dirname, '../schema/design.schema.json')));
  let count = 0;
  for (const version of schema.oneOf) for (const shape of version.properties.layers.items.anyOf) {
    const p = shape.properties, op = p.operation.const;
    const expected = version.properties.version.const === '0.2' &&
      (['pocket','bowl-pocket','perimeter-channel','edge-roundover'].includes(op) || op === 'profile' && p.side.const !== 'on');
    assert.equal(Object.hasOwn(p, 'direction'), expected, version.properties.version.const+' '+op+' '+JSON.stringify(p.side));
    if (expected) {
      assert.deepEqual(p.direction, {type:'string',enum:['climb','conventional']});
      assert.ok(!shape.required.includes('direction'));
      count++;
    }
  }
  assert.equal(count, 6);
});
