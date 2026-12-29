// SPDX-License-Identifier: AGPL-3.0-only
// Compare whole outputs without assert.deepEqual. When two values differ, Node's assert builds a
// full diff of both before the error can be caught or printed. For two 92 KB programs that differ
// throughout, that diff needed more than 4 GB, and for 1 MB results far more. These helpers fail
// with one short line that names the first difference instead.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const digest = b => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const around = (s, i) => JSON.stringify(s.slice(Math.max(0, i - 20), i + 40));

function firstIndex(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

function assertSameBytes(actual, expected, label) {
  assert.ok(Buffer.isBuffer(actual) && Buffer.isBuffer(expected), label + ': assertSameBytes takes two Buffers');
  if (actual.equals(expected)) return;
  const i = firstIndex(actual, expected);
  let line = 1;
  for (let j = 0; j < i; j++) if (actual[j] === 10) line++;
  const a = actual.toString('latin1'), e = expected.toString('latin1');
  assert.fail(`${label}: bytes differ at offset ${i} (line ${line}); ${actual.length} vs ${expected.length} bytes; ` +
    `sha256 ${digest(actual)} vs ${digest(expected)}; near ${around(a, i)} vs ${around(e, i)}`);
}

// The first path at which two parsed-JSON values differ, or null when they are equal. The rules
// match assert.deepStrictEqual for JSON data: Object.is on primitives, arrays by index then
// length, objects by own keys in any order.
function firstDifference(a, b, at = '$') {
  if (Object.is(a, b)) return null;
  if (typeof a === 'string' && typeof b === 'string') {
    const i = firstIndex(a, b);
    return `${at} (strings differ at char ${i}; ${a.length} vs ${b.length} chars; near ${around(a, i)} vs ${around(b, i)})`;
  }
  const kind = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  if (kind(a) !== 'object' && kind(a) !== 'array' || kind(a) !== kind(b)) {
    const show = v => typeof v === 'object' && v !== null ? kind(v)
      : typeof v === 'string' ? JSON.stringify(v.slice(0, 60)) : Object.is(v, -0) ? '-0' : String(v);
    return `${at} (${show(a)} vs ${show(b)})`;
  }
  if (Array.isArray(a)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = firstDifference(a[i], b[i], `${at}[${i}]`);
      if (d) return d;
    }
    return a.length === b.length ? null : `${at}.length (${a.length} vs ${b.length})`;
  }
  for (const k of Object.keys(a)) if (!Object.hasOwn(b, k)) return `${at}.${k} (missing on the expected side)`;
  for (const k of Object.keys(b)) if (!Object.hasOwn(a, k)) return `${at}.${k} (missing on the actual side)`;
  for (const k of Object.keys(a)) {
    const d = firstDifference(a[k], b[k], `${at}.${k}`);
    if (d) return d;
  }
  return null;
}

function assertSameData(actual, expected, label) {
  const at = firstDifference(actual, expected);
  if (at !== null) assert.fail(`${label}: data differ at ${at}`);
}

// Buffers by bytes, anything else as parsed JSON data.
function assertSameOutput(actual, expected, label) {
  if (Buffer.isBuffer(actual) || Buffer.isBuffer(expected)) assertSameBytes(actual, expected, label);
  else assertSameData(actual, expected, label);
}

module.exports = { assertSameBytes, assertSameData, assertSameOutput, firstDifference };
