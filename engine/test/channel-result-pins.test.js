// SPDX-License-Identifier: AGPL-3.0-only
// based on OpenBuilds CAM
const test = require('node:test');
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
  });
}
