# Design document 0.1 schema

`design.schema.json` and the four fixtures in `../test/fixtures/` are byte-for-byte copies of carveburn-shop commit `7f00ec7`, from `src/lib/design/design.schema.json` and `src/lib/design/fixtures/{accept-0.1,accept-curved-0.1,refuse-0.2,refuse-long-point-0.1}.json`.

The canonical schema is maintained on the layout side. Both copies must change together whenever the design document format changes, with a version bump and shared fixture updates. The hashes in `../test/design.test.js` pin the copied bytes to the frozen source commit. The JSON Schema is reference data for the contract. The engine reader implements the checks directly in JavaScript.

The copy at `33af6ca` corrects the exported schema to require exactly two coordinates per point and adds `refuse-long-point-0.1.json`, which gives one accepted-fixture point a third coordinate. This correction keeps format 0.1; the engine reader already refuses such points.

The copy at `7f00ec7` adds `accept-curved-0.1.json`: synthetic "Ava" at 16 mm in Lato Bold on the top arc, with the cut-out. The schema and the other three fixtures are unchanged from `33af6ca`. Curved text remains ordinary closed outlines in format 0.1; no engine change is needed. CLI tests use `tools-curved-test.json` (a synthetic 1.5 mm flat bit) to publish it and retain refusal coverage for the 2 mm and 3.175 mm bits.
