// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const assert = require('node:assert/strict');
const expectedDifferences = require('../golden/legacy-expected-differences.json');
// Check both directions: neither a new regression nor a stale exception is green.
function assertExpectedDifferences(differences) {
  const expected = new Set(expectedDifferences.map(row => row.file));
  const actual = new Set(differences);
  assert.equal(actual.size, differences.length, 'duplicate legacy difference');
  const unlisted = differences.filter(file => !expected.has(file));
  const stale = expectedDifferences.filter(row => !actual.has(row.file));
  assert.ok(!unlisted.length && !stale.length,
    'unlisted difference: '+unlisted.join(', ')+'; listed file no longer differs: '+
    stale.map(row => row.file+' ('+row.unit+')').join(', '));
}
module.exports = { expectedDifferences, assertExpectedDifferences };
