// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
const assert = require('node:assert/strict');
const { firstDifference } = require('./support/same-output');
const record = require('./golden/holding-programs.json');
const { holdingDesign, holdingTools, holdingProfile, runHolding } = require('./support/holding-data');
const { rounded } = require('./support/bowl-data');
const { resultPins } = require('./support/channel-result-pins');
for (const variant of ['standard', 'small', 'precision']) {
  test(`channel-skin result changes only digests, estimate rounding and reversed points: ${variant}`, async t => {
    const doc = holdingDesign(), profile = holdingProfile();
    if (variant === 'precision') profile.clearanceMm = { aboveStockMm: 12.70000004, ceilingAboveSpoilboardMm: 63.5 };
    if (variant === 'small') {
      doc.holding.skinMm = 3;
      doc.layers = doc.layers.filter(l => l.id !== 'label');
      for (const l of doc.layers) if (l.id !== 'bowl') l.geometry = [rounded(66,60,10)];
    }
    const out = await runHolding(t, doc, holdingTools(), profile);
    resultPins(out.result, variant);
    const rows = record.variants[variant];
    await t.test('rejects a stale reversed program digest', () => {
      const mutant = structuredClone(out.result);
      const i = rows.findIndex(row => row.base.reversed);
      mutant.files[i].sha256 = require('./fixtures/channel-result-base-'+variant+'.json').files[i].sha256;
      assert.throws(() => resultPins(mutant, variant), /program digest/);
    });
    await t.test('rejects a bowl reversal compensated by an unreversed wall move', () => {
      const mutant = structuredClone(out.result);
      const base = require('./fixtures/channel-result-base-'+variant+'.json');
      const bowl = mutant.toolpaths.find(p => !rows[p.file-1].base.reversed);
      const bowlMove = bowl.moves.find(m => m.points.length > 1 &&
        firstDifference(m.points, m.points.toReversed()) !== null);
      assert.ok(bowlMove, 'non-palindromic bowl move');
      bowlMove.points.reverse();
      const wallIndex = mutant.toolpaths.findIndex(p => rows[p.file-1].base.reversed);
      const wall = mutant.toolpaths[wallIndex];
      const moveIndex = wall.moves.findIndex((m,j) =>
        firstDifference(m.points, base.toolpaths[wallIndex].moves[j].points) !== null);
      assert.ok(moveIndex >= 0, 'reversed wall move');
      wall.moves[moveIndex].points.reverse();
      assert.throws(() => resultPins(mutant, variant), /reversal allowed only for recorded reversed file/);
    });
  });
}
