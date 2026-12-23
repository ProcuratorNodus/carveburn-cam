# cb-engine

The headless engine, including its JSON and other data files, is based on
OpenBuilds CAM and licensed under AGPL-3.0. See the fork's [LICENSE](../LICENSE).

An installed envelope may have no exposed shank:
`shank.topMm === shank.bottomMm === cutLengthMm`, with `holder.bottomMm`
at that same height. The holder must still have positive length; negative
shank lengths are invalid. For form cutters, `usableReachMm` is then exactly
`cutLengthMm`. Accepting this geometry does not grant clearance from nearby
walls. In design 0.2, every cut of a tool with an installed envelope,
`bowl-pocket` included, is checked for shank and holder contact with
surviving stock; a holder resting exactly on the stock top counts as contact
and refuses `tool-envelope-collision`. Design 0.1 does not run this check:
there the maker must confirm that the holder clears the stock.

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
bridge width. Design 0.2 also accepts `tabs: { placement: "auto", widthMm,
heightMm, minPartWidthMm }`, or `placement: "fixed"` with `at: [[x,y], ...]`
in blank millimetres. `spacingMm` cannot accompany `placement`; the engine
does not default `minPartWidthMm`. Auto places on the document outline, away
from corners, narrow parts on either side and cuts below the tab top. Auto
needs two sound tabs per freed contour. Fixed points snap within 1 mm; overlapping
tabs or gaps below one bit diameter refuse `field-invalid`. Fixed contours
need at least two points; unsound positions warn `tab-place-unsound`, while
auto refuses that code and offers its best candidates. Both modes still have
to pass the physical holding proofs. The worker's tabs are off in these modes:
the engine raises every pass touching the bridge footprint grown by the bit
radius, starts loops outside it, and performs no widening retry.
`result.tabs` records `{ layer, at, source: "auto"|"fixed", sound, why? }`, with
`why` one of `corner`, `thin`, `crossed`, `short`. It is present only for designs
using `placement`; on refusal the offered positions have not been cut. Legacy
spacing tabs, design 0.1, and their result/G-code bytes keep their existing rule.
Alternatively, declare `holding: { mode: "fixture", fixtureId }`:
`fixtureId` selects one machine-profile `fixtures` record whose `verified`
and `retainsAfterRelease` must both be `true`. This explicit id distinguishes
the selected make-time fixture from the requirements used by the existing
`precut-jig` and `channel-skin` modes, which keep their rules. Omitting holding
is allowed for tabbed profiles; an available but undeclared fixture does not
count. Fixture retention is the maker's declaration covering every freed
region. Stock is the unique largest material component after the compensated
through kerfs (with tab gaps closed); it must meet the original blank edge
and the unbounded exterior. This bulk-stock rule prevents smaller severed
scraps from becoming anchors. If the largest component is enclosed, or tied,
a retaining fixture is needed. Every other component, including offcuts,
must retain a tab connection to that stock. Each profile proves its own tab
width and height against every emitted cut, then held-by-held connections
are followed to stock. Without a tab path or the declared retaining fixture,
the job refuses `part-unretained`
with `layer` and an interior `at` point. A cut that frees a cell runs after
all work inside its outer boundary, including cells framed by several cuts;
cyclic prerequisites refuse `sequence-invalid`. Neighbouring outside products
must survive each other's emitted sweeps and the maker's minimum web.
`result.json.freedRegions` is present only for the new through-cut admission
(multiple through profiles/contours, inside through cuts, tabs on a 0.2 through
profile, or fixture holding with through work). Legacy `channel-skin` and
`precut-jig` results, and designs without through cuts, omit it. The list records
each region's diagnostic `layer`, `boundaryLayerIds`, interior `at`,
`areaMm2` (stock-bottom area after compensated kerfs, with tab gaps closed
for this measurement), and `heldBy` (`{ mode: "tabs", layerIds }`,
`{ mode: "fixture", fixtureRecordId }`, or `null` on refusal). Design 0.1 is unchanged.
Bare through-work refusals also retain the legacy `holding-required` diagnostic.
