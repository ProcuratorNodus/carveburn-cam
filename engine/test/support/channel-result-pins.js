// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const assert = require('node:assert/strict');
const { assertSameData, firstDifference } = require('./same-output');
// Unmodified complete results captured from 5597e77, before the wall reversal.
// Keep every key: normalize only the three differences authorized for this unit.
function resultPins(result, variant) {
  const base = require('../fixtures/channel-result-base-'+variant+'.json');
  const actual = structuredClone(result);
  const label = variant+' base result';
  function estimate(a, b, at) {
    assert.ok(Number.isFinite(a.estimateMin) &&
      Math.abs(a.estimateMin-b.estimateMin) <= Math.abs(b.estimateMin)*1e-12,
      label+at+' estimate within 1e-12 relative');
    a.estimateMin = b.estimateMin;
  }
  estimate(actual, base, '');
  assert.equal(actual.files.length, base.files.length, label+' file count');
  const rows = require('../golden/holding-programs.json').variants[variant];
  for (const [i, file] of actual.files.entries()) {
    estimate(file, base.files[i], '.files['+i+']');
    // Bowl and V-carve digests remain exact; only the three reversed passes move.
    if (rows[i].base.reversed) {
      assert.match(file.sha256, /^[a-f0-9]{64}$/, label+' program digest');
      file.sha256 = base.files[i].sha256;
    }
  }
  assert.equal(actual.toolpaths.length, base.toolpaths.length, label+' toolpath count');
  let reversed = 0;
  for (const [i, toolpath] of actual.toolpaths.entries()) {
    const moves = base.toolpaths[i].moves;
    assert.equal(toolpath.moves.length, moves.length, label+' move count');
    for (const [j, move] of toolpath.moves.entries()) {
      const points = moves[j].points;
      if (firstDifference(move.points, points) === null) continue;
      assert.ok(Array.isArray(points), label+' base points exist');
      assertSameData(move.points, points.toReversed(), label+`.toolpaths[${i}].moves[${j}].points reversed`);
      move.points = points;
      reversed++;
    }
  }
  assert.equal(reversed, 23, label+' exactly 23 reversed moves');
  assertSameData(actual, base, label+' all other keys unchanged');
}
module.exports = { resultPins };
