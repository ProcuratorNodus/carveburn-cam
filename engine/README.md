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

In design 0.2, a flat `pocket` may set `restOf: "earlier-pocket-id"`.
The reference must name an earlier pocket with identical geometry, depth and
starting floor in the same stage, using a strictly larger installed flat.
Chains such as 1/4, 1/8, 1/16 inch name the immediately preceding tier;
branching references refuse. The rest region uses the earlier chain's emitted
floor sweeps: subtract them from the pocket opened by the new tool, grow the
remainder by the new diameter, and clip back to that opened pocket.
An already covered floor within the existing 0.01 mm sweep tolerance emits
no moves. Each rest result layer reports `toolId` and `restAreaMm2` (zero for
an empty rest). Final coverage is checked against the smallest tool's opened
pocket; missing reachable material refuses `floor-not-cleared` on the root.
Floor-support checks for a `floorLayerId` naming any member use the chain's
already emitted floor cuts; future tiers never cache an empty sweep.
A contour may be entered by any chain member; a contour no member enters
refuses on the root. Members of one rest chain are excluded from neighbour
web comparisons. The clearance-policy requirement counts chain roots, so one
pocket with rest tiers needs no `minWebMm` policy by itself. A fill bound to
any member measures depth using emitted cuts from the whole chain, including
contours entered only by a rest tool; unrelated layers cannot supply depth.
Empty rest layers publish no program on either assembly path.
Programs retain consecutive tool use within each stage, without regrouping.
Design 0.1 refuses `restOf`; documents without it retain their existing output.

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
needs two sound tabs per freed contour unless a verified fixture retains it.
When auto places fewer than its requested count, it warns `tab-place-unsound`
with the layer, point, placed/asked counts and main reason. Fixed points snap within 1 mm; overlapping
tabs or gaps below one bit diameter refuse `field-invalid`. Fixed contours
without a retaining fixture need at least two surviving tabs: a point crossed
by other work does not count. Unsound fixed positions warn `tab-place-unsound`;
auto with fewer than two sound tabs and no retaining fixture refuses that code.
The physical holding proofs still gate publication; a verified fixture can
retain auto contours left without tabs. The worker's tabs are off in these modes:
the engine raises every pass touching the bridge footprint grown by the bit
radius, starts loops outside it, and performs no widening retry.
`result.tabs` records `{ layer, at, source: "auto"|"fixed", sound, why? }`, with
`why` one of `corner`, `thin`, `crossed`, `short`. It is present only for designs
using `placement`. Auto also lists each empty share's best candidate with
`sound: false`, even in successful results; those suggestions are never cut.
On refusal no offered position has been cut. Legacy
spacing tabs, design 0.1, and their result/G-code bytes keep their existing rule.
Alternatively, declare `holding: { mode: "fixture", fixtureId }`:
`fixtureId` selects one machine-profile `fixtures` record whose `verified`
and `retainsAfterRelease` must both be `true`. This explicit id distinguishes
the selected make-time fixture from the requirements used by the existing
`precut-jig` and `channel-skin` modes, which keep their rules. Omitting holding
is allowed for tabbed profiles; an available but undeclared fixture does not
count. Fixture retention is the maker's declaration covering every freed
region. Stock is the piece whose contact with the original blank's outer edge is
more than half that edge's length after compensated through kerfs (with tab
gaps closed), and which meets the unbounded exterior. At most one piece can
meet this rule. A smaller frame can therefore anchor a larger product, while
severed corner scraps cannot become anchors. If no piece meets this rule,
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

From the repository root, rerun the legacy byte comparison against `a6095fb`:

```sh
node engine/test/tabs-legacy-parity.cjs --verify /absolute/path/to/captures
```

The committed generator under `engine/test/support/tabs-legacy-inputs.js` supplies
31 synthetic designs, including compiled sign templates, legacy spacing tabs and both
channel-skin cases. The command checks the loaded base sources, then compares
every published file byte for byte and confirms that legacy results have no
`tabs` key. The base run gets the `jig` its loader requires, so `result.json` is
compared without `placement` and `inputs.profileSha256`. Captures go into a fresh
directory on each invocation.

Both `tabs-legacy-parity.cjs` and `stock-edge-parity.cjs` use
`test/golden/legacy-expected-differences.json`: each entry names a corpus file
and the unit that intentionally changed it. The ten channel-skin differences
(three wall programs, preview and result for each size) belong to
`CB-ENGINE-CUT-DIRECTION`. A comparison succeeds only when its differing files
match this list exactly: an unlisted difference or a listed file that now
matches fails. Add an entry only for an intentional, reviewed output change
with evidence identifying that file and the responsible unit; never add one
merely to make a failing comparison pass. Remove an entry when its intentional
difference is removed, with corresponding evidence.

The stock-edge comparator compares complete bytes with no result normalization;
use `5597e77` (the pre-reversal source with the current profile format) as its
baseline, capture it first, then run `tip` with that capture as the third argument.
The tabs comparator retains its `a6095fb` baseline and normalization above.

## Where a job goes on the bed

Program zero is the part's front-left, and the maker sets it wherever the part
sits. A job fits when its footprint (every move's ends, rapids included, with
cuts widened by the cutter radius, over all files) is no wider than the travel
`workMm` in X and in Y; otherwise it refuses `outside-work-area`. A published
result has `placement.footprintMm` and `placement.startRangeMm`, the places
zero may go, measured from the front-left end of travel. A profile with
`startSpotMm` also gets `placement.startSpotFits`. See
[NOTES-profile.md](NOTES-profile.md).

## Safe Z

The profile's `clearanceMm` is `{aboveStockMm, ceilingAboveSpoilboardMm}`.
Rapids clear the stock top (Z0) by `aboveStockMm`, and nothing goes higher than
the ceiling over the spoilboard, so a job's ceiling over the stock top is
`ceilingAboveSpoilboardMm` minus `blank.thicknessMm`. A board that leaves less
than `aboveStockMm` refuses `stock-over-safe-z`.

Closed wall passes cut **climb on the wall the part keeps**: clockwise outside
the part, counter-clockwise inside a hole or pocket (clockwise around islands).
Perimeter channel tracks all follow the kept part wall. This assumes a clockwise
(M3) spindle; sender-mode programs carry no spindle word.

Design document 0.2 adds optional `direction: "climb" | "conventional"` to
pockets (including rest tiers), inside/outside profiles (including holding
releases), bowl pockets, perimeter channels and edge roundovers. It defaults
to `climb`; `conventional` reverses the walk on the same compensated kept
wall. Each layer controls its own passes, including a pocket starting on
another layer's floor; rest tiers and release profiles use their own field.
Profiles with `side: "on"`, V-carve, drill, engrave and all 0.1 layers refuse
this field. Internal V-carve floor pockets remain climb. This is additive in
0.2; the shop schema will adopt the engine field in its own unit.
