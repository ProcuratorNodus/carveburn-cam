// SPDX-License-Identifier: AGPL-3.0-only
// The whole-output comparisons fail with one short line, never with assert's full diff.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertSameBytes, assertSameData, assertSameOutput, firstDifference } = require('./support/same-output');

const failure = fn => { try { fn(); } catch (e) { return e; } assert.fail('expected a failure'); };

test('equal bytes and equal data pass', () => {
  assertSameBytes(Buffer.from('G0 X1\nG1 Z-1\n'), Buffer.from('G0 X1\nG1 Z-1\n'), 'nc');
  assertSameData({ a: [1, { b: 'x' }], c: null }, { c: null, a: [1, { b: 'x' }] }, 'key order is ignored');
  assertSameOutput(Buffer.from('x'), Buffer.from('x'), 'bytes');
  assertSameOutput({ a: 1 }, { a: 1 }, 'data');
});

test('differing bytes name the offset, line, sizes and digests', () => {
  const e = failure(() => assertSameBytes(Buffer.from('G0 X1\nG1 Z-1\nG1 X2\n'), Buffer.from('G0 X1\nG1 Z-2\nG1 X2\n'), 'case/1.nc'));
  assert.equal(e.code, 'ERR_ASSERTION');
  assert.match(e.message, /^case\/1\.nc: bytes differ at offset 11 \(line 2\); 19 vs 19 bytes; sha256 [0-9a-f]{16} vs [0-9a-f]{16}; near /);
  const shorter = failure(() => assertSameBytes(Buffer.from('ab'), Buffer.from('abc'), 'len'));
  assert.match(shorter.message, /offset 2 \(line 1\); 2 vs 3 bytes/);
});

test('a 1 MB pair that differs throughout fails with one short line', () => {
  // assert.deepEqual on this pair builds a diff of millions of lines; this must not.
  const a = Buffer.alloc(1 << 20, 0x41), b = Buffer.alloc(1 << 20, 0x42);
  const e = failure(() => assertSameBytes(a, b, 'big'));
  assert.ok(e.message.length < 400, e.message.length + ' chars');
  assert.match(e.message, /offset 0 \(line 1\); 1048576 vs 1048576 bytes/);
  const big = n => ({ rows: Array.from({ length: n }, (_, i) => ({ i, g: 'G1 X' + i })) });
  const d = failure(() => assertSameData(big(50000), { rows: big(50000).rows.map(r => ({ ...r, i: r.i + 1 })) }, 'result.json'));
  assert.equal(d.message, 'result.json: data differ at $.rows[0].i (0 vs 1)');
});

test('first difference follows deepStrictEqual rules for JSON data', () => {
  assert.equal(firstDifference({ a: 1 }, { a: 1 }), null);
  assert.equal(firstDifference({ a: 1 }, { a: 1, b: 2 }), '$.b (missing on the actual side)');
  assert.equal(firstDifference({ a: 1, b: 2 }, { a: 1 }), '$.b (missing on the expected side)');
  assert.equal(firstDifference([1, 2], [1, 2, 3]), '$.length (2 vs 3)');
  assert.equal(firstDifference({ a: [0] }, { a: [-0] }), '$.a[0] (0 vs -0)');
  assert.equal(firstDifference({ a: '1' }, { a: 1 }), '$.a ("1" vs 1)');
  assert.equal(firstDifference({ a: [] }, { a: {} }), '$.a (array vs object)');
  assert.equal(firstDifference({ a: null }, { a: {} }), '$.a (null vs object)');
  assert.match(firstDifference(['G1 X1 Y2'], ['G1 X1 Y3']), /^\$\[0\] \(strings differ at char 7; 8 vs 8 chars; near /);
  assert.equal(firstDifference(NaN, NaN), null);
});

test('no engine test compares whole outputs with assert.deepEqual', () => {
  // A whole file or result goes through support/same-output.js; see its header for why.
  const pattern = /\.deep(?:Strict)?Equal\(\s*(?:fs\.)?(?:readFileSync|comparable)\(/;
  const offenders = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (/\.(c?js)$/.test(entry.name))
        fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => { if (pattern.test(line)) offenders.push(path.relative(__dirname, file) + ':' + (i + 1)); });
    }
  };
  walk(__dirname);
  assert.deepEqual(offenders, []);
});
