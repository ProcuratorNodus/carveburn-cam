# cb-engine

The headless engine, including its JSON and other data files, is based on
OpenBuilds CAM and licensed under AGPL-3.0. See the fork's [LICENSE](../LICENSE).

In design 0.2, `pocket` and `engrave` layers can use `floorLayerId` and
`startDepthMm`, as V-carves do, to start on a pocket's cleared floor. The
reference must name a `pocket` or a `bowl-pocket` with a flat floor under the
child's entire cutter sweep, and `startDepthMm` must equal that parent's
`depthMm` exactly. The child's `depthMm` is its final depth from stock top and
must be greater than its start while preserving the minimum stock floor.
The parent runs first; the child uses its own tool and depth steps measured
from the floor, feeding through cleared air to that floor before plunging.
The result layer reports the emitted `startDepthMm`. Invalid references refuse
`floor-reference-invalid`; leaving the actual cleared floor (including an
island, rounded corner or bowl fillet) refuses `floor-carve-outside-flat`.
A parent may itself be a child, so floors stack to any depth. Every conflict
and tool-envelope check walks the whole floor chain: a layer's own chain
(its floors and the layers stacked on it) is never a conflict against it, while
any other layer that removes material below a chain floor still refuses
`layer-conflict`.
Omitting both fields retains surface cutting; design 0.1 is unchanged.

Design 0.2 allows multiple flat, closed `profile` layers with `through: true`
and `side: "outside"` or `"inside"`. Each can supply `tabs: { spacingMm,
widthMm, heightMm }` using the existing stock-height and surviving-width
checks; curved profiles may need longer raised travel to prove the requested
bridge width. Alternatively, declare `holding: { mode: "fixture", fixtureId }`:
`fixtureId` selects one machine-profile `fixtures` record whose `verified`
and `retainsAfterRelease` must both be `true`. This explicit id distinguishes
the selected make-time fixture from the requirements used by the existing
`precut-jig` and `channel-skin` modes, which keep their rules. Omitting holding
is allowed for tabbed profiles; an available but undeclared fixture does not
count. Fixture retention is the maker's declaration covering every freed
region. Every enclosed part and inside slug must retain a tab connection to
remaining stock within the blank, including after the other cuts, or have
the declared retaining fixture; otherwise the job refuses `part-unretained`
with `layer` and an interior `at` point. `result.json.freedRegions` lists
each region's diagnostic `layer`, `boundaryLayerIds`, interior `at`,
`areaMm2` (stock-bottom area after compensated kerfs, with tab gaps closed
for this measurement), and `heldBy` (`{ mode: "tabs", layerIds }`,
`{ mode: "fixture", fixtureRecordId }`, or `null` on refusal). Through cuts
run after operations inside their contours, including nested through cuts;
conflicting prerequisites refuse `sequence-invalid`. Design 0.1 is unchanged.
Bare through-work refusals also retain the legacy `holding-required` diagnostic.
