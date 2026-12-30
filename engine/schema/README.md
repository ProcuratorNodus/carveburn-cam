# Design document 0.1 schema

The four fixtures in `../test/fixtures/` are byte-for-byte copies of carveburn-shop commit `7f00ec7`, from `src/lib/design/fixtures/{accept-0.1,accept-curved-0.1,refuse-0.2,refuse-long-point-0.1}.json`. The schema copy now follows shop `fbf35ec` as recorded below.

The canonical schema is maintained on the layout side. Both copies must change together whenever the design document format changes, with a version bump and shared fixture updates. The hashes in `../test/design.test.js` pin the copied bytes to the frozen source commit. The JSON Schema is reference data for the contract. The engine reader implements the checks directly in JavaScript.

The copy at `33af6ca` corrects the exported schema to require exactly two coordinates per point and adds `refuse-long-point-0.1.json`, which gives one accepted-fixture point a third coordinate. This correction keeps format 0.1; the engine reader already refuses such points.

The copy at `7f00ec7` adds `accept-curved-0.1.json`: synthetic "Ava" at 16 mm in Lato Bold on the top arc, with the cut-out. The schema and the other three fixtures are unchanged from `33af6ca`. Curved text remains ordinary closed outlines in format 0.1; no engine change is needed. CLI tests use `tools-curved-test.json` (a synthetic 1.5 mm flat bit) to publish it and retain refusal coverage for the 2 mm and 3.175 mm bits.

The four `accept-{ring,side,monogram,arched}-0.1.json` fixtures are byte copies generated at shop commit `d3efe9e` (Lato Bold, with cut-out); CLI tests pin their SHA-256. Bit outcomes below are ordered 3.175 mm / 2 mm / 1/16 in (1.5875 mm) / 1.5 mm / 1.2 mm; “narrow” = `feature-narrower-than-tool`, “unsafe” = `program-unsafe`, both on `name`. Every publish has one `inside-corner-tighter-than-tool` warning; the new libraries are `tools-1-16in-test.json` and `tools-fine-test.json` (1.2 mm, stepdown 0.5 mm).
- Monogram JMS: publishes / publishes / publishes / publishes / unmeasured.
- Arched Elizabeth (arch, bend 0.25): narrow / unsafe / publishes / publishes / unmeasured.
- Ring The Hendersons (12 mm): narrow / narrow / narrow / unsafe / publishes.
- Side Ava (14 mm, stacked west): narrow / narrow / unsafe / unsafe / publishes.

CB-ENGINE-REST-POCKET adds optional nonempty `restOf` to 0.2 pockets only.
The engine schema hash pin records this additive change; all frozen shop
fixtures retain their hashes. The shop phase must synchronize this field.
Order, identical geometry/depth/stage, chain shape and resolved cutter sizes
are checked by the reader/job runner beyond JSON Schema's structural checks.

The schema copy at shop `7a8d04a` adds spacing-or-placement tabs on five
profile shapes, fixture holding, and `floorLayerId` / `startDepthMm` on
pocket and engrave layers. `restOf` already matches. The frozen fixtures
retain their existing bytes and hashes; the schema pin records this copy.

Design document 0.2 adds optional `direction: "climb" | "conventional"` to
pockets (including rest tiers), inside/outside profiles (including holding
releases), bowl pockets, perimeter channels and edge roundovers. It defaults
to `climb`; `conventional` reverses the walk on the same compensated kept
wall. Each layer controls its own passes, including a pocket starting on
another layer's floor; rest tiers and release profiles use their own field.
Profiles with `side: "on"`, V-carve, drill, engrave and all 0.1 layers refuse
this field. Internal V-carve floor pockets remain climb. This is additive in
0.2; the shop schema adopts it at `fbf35ec` (below).

The schema copy at shop `fbf35ec` adds the optional `direction` on the six
0.2 kept-wall layer shapes, as the engine reader already accepts, and narrows
blind (depth) profile tabs to the legacy spacing form: the reader admits
`placement` tabs only on a through profile.
