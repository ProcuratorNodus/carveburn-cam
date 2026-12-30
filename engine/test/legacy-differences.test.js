// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const { expectedDifferences, assertExpectedDifferences } = require('./support/legacy-differences');
const files = expectedDifferences.map(row => row.file);
test('legacy differences match the shared list exactly', () => {
  assertExpectedDifferences(files);
});
test('legacy differences reject an unlisted file', () => {
  assert.throws(() => assertExpectedDifferences([...files, 'unexpected/result.json']), /unlisted difference/);
});
test('legacy differences reject a stale entry', () => {
  for (const file of files) {
    assert.throws(() => assertExpectedDifferences(files.filter(f => f !== file)), /listed file no longer differs/);
  }
});
test('legacy difference entries name the causing unit and distinct files', () => {
  assert.equal(new Set(files).size, files.length);
  assert.ok(expectedDifferences.every(row => row.unit === 'CB-ENGINE-CUT-DIRECTION'));
});
