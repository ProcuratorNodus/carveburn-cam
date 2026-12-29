# Channel result baseline

The three `channel-result-base-*.json` files are unmodified complete results
captured from engine source at `5597e77a664d51a8ad3e4996d06042b73af5091d`.
They use the synthetic Ava inputs in `test/support/holding-data.js`.

- `standard`: `holdingDesign()`, `holdingTools()`, `holdingProfile()`.
- `small`: skin 3 mm, omit label, replace non-bowl geometry with `rounded(66,60,10)`.
- `precision`: standard with clearance `{aboveStockMm:12.70000004,ceilingAboveSpoilboardMm:63.5}`.

A fresh base-source capture matched all three fixtures byte for byte in run 2.
`channel-result-pins.test.js` exercises each variant. The helper permits only
reversed wall program digests, estimate changes within 1e-12 relative, and
exact reversal of 23 moves' point arrays. It compares every remaining key.
The result byte hashes in `test/golden/channel-skin-results.json` record the
reversed passes; these fixtures preserve the earlier results as evidence.
