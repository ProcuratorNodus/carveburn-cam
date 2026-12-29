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

SHA-256 of the recorded fixture bytes:

- `standard`: `7c644d0ca49e1a8efa72261fde15f86d8eb4172f3b67554153ae62cd63c04b03`
- `small`: `bab1ede1e93d3c95577b95ff5ad86bd0cd7ae456d47358cab0259168f60efd74`
- `precision`: `7158f8027e9f677c606cbdbd7a666bca3ec9028943a4dcfbb6e7c623b5d87f11`
