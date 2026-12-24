# Engine notes

The engine is based on OpenBuilds CAM and licensed under AGPL-3.0.

## CB-EXECSHA-E — stored execution record

Pending the driver's verification.

TRACED `engine/src/job.js`, `runDesign` and `publish`: successful 0.2 jobs
publish `execution.json` beside their programs when holding, a non-`none`
fill, or multiple removal layers require execution data. The record contains
only the resolved `fixture` record, the complete `fillPolicy` when a fill
uses it, and `minWebMm` for multiple layers. The latter is the effective
maximum of the document minimum (default 3 mm) and the maker minimum.
Unused fixture records and unrelated profile fields are excluded. A single
layer without holding or actual fills, and legacy 0.1 jobs, retain no
execution file or digest. Explicit `none` and finish metadata do not add one.

TRACED `engine/src/job.js`, `executionJson`: the file is compact UTF-8 JSON
with recursively sorted object keys and no trailing newline. Numbers use
JSON numeric serialization without toolpath/writer rounding. The lowercase
`inputs.executionSha256` hashes these exact file bytes. The original three
input hashes still cover the exact input bytes. Publication remains atomic;
refused jobs retain only `result.json`, without an execution digest.

TRACED `engine/test/execution.test.js`: channel, fill, multi-layer and
single-layer controls cover presence and absence; written-file rehashing,
literal canonical bytes, reordered profile keys, changed execution values,
unused profile data, default/document/maker web minima and diagnostics-only
refusals cover the record. Frozen base program digests cover all five
channel-skin stages; existing CLI goldens continue to cover 0.1 programs.
Program generation is unchanged by this addition.

## CB-ENG07-FF — swept webs and writer grid

TRACED `engine/src/job.js:451`: web admission uses emitted cutting sweeps for
pockets and bowls as well as other removals. Deeper inner sweeps certify
overlap throughout common depth bands; shallower outer sweeps bound
separation. Containment uses opposite bounds. Unresolved bands are bisected
to 0.0001 mm and refused conservatively with both layer IDs and the depth.
The outline-only preflight no longer makes web decisions.

TRACED `engine/test/clearance.test.js:130`: the existing V-carve/pocket overlap
of 0.5 mm now refuses because it separates below the surface. Other existing
overlap expectations retain the tolerance erosion rule.
The B5 fractional stock-budget control now refuses `depth-beyond-stock`:
rounding 12.70006 to 12.7001 cannot leave a 3 mm floor in 15.70006 mm stock.

TRACED `engine/src/job.js:522`: bowl floors and roundover program-depth bounds
use the nearest 0.0001 mm writer grid. Bowl children share the emitted floor.
Installed envelope checks first prove whether a level pass or stationary
plunge already clears that section analytically, avoiding reserve-ring stock
on an equal-diameter shank. Wider envelopes retain conservative checks.
Roundover file tool summaries add `zFrame: "tip"`; `datum` describes the
installed cutter and must not be added to program Z a second time.

TRACED `engine/test/support/emitted-bowl-oracle.js:19` and test runners: the independent emitted-bowl oracle also covers holding
(including the complete key-tray journey), fills, general clearance, floor
sweeps and the review runner. REVIEW-07 regressions cover the corner strip,
subsurface V fin, equal shanks, off-grid datum in both holding modes, exact
bowl fill minimum and the adjacent insufficient depth.
The oracle attributes shared-file bowl tracks and label samples to their
declared regions, so every label is checked against its own bowl cavity.

INFERRED: geometric admission is pending the driver's verification; this
does not establish physical cutting or fixture validation.

## Upstream Google Fonts key

OpenBuilds' own Google Fonts API key is in `js/basic-cad-text.js` at
upstream commit `7369478`. Count-only evidence from
`git grep -c AIza -- js`:

```text
js/basic-cad-text.js:2
```

The engine never loads that file or uses the key. The key was removed
from this fork on 2026-12-19 (see `MODIFICATIONS.md`).

## Task 2 worker findings at e0f6481 (historical baseline)

The original worker failed both acceptance tests. CB-E2b fixes these
findings as recorded under Changes to OpenBuilds code below.

### Pocket with an island (`CNC: Pocket`)

- TRACED `e0f6481:engine/test/operations.test.js:26-32`: closed 30 mm square from (0, 0) to (30, 30), clockwise
  10 mm square hole from (10, 10) to (20, 20), 3.175 mm tool, 40 percent
  stepover, `camUnion: "Yes"`, depth 2 mm and stepdown 1 mm from Z 0.
- MEASURED output: 272 cutting segments. Minimum XY distance to the filled
  island was 1.5674730026960615 mm (required at least 1.5775 mm). Minimum XY
  distance to the outer edges was 1.5874999999999986 mm. There were 28
  uncovered 0.5 mm grid points at a tool radius of 1.5875 mm. The island clearance assertion
  fails even with the plan's 0.01 mm tolerance.
- TRACED `e0f6481:workers/toolpath/worker/toolpathworker.js:343-354`: offsetting
  uses round joins with an arc tolerance of 200 at a scale of 10000.
  INFERRED: the chords around the island corners account for the clearance
  shortfall, consistent with that approximately 0.02 mm arc tolerance.
- INFERRED: the literal whole-region grid requirement includes sharp inside
  corners of the outer square, which a round cutter cannot sweep while
  maintaining the required clearance from both adjacent edges. A revised
  coverage specification would need to account for unreachable corners
  (the design document already defines `inside-corner-tighter-than-tool`).
- The original Task 9 pocket blocker is addressed by CB-E2b, pending the
  driver's verification.

### Outside profile with tabs (`CNC: Vector (path outside)`)

- TRACED `e0f6481:engine/test/operations.test.js:12-23,44-47`: closed circle of radius 50 mm centered at (0, 0), 180
  segments, 3.175 mm tool, 40 percent stepover, `camUnion: "Yes"`, depth
  6 mm and stepdown 2 mm from Z 0. Disabled tabs use depth, width and space
  all 0. Enabled tabs use height (`camTabDepth`) 2 mm, width 6 mm and
  spacing 40 mm.
- MEASURED output: the nonempty final pass with tabs disabled is entirely
  Z -6 mm. With tabs enabled, its final pass is also entirely Z -6 mm.
  No Z -4 mm tab top appears. The tab assertion fails.
- TRACED `e0f6481:workers/toolpath/worker/toolpathworker.js:596-607,702-707`:
  the worker attempts tabs only when a single contour edge is at least
  the tool diameter plus tab width (9.175 mm here). INFERRED: the circle's
  short edges prevent tab insertion.
- The original Task 9 tab blocker is addressed by CB-E2b, pending the
  driver's verification.

## Changes to OpenBuilds code

CB-E2b, 2026-12-18 (pending the driver's verification). The worker's
output continues to use the same groups and cutting-line vertices.

- TRACED `workers/toolpath/worker/toolpathworker.js:343-354,1217-1222,1260,1344`:
  `workerGetInflatePath` accepts an optional arc tolerance. Both pocket
  branches request 20 at scale 10000 (0.002 mm). Smaller inscribed chords
  preserve the nominal tool-radius offset so the bit can still reach the
  boundary, with margin for chord and integer rounding error within the
  0.01 mm clearance tolerance. The default remains 200 for other offsets.
  MEASURED `engine/test/operations.test.js`: 704 cutting segments, minimum
  distance 1.5854604267320633 mm to the island and 1.5874999999999986 mm to
  the outer edge. Both meet the unchanged 1.5775 mm minimum.
- TRACED `workers/toolpath/worker/toolpathworker.js:533-634,665-705`:
  tab intervals are calculated along the contour, including the closing
  edge, with a full-depth gap between consecutive tabs. Existing centred
  straight-edge tabs are retained when they distribute across the contour
  within 1.5 times the legacy pitch (spacing plus tab width). Otherwise
  distribute evenly by length at the requested spacing. Insert vertical
  Z changes at interval endpoints and preserve each intervening contour
  vertex at its proper depth, including vertices on tabs spanning edges.
  MEASURED `engine/test/operations.test.js`: the circle has eight tabs at
  Z -4 mm, each 9.175 mm long at pitch 40.51448696823904 mm, with Z -6 mm
  between them. The 50 mm square retains all four measured legacy tab
  endpoints to the worker's 0.0001 mm offset resolution.
- TRACED `workers/toolpath/worker/toolpathworker.js:833-861`: preview tab
  strokes follow the open raised subpaths, join their internal segments,
  and subtract the cutter discs at their two endpoints. This keeps a
  multi-edge tab's preview from closing across the curve or subtracting
  discs at each internal vertex. MEASURED the circle has eight tab mesh
  groups in `engine/test/operations.test.js`.

The corrected coverage oracle in `engine/test/helpers.js:125-161`
erodes the pocket region with the bundled Clipper library at 0.0001 mm
arc tolerance and tests distance to the feasible centre area to dilate it
by the tool radius. MEASURED the square-corner test excludes all four
unreachable corners while counting the reachable middle point. The
30 mm pocket has zero uncovered reachable 0.5 mm grid points.

## Task 3 writer parity findings (pending the driver's verification)

- MEASURED `engine/test/gcode.test.js` at e0f6481: both worker-produced fixtures match
  the original writer byte for byte with all four combinations of
  `hasSpindle` and `sNewline`. The tab fixture had Task 2's known geometry
  defect at that baseline. CB-E2b verifies the same parity on the corrected
  worker output.
- TRACED `js/advanced-cam-gcode.js:430-448`: the separate-line branch writes
  the scaled laser power regardless of spindle mode, and with `hasSpindle`
  false the inline branch writes it too. With `sCommand: "S"`, sender-mode
  CNC therefore still has S words. An empty command string leaves the
  numeric value in the output. TRACED `:193-198,465-477`: spindle mode adds
  `M3 S<rpm>` and a fixed `G4 P8` on each toolpath; the CNC body does not
  emit `M5` (the end snippet can supply it). These behaviors are retained
  for Task 3's requested exact parity. The phase 1 spindle-mode policy
  needs a separate deliberate adaptation before the Task 7 program check.
- TRACED `js/advanced-cam-gcode.js:223-240`: closure uses uppercase X/Y on
  the vertices, and the calculated longest-segment index is overwritten
  with a vertex array. The lift preserves that calculation and its output,
  using a local closure flag to keep the writer free of input mutations.

## Task 9 job assembly (pending the driver's verification)

- TRACED `engine/src/job.js:238-261,395-407` adapts the parity writer's body for both
  spindle modes. Remove the writer's S words, M3/M5 and fixed G4 P8.
  Sender mode leaves the spindle to the sender. Program mode adds a
  single M3 S<rpm>, then G4 P<spinUpSec> if specified, before the first
  cut, and M5 before the profile's end snippet. The start and end
  snippets are copied from the profile, and checkProgram checks the
  complete assembled program. The parity writer and checker stay intact.
- TRACED `engine/src/gcode.js:417-448` retains the XY cut feed on stationary-XY tab lifts.
  TRACED `engine/src/job.js:178-204,238-280,339-340` shows that
  job assembly uses the recipe's plunge feed for Z-only moves and
  restores the XY feed for subsequent lateral cuts. Open on-line paths
  lose the worker's synthetic closing edge before writing. The engine
  estimates from the final modal G-code, using the writer's 1000 mm/min
  rapid default when the profile omits post.rapidSpeed. Preview moves
  contain consecutive motion targets, starting at the previous move's
  last point (the logical origin at the start of each file).
- MEASURED the frozen ACCEPT name disappears with the original synthetic
  3.175 mm bit. The worker produces zero cutting lines, and an
  independent Clipper inward offset at radius 1.5875 mm produces zero
  paths. The 2 mm bit yields five offset paths and ten worker lines.
  The original fixture and tools stay frozen. Task 9 tests refusal with
  the original tools and uses the synthetic 2 mm/6.35 mm library for
  successful runs on the unchanged ACCEPT document. The 3.175 mm/6.35
  mm filenames are tested with a wider synthetic name.

## CB-J4a checker and profile hardening (pending the driver's verification)

- R-01: a layer whose resolved depth (breakthrough included for a through
  cut, rounded to 4 decimals) exceeds the matched tool's `cutLengthMm` is
  refused with `depth-beyond-tool-reach`. Proposed result code for format
  0.2; the 0.1 document is unchanged. The ACCEPT test library's 6.35 mm bit
  now has `cutLengthMm` 20 (Ava needs 19.55); tests use 18 for the refusal.
- R-02: `post.extraWords` may only name `G4`, `M7`, `M8`, `M9`. `loadProfile`
  refuses any other word, naming it, and `checkProgram` ignores any other
  extra word. `M4` is forbidden in both spindle modes.
- R-03: `checkProgram` refuses an executable block after `M2` or `M30`, and a
  program that does not end with one. Test helper `good()` in
  `profile.test.js` appends `M30` for that reason.
- R-07: depth, through depth and stepdown are rounded to 4 decimals (nearest)
  in `job.js` before the worker, writer and checker's `minZ`. The written Z
  differs from the document depth by at most 0.00005 mm.
- R-08: `loadProfile` refuses a negative `breakthroughMm`; zero is allowed.

## Task 11 V-carve (pending the driver's verification)

### Bundled C++ hand-off

TRACED source `tbfleming/web-cam-cpp-src@aeee010`, `src/vCarve.cpp`
(`extern "C" void vCarve`) and `src/cam.cpp` (`convertPathsToC` for
`PointWithZ`). The hand-off is:

```text
vCarve(int debugArg0, int debugArg1,
       double** paths, int numPaths, int* pathSizes,
       double cutterAngle, double passDepth,
       double**& resultPaths, int& resultNumPaths, int*& resultPathSizes)
```

Input paths are closed outlines, two doubles (XY) per point, with a
pointer table and a 32-bit point-count table. The worker's encoder is at
`workers/toolpath/worker/toolpathworker.js:1928`. Its current XY decoder
at line 1964 is unsuitable: V-carve returns **three doubles (XYZ)** per
point. For each output point block, preserve the original pointer for
freeing; when `(pointer & 4) != 0`, the doubles begin four bytes later.
The input encoder also aligns point storage this way and passes the
aligned pointer in its table.

TRACED `toolpathworker.js:1675-1679`: mm × 50,000,000 × 1/128 =
**390,625 C++ units per mm**. Output Z uses these same units, negative
below stock top. Cutter angle is in degrees; pass depth is in C++ units.
The routine has no depth limit (`maxDepth = 0; // not implemented`).
The adapter requests a pass deeper than the outline bounding diagonal
could require and rejects dimensions exceeding its signed integer range.

Zero all three result references before calling. A null result table,
null size table, or zero count means failure; the bundle cannot recover
C++ exceptions. Silence per-edge printing through `Module.print` (and
`printErr`). Free input tables and their original point blocks, the three
references, result tables, and every original output point block in
`finally`, including failures. `engine/src/vcarve.js` owns that bridge;
the worker remains unchanged. The source was read for the ABI, not copied.
Matching exported names do not establish which revision built the bundle.

### Measured feasibility and depth-limit pass

MEASURED at base `4cb61f2`, direct bundle probes already pass: a 20 mm
rectangular I stroke, 2 mm wide, reaches **1.73204992 mm** with a 60° bit
(expected 1.73205081, tolerance 0.05 mm). A 6-to-1 mm wedge has depths
4.29669013, 3.43735250, 2.57801486, 1.71867723 mm at Y=4,8,12,16.
`generateGcode` preserves the XYZ vertices. These are feasibility probes,
not a fabricated RED. The new production adapter tests failed at base
with `missing production V-carve adapter`; job tests failed with
`operation-not-supported`. Final-program wedge tests check interpolated
cut segments as well as the completed program's checker result.

TRACED `engine/src/vcarve.js` (`vCarveJob`): select look, stock, then bit
reach, retaining look then stock on ties. `cutLengthMm` is an explicit
option because the reach calculation requires the matched tool's cutting
length (omitted from the plan's shorthand option list). Tip correction
splits raw segments at the new surface crossing before raising/clamping Z;
otherwise finite tips gouge corners. Split limit crossings before clamping,
add a closed inward-offset contour at the limit, and step paths down.
Pass depth is quantized downward to 0.0001 mm; Z is rounded toward stock
top so the written program cannot exceed the selected limit. Limits below
0.0001 mm refuse. Each filled component must retain a cut after tip correction.

Floor geometry, before any flat radius compensation, goes to the unchanged
pocket worker. An ideal cutter-reach test rejects inaccessible floor regions;
a second test checks the actual worker sweep at final floor depth before
publication. Both include the V tip's contour sweep and use an explicit
0.01 mm geometric tolerance (arc chords and grid precision). Missing floor
tools give `needs-flat-bit`; unreachable corners/lobes give
`floor-not-cleared`. A natural-depth stroke has no floor file.

MEASURED `engine/test/vcarve.test.js`: the positive 20 mm bar has rounded
ends (10 mm radius). At a 3 mm look limit its V contour is inset 1.732 mm,
and its flat pocket's centre boundary is inset 4.907 mm. This choice makes
the success fixture physically clearable. Square-ended bars are separate
refusal regressions: an interior floor witness 0.1 mm from the V contour
is still 1.0347 mm beyond the flat sweep and 0.1414 mm from the V centreline.
INFERRED: accepting that rectangular floor would violate the coverage check.

TRACED `engine/src/job.js:502`: V layers now use the adapter. Synthetic floor
jobs precede V jobs through the existing scheduler, with result uses
`floor` and `v` attributed to the original layer. A later through cut
returns to the flat bit in a third file. Layers report `limitMm`,
`limitedBy`, and warning `depth-limited` for stock/bit limits. Mixed XYZ
V cuts cap their Z velocity at the lesser of recipe plunge and profile
Z feed; ordinary writer parity and golden outputs are unchanged.

MEASURED Node 24 emits the bundle's legacy `Invalid asm.js: Invalid member
of stdlib` warning while successfully executing its JavaScript fallback.
No runtime service or machine contact is involved. Physical scrap cutting
and the coaster template change remain Joel's step 5.


### V-carve review fixes: one tolerance rule

V-carve uses **0.01 mm everywhere**: the cutter may cross the outline by
at most 0.01 mm anywhere along a written segment, and floor residue up to
0.01 mm counts as cleared. This is independent of curve-flattening tolerance.
Coverage checks expand the actual sweeps by 0.01 mm and test the entire
floor, including its boundary. The 48-sided rim witness (0.0038 mm residue)
publishes; a new 12-sided rim witness (over 0.06 mm beyond the ideal flat
sweep), and the square-floor witness (over 1 mm residue), still refuse.

TRACED `engine/src/vcarve.js`: certify segment clearance against every
outline edge using convex distance minus the linearly varying cone radius.
A Lipschitz bound covers the remaining numerical search interval. Subdivide
and raise intermediate depths where needed; refuse if certification cannot
converge. The internal 0.0005 mm bound reserves room for writer XY rounding.
Certifying the deepest pass also covers shallower passes. Sub-tip local
maxima in the medial graph refuse attached vanished strokes, including the
serif A, before tip correction can hide them.

Decimal limits are normalised to 15 significant digits before comparison,
retaining look then stock on ties. One depth rounded toward zero on the
0.0001 mm writer grid drives both tools and the floor contour. Both recipes'
stepdowns are quantized toward zero before path generation. Reductions
compute depth/bounds without spreading input-sized arrays into calls.
A floor wholly within the V contour tip sweep needs no flat program; a
supplied floor tool remains required by the document contract when a floor
exists. Final-program regressions cover both tools at 0.40006 mm stepdown,
the 4.6/1.6/3 decimal tie, and the rounded bar with 500 passes.

MEASURED historical review-fix RED at `ee3e408`: R1, R3, R4, R5, R6 and R7
all fail before production changes. R2 already publishes under the accepted
tolerance rule. R8's original green ABI feasibility probes were accepted by
the driver; production adapter and wiring RED evidence remains unchanged.

### CB-V2: V-bit floor corner clearing

TRACED `engine/src/vcarve.js` (`floorCorners`, `verifyFloor`) and
`engine/src/job.js`: the actual final-depth flat-tool centre paths are
rounded to the writer grid and swept by the flat radius plus the unchanged
**0.01 mm lateral tolerance**. Subtract that sweep from the floor using
the bundled Clipper booleans. The remaining floor receives parallel V-bit
passes clipped to that residue at **Z = -limit** (the shared representable
floor depth). Residue boundary traces seal row ends and narrow slivers;
separate clips always retract between them. Every centre lies in the floor,
which is already inset by the cone's radius at that depth, including the tip.

The maximum spacing is **2 × 0.05 × tan(angle / 2) + tip diameter**, giving
at most **0.05 mm ridge height** between passes. Pitch rounds down with
0.0002 mm reserved for the writer grid. The whole floor must lie in the
flat/contour sweeps or within half this maximum spacing of a final-depth
V clearing pass; otherwise `floor-not-cleared` still refuses publication.
No larger lateral tolerance is added to the flat sweep. This supersedes the
historical square-bar, narrow-lobe and 12-gon refusals recorded above.

**What is proved is what is published.** The 0.02 mm coverage proof
(`carveComponents`) runs on the V paths before these corner passes exist,
because they depend on the flat worker's output. Two rules make its verdict
hold for the published V file:

1. **Every certified segment reaches the writer.** `runDesign` only appends to
   the certified paths. It never drops, moves or shortens one. Extra cuts can
   only bring the cutter closer to an outline point, so a covered outline stays
   covered.
2. **Every appended row passes clearance.** `rowsClear` runs the whole-move
   test that the certified lines pass (`moveClear`, 0.0005 mm) on every linked
   row, at every pass depth. A row that fails refuses the job with
   `program-unsafe`; it is never repaired silently.

`engine/test/vcarve-published.test.js` reads both back from the written program.

Corner passes follow the contour paths in the same V file and use the V
recipe's quantized stepdown, feed and plunge limits. The schedule remains
flat, V, flat when a later cut-out uses the floor bit. When no flat path
fits at all, the V-bit clears the complete residue and the empty flat file
is omitted. Combined floor coverage replaces the ordinary pocket-only
missing-component diagnostic and corner warnings for these synthetic floor
jobs, so a small separate floor can be cleared by V passes. Ordinary pocket
checks stay intact. The supplied floor-tool requirement remains in force.

MEASURED regressions in `engine/test/vcarve.test.js`: square-ended bar and
square O publish; final written passes preserve depth/stepdown/feed limits
and cutter clearance within 0.01 mm. Coverage controls remove passes or
shrink their allowed reach and require refusal. Both 60-degree sharp and
90-degree finite-tip spacing are checked. No golden files change.
The **0.05 mm ridge is provisional, to be confirmed or changed by Joel's
scrap cut**. Implementation remains pending the driver's verification.

### CB-V3: disjoint sign glyphs and collapsed pocket centres

TRACED `engine/src/vcarve.js`: run the bundled medial-graph calculation
separately for each filled component, keeping holes with their nearest
containing outer. Nested filled islands remain separate components. Distant
unrelated sites are unnecessary for a component's medial graph.
MEASURED: a four-component reduction of sign glyphs fails the old adapter
with positive Z thousands of mm above stock; each component alone succeeds.
The values are already in the bundle's XYZ memory before decoding; this is
not unit conversion or floating-point surface noise. INFERRED from the
reference `vCarve.cpp::linearizeParabola`: distant Voronoi parabolas overflow
signed integer intermediates. Component isolation avoids these interactions.
The 390,625 units/mm ABI and decoder are unchanged. No positive-Z tolerance
or clamp is added: actual positive/nonfinite output still refuses, naming
its path, point and decoded XYZ in mm.

TRACED `engine/src/job.js` and `engine/src/pocket.js`: only the worker's
specific collapsed-centre refusal invokes an engine-owned offset fallback;
the worker source and other failures are unchanged. The initial erosion
reserves two 0.0001-mm grid units (0.0002 mm) to preserve thin/exact-fit
branches. Arc tolerance is 0.0001 mm. Ring spacing is at most the tool radius
and the requested stepover, so the final nonempty ring sweeps the residual
centre when the next erosion vanishes. Clipped horizontal/vertical centre
cleanup strokes finish the terminal region; clips retract separately and
retain islands. All rings and cleanup strokes repeat at recipe stepdowns,
including the final depth. The existing 0.01-mm lateral tolerance remains.
MEASURED tests check complete-segment clearance within 0.003 mm and reachable
0.5-mm-grid coverage of the reduced curved annulus and an exact-fit arm;
final job publication also passes the program checker. The fallback keeps
ordinary worker output and golden files unchanged. Synthetic fixture labels
use Ava; they contain only reduced contour coordinates, no font/name metadata.
Pending the driver's verification; no machine or runtime service contact.

CB-V3 updates four historical refusal expectations: arched Ava with 2 mm,
side Ava with 1/16 inch, and the exact-fit arm now publish (the arm test
checks final emitted coverage/clearance; both layout cases check complete
segment clearance). Curved Ava with 2 mm still refuses because one contour
produces no toolpath, now precisely `feature-narrower-than-tool`. No refusal
of a genuinely missing component is removed. No golden file changes.

### CB-E4: V-carving on a flat pocket floor

A V-carve's optional `startDepthMm` accepts finite nonnegative depths.
Omitted or zero keeps the surface behavior. A positive start requires one
flat-tool pocket earlier in document order whose depth matches within
`geometryToleranceMm`. The entire filled label region, including its edges,
must fit that pocket and its actual final-depth cutter sweep (the existing
0.01 mm lateral tolerance); islands and uncleared rounded corners are excluded.
Refusals are `start-depth-outside-pocket`, `start-depth-mismatch`, and
`start-depth-order`. Existing stage ordering cuts the supporting pocket,
then any label flat-floor clearance, then the V passes.

V geometry, flat-floor clearing and V corner cleanup are generated relative
to the floor and translated by the start depth. Start depth rounds down in Z
on the writer's 0.0001 mm grid. `depthLimitMm` and result `limitMm` remain
relative to that floor. Start depth plus the deeper of the V cut and flat
clearance must leave `minFloorMm`; otherwise `depth-beyond-stock` refuses
publication. Flat-tool reach includes the start depth. Positive-start jobs
refuse excessive total depth rather than silently reducing the label depth.

MEASURED regressions: `engine/test/start-depth.test.js` covers the synthetic
6-inch maple tray with a 6 mm pocket, publication/tool order, every written
V Z at or below the start, flat and corner cleanup at absolute depth, whole
region containment, stock floor, tolerance and invalid fields. Surface zero
and omitted start produce identical programs and toolpaths. Pending the
driver's verification; bowl bits remain a later unit.

## Format 0.2

The reader dispatches literal versions 0.1 and 0.2. Schema and shared fixture
bytes are frozen from shop d7870b3. Version 0.1 retains its original stages,
render hints and zero-only `startDepthMm`; golden programs are unchanged.

In 0.2, floor V-carves name `floorLayerId`: a flat pocket at exactly the start
depth, in any document position (stage order runs it first). The region and the
actual cutter swept discs, reserving the geometry tolerance, must fit its proved
cleared floor (including islands and rounded corners). Only actual zero-tip V
tools are supported on a floor; an omitted tip diameter is zero. Depth limits
remain relative to that floor. The V-carve gets the stock budget T - minFloor -
start, so `limitMm` and `limitedBy` report it and a label over the budget is
capped with `depth-limited` (a floor tool then clears the rest); only a start
that leaves no budget refuses `depth-beyond-stock`.

R-01 (REVIEW-ENGINE-02): the floor is proved on the parent's own sweep, so any
other layer (not the parent, not the label's own floor tool) that reaches below
the start depth and whose removal footprint meets the label region refuses
`layer-conflict` on the label, whether it runs before or after it, and nothing
is published. Footprints are conservative: pocket, V and drill regions as
filled; strokes padded by the cutter radius; a closed profile off the line as a
band of one cutter diameter either side. Layers that do not touch the label, or
do not reach below the start, still publish. Two overlapping floor labels
conflict with each other. `fills: []` is the default, not a refusal.

Stable scheduling honors `after`, floor dependencies and mandatory stages;
unsatisfiable prerequisites refuse `sequence-invalid`. Consecutive tool uses
share a program only within a 0.2 stage, including internal V floor clearing.

Perimeter channels, holding, fills and finish are strictly read and validated,
then refuse `operation-not-supported`. Form cutters now undergo the admission
below; other manifest `engineRefusal` codes remain data for later units.


## Bowl and roundover cutters

TRACED `engine/src/cutters.js` supplies `cutterGeometry(tool)` for preview and
future planners: `cuttingHeightAtRadius(r)`, `cuttingRadiusAtHeight(h)`,
`envelopeRadiusAtHeight(h)`, installed `envelope` sections, `maxRadiusMm` and
bowl `flatRadiusMm`. Dimensions are mm; bowl heights start at its bottom plane,
roundover heights at `radius-bottom` (physical tip at negative
`tipBelowDatumMm`). The roundover face spans tip radius a through a+R;
its cylindrical tip core below the datum is included in the envelope.
Outside the cutting radius, height is Infinity; outside installed height,
envelope radius is zero. Invalid/nonfinite sample arguments throw RangeError.

Maker tools add bowl D/R (0<R<D/2) or roundover radius/tip/datum, sourced
`model:{id,version,source}`, positive `cutLengthMm`, `shankDiameterMm`,
`usableReachMm`, boolean `plungeCapable`, and
`spindle:{id,colletDiameterMm}` matching the shank. `envelope` requires
`pilot:false`, `bearing:false`, plus `shank` and `holder` cylinders with
`diameterMm,bottomMm,topMm` in the same datum. Cutting length ends where the
shank starts; holder starts where the shank ends. Usable reach ends before the
holder. Roundover maximum cutting diameter is derived; if supplied, it must
agree. These are conservative installed sections, not collision clearance proof.
See the entirely synthetic Ava configurations in `test/support/cutter-data.js`.

Each material recipe names `operation`, exact `modelId`/`modelVersion`, `source`,
positive `feed,plunge,rpm,stepdownMm,clearanceMm`, nonnegative
`finishAllowanceMm`, and `entry` (`plunge` requires plunge capability;
`cleared-space` requires later access proof). Bowl `stepover` is a positive
fraction of D whose pitch cannot exceed D−2R. No fallback recipe is supplied.
`loadTools(path)` throws named `tool-geometry-incomplete` or
`tool-recipe-incomplete` errors. Job loading uses `{allowIncomplete:true}` to
retain disabled candidates and report the admission reason against the exact
matched layer. Legacy kinds retain their loader behavior. Form matching is
exact before material admission; absent geometry matches are `no-matching-tool`.
The first complete exact candidate wins admission; an incomplete exact candidate
is retained for a named refusal only when no complete candidate matches.

Matched form tools are recorded in each result file's `tool` with actual
dimensions and model id/version (CB-BOWL1 removed the interim `layers[].tool`,
which the shop's 0.2 result shape does not have). Roundover, perimeter-channel
and the other 0.2 parts still refuse `operation-not-supported`; there is no
physical compatibility/clearance claim. MEASURED cutter and manifest
tests cover analytic contacts, installed envelopes, missing/inconsistent data,
recipe identity, saved result metadata and publication refusal. Pending the
driver's verification. Shared fixture/schema bytes and golden programs stay fixed.

## Bowl pocket (CB-BOWL1)

`bowl-pocket` plans in `src/bowl.js`: D 12.7 / R 3.175 style bowl bit, flat
radius a = D/2 - R, flat width F = D - 2R. The design geometry is the straight
wall. The bit centre stays D/2 inside every wall and island (the region eroded
by D/2, islands grown), so the wall lands where the geometry says and the
fillet is the bit's own profile (`cuttingHeightAtRadius`). Tracks are nested
offsets of that region at pitch min(stepover x D, F), inner tracks first, so the
wall contour is the last cut at every depth. Depths follow the recipe stepdown,
the last exactly the full depth; every depth cuts the same tracks (no flat
rougher; `finishAllowanceMm` has nothing to leave and is not applied).

Floor coverage is computed, not assumed: the centre region must lie within a
(less the geometry tolerance and grid reserves) of some track, which is what makes the promised flat
floor (centre region grown by a) fully machined. Nested offsets alone leave the
middle of a circle, or a pocket between lobes; `coverFloor` adds a track along
each remainder until the proof is empty, else `floor-coverage-insufficient`.
The result layer reports `flatFloor`, that region grown by a.

Refusals: depth < R `bowl-depth-below-radius`; depth beyond `usableReachMm`
`tool-reach-insufficient`; a region or wall the bit cannot reach (including a
sharp inside corner, which a round bit would silently round beyond the
tolerance) `feature-narrower-than-tool`; a shank or holder wider than the
cleared space at some depth `tool-envelope-collision` (earlier passes clear the
cutting radius at each height; non-cutting parts must fit it); cleared-space
entry `operation-not-supported` (no roughing pass opens the space); overlap with
another bowl, a flat pocket or an unrelated V-carve `layer-conflict`.

A 0.2 design now gets a version 0.2 result in the shop's shape: files carry
`stage` and `dependsOn`, the result carries `production`, and `layers[].tool` is
gone. CB-MODEL1E extends file tool models to flat, V, ball and drill tools
so mixed designs carry the same model identity (see below).
Test oracle: `test/support/bowl-data.js` sweeps the cutter's own profile along
the emitted moves into a height grid and compares it with an analytic wall.

Edge roundovers, perimeter channels, holding, nonempty fills and finish
are strictly read and validated, then refuse `operation-not-supported` naming
the part before toolpath generation. Manifest `engineRefusal` codes remain test
data for later units; no form-tool, fixture, fill or finish admission is implied.

### CB-V4: floor-cleanup travel

TRACED `vcarve.js` `floorCorners` uses a cone-derived pitch (0.05 mm maximum
ridge), independent of the flat tool's diameter-based pocket stepover. Narrow
floors that the selected flat tool cannot enter therefore need many V rows.
Previously each clipped row was a separate writer line, causing a retract,
XY rapid, return to Z0 and full-depth entry, often across distant letters.
This travel, rather than sideways cutting at plunge feed, dominated the sign
estimates. Size/angle changes can create a floor or make a flat tool fit it;
those geometric thresholds are correct, but amplified the travel defect.

`linkFloorRows` now visits nearby endpoints first within each depth batch.
It joins short links only inside the legal V-centre floor, clipping the whole
connector against holes; where a chord crosses an island it follows a short
walk along the existing floor boundary. Every original cleanup segment and
pass depth remains. Medial paths, floor coverage/ridge checks, feeds and the
parity writer are unchanged. A disconnected region still requires a retract.

Precedent: [Vectric VCarve Toolpath](https://docs.vectric.com/docs/Spark/V1.0/ENU/Help/page/vcarve-toolpath-creator/index.html)
separates flat-area clearance from V detail;
[F-Engrave's manual](https://www.scorchworks.com/Fengrave/fengrave_doc.html)
describes a separate V-bit cleanup step for regions the straight cutter cannot
reach. The existing two-tool strategy and cone-derived finish pitch are
retained. A smaller flat floor tool can reach more narrow regions, but its
slower recipe and extra clearing may offset that benefit; compare estimates.
MEASURED RED/GREEN tests in `vcarve-travel.test.js` and `vcarve.test.js` cover
serpentine entries, retained segments, islands, concavities and depth order.
Run-specific timing tables and input provenance live outside the public fork.

## Tool models on every kind (CB-MODEL1E)

`loadTools` accepts optional `model: { id, version, source }` on flat, V, ball
and drill tools. Each value must be a nonempty string after trimming, using
the shared cutter model rule. A malformed supplied model throws
`tool-geometry-incomplete` naming `tools.<index>.model`; missing models remain
loadable for 0.1. Form-cutter admission retains its existing requirements.

Every selected tool in a 0.2 job, including a V-carve's generated flat floor
job, requires a model. Missing models refuse `tool-geometry-incomplete` with
the tool ID, layer and `model`, before worker generation or program publication.
Unused ordinary tools may omit models. Every 0.2 file tool summary carries
only model `{ id, version }`; source remains in the input library. 0.1 ordinary
tool summaries and generated programs are unchanged even with supplied models.

MEASURED `test/tool-model.test.js` covers the mixed flat pocket and V label,
all four ordinary kinds, malformed models, absent models, floor tools, no
partial publication and 0.1 compatibility. Existing start-depth tests now
supply synthetic Ava models required by 0.2; shared fixtures and golden
programs are unchanged. Pending the driver's verification.

### CB-V5: dense glyph joins and honest medial-graph refusals

MEASURED at 294df65: the four supplied CJK cases refuse with raw positive Z
5006.86386432 mm (SC curved), 5260.70017792 mm (JP curved short),
204.6783744 mm (JP curved long), and 195.40808448 mm (JP ring).
One contour of U+660E reduces from eight vertices to four, retaining the
0.0001 mm join at (5.9983,45.6852)-(5.9983,45.6853). Removing either join
endpoint eliminates the invalid graph. This is within a connected filled
component, so CB-V3's separation of disjoint glyphs cannot eliminate it.

TRACED reference source [vCarve.cpp at aeee010](https://github.com/tbfleming/web-cam-cpp-src/blob/aeee010/src/vCarve.cpp#L132-L148):
`linearizeParabola` rounds the projected XY before computing a denominator
from the point/segment cross product, then stores the derived XYZ in signed
integers. INFERRED: nearly coincident/collinear sites make that projection
ill-conditioned and overflow the intermediate depth. Matching ABI names do
not establish the bundled binary's source revision; this is not a claim of
proven build provenance.

TRACED `engine/src/vcarve.js`, `componentVCarve`: preserve successful bundle
calls exactly. Only on invalid XYZ, clean the failed component at 0.0002 mm
(two writer-grid units). Require every ring to survive with its winding,
and certify both original-minus-expanded-clean and clean-minus-expanded-
original regions empty at that same budget. Retry that component once.
The original outlines still govern clearance and the flat floor. There is
no new Z clamp, tolerance for positive Z, coordinate-frame retry or bundle
source patch. Small positive and nonfinite corruptions still fail the
original strict XYZ check.

MEASURED: the SC curved case publishes a V program and flat cutout program.
The three JP cases still refuse `program-unsafe` with the explicit named
reason `vcarve-numerical-instability` and decoded XYZ: a finite positive Z
beyond the physical bounding-diagonal depth bound cannot represent a legal
medial graph. These names remain unavailable with this bit; this change is
not a general replacement for the bundled medial-axis algorithm.

MEASURED regression tests in `dense-glyph.test.js`: eight-point glyph and
four-point join have finite Z within the limit, interpolated surface
footprints respect the original edges, and continuous cone sweeps reach
samples along every original edge within 0.02 mm. The 20-point Ava-labelled
fixture retains an unresolved connected graph and requires the named
refusal. Existing sign, tip, floor and golden tests remain unchanged.
Pending the driver's verification; no physical cut approval is implied.


### CB-V6: exterior parabola edges from nearly parallel sites (Latin names on a curve or ring, 60 degree V)

MEASURED root cause (cases JMS curved Cinzel, Elizabeth ring Arvo, Ava curved Anton; probes `rootcause.cjs`, `garbage.cjs`
in the run directory). The bundle (reference `vCarve.cpp@aeee010`) keeps a Voronoi edge when its straight chord
crosses filled area, then emits the WHOLE edge. An exterior parabolic edge whose far Voronoi vertex lies thousands of mm
away (nearly parallel sites in warped, many-segment glyphs) therefore comes out as 20 samples running far outside the
glyph, with Z down to -4500..-5400 mm. `processSpan` (`vCarve.cpp:451`) then lifts any span deeper than the pass depth
by `-passDepth - minZ`, so the points that look wrong to the adapter are positive. Identity measured on JMS: 143.847 =
-9.864 + (222.887 - 69.176). CB-V5's join cleanup does not touch these sites: at 0.00001..0.001 mm vertex thinning the
far edge stays (59 of 59 to 58 of 59 garbage points).

Fix (`engine/src/vcarve.js`): only when the raw and CB-V5-cleaned graphs are still invalid, re-run the bundle for the
failed component with pass depth 5400 mm (no span lift), `stripMedial` drops every segment with a point that is not
finite, above the stock, outside the glyph (winding, beyond 0.001 mm) or deeper than its clearance by 0.05 mm, and
`medialCovers` certifies that every 0.1 mm boundary sample is within 0.02 mm of a cone footprint. Otherwise the earlier
named refusal stands. Valid graphs are returned untouched.

## V-carve on a bowl floor (CB-BOWLV)

Pending the driver's verification.

TRACED `engine/src/job.js` `startPocket` admits a named `bowl-pocket` at
exactly the child's start depth. During scheduled generation the supporting
floor comes directly from `planBowl().flatFloor`: reachable bowl centres
dilated by D/2 minus the corner radius, with the planner's grid reserve.
It uses the same centre geometry as the bowl coverage proof. The bowl's
full-diameter sweep would include the fillet and is never used as a flat floor.

TRACED `engine/src/job.js` retains the existing pocket-child region boolean,
complete cutter-disc sweep (full installed diameter plus geometry tolerance),
stock budget/cap, floor-tool reach, conflict and scheduling checks. Bowl
removal footprints are filled regions, including when testing other floor
children for conflicts. No document or result interface changes.

MEASURED `engine/test/bowl-floor.test.js`: the reduced shared key-tray fixture
refused at base 294df65 with `floor-reference-invalid` / "Floor reference must
name a flat pocket at exactly the start depth". The fixture is copied in
memory, retaining one bowl and label, omitting holding, fills and finish.
Synthetic matching tools and a larger synthetic jig window allow the original
unscaled geometry; shared fixture bytes are unchanged.

MEASURED the new tests cover publication, slight fillet and large wall
crossings, full-envelope escape despite a fitting region, exact-depth refusal,
stock budget/caps, distinct bowl/floor/V tool order, floor-tool reach, other
removal and label conflicts, dependency order, and an island enclosed by a
label. The program oracle samples emitted V segments inside the published
flat floor less the V radius at each depth and below the bowl's floor Z.
Bowl G-code is byte-identical with and without the label; independent surface
probes confirm unchanged fillet and flat floor away from the lettering.

## REVIEW-ENGINE-03 fixes (CB-ENG03-FF1)

TRACED `src/bowl.js`: floor coverage subtracts tolerance from the physical
flat radius; grid sliver removal has an additional inward reserve. Wall
centres reserve rounding inward. Requested bowl reach is checked before
quantization; emitted bowl depths round toward retained stock.

TRACED `src/job.js`: generated cutter sweeps of all unrelated removals,
including open engraving and compensated profiles, are checked against bowl
regions (`layer-conflict`). Intentional floor children retain their exemption.
This does not replace the separate floor-child conflict proof (F1/F2).

TRACED `src/profile.js`: 0.2 programs check cutting radius below the stock top
against both jig and work-area windows (`tool-envelope-collision`). Radius
varies with depth for form, V and ball tools; a sloped segment conservatively
uses its deepest radius throughout its endpoint box. 0.1 checks are unchanged.

TRACED `src/job.js`: form recipes use max(recipe clearance, profile minimum).
Clearance above the profile ceiling and program RPM differing from the
profile's single authorized RPM refuse `tool-recipe-incomplete`. The current
profile has no spindle range; no range or new profile field is invented.
Sender mode retains its external spindle convention. Roundover generation
remains unsupported, with recipe compatibility checked during admission.

TRACED `src/job.js`: reader refusals recover only a recognized wire version;
an invalid document remains disabled. Refused 0.2 diagnostics include the
production default. `src/cutters.js` requires finite numeric supplied diameter
and collet size before comparisons, preventing numeric strings winning admission.

MEASURED regression evidence is recorded in the run directory; tests in
`test/review-03.test.js` cover B1/B2/B3/B4/B7/F3 and rounding notes B5/B6.
Pending the driver's verification.

## Floor conflicts from emitted cuts (CB-ENG03-FF2)

Pending the driver's verification.

TRACED `engine/src/job.js`: `emittedCuts` reads the adapted writer body at
NC precision. `cutSweep` clips cutting segments at a requested Z plane and
uses flat/drill cylinders, pointed/truncated V sides, ball sections, or the
bowl cutter model. Variable V radii use tapered capsules; curved sections
subdivide with a conservative radial/grid reserve. Rapids do not remove stock.
Contiguous equal-radius segments share an offset run; sweeps are cached per
actor and plane. No document/result interface or golden fixture changed.

TRACED `floorConflicts`: publication waits until every actor has emitted cuts.
The child's in-stock envelope (including its wider sides above the floor)
is supported by the named parent's emitted flat sweep. Other layers conflict
only where their cuts remove material below the parent's actual written floor,
including internal flat-floor jobs. A remote deep V stroke cannot make its
shallow crossing deep. The earlier full installed-diameter wall-clearance
proof remains an additional conservative requirement. Bowl parents with floor
children defer pocket/V outline overlap checks to this depth-resolved proof;
ordinary bowl overlap rules, including bowl/bowl overlap, remain in place.
This supersedes the filled-region removal-footprint description in CB-BOWLV.

TRACED stock limits: the reported budget uses the exact declared start depth;
planning uses the representable written start to keep absolute emitted cuts
within the stock budget. Floor-conflict comparisons use the parent's written
surface, with no upward-rounded child-start tolerance.

MEASURED `engine/test/floor-sweeps.test.js` pins F1a nearby-pocket refusal,
F1b compensated-profile clearance, F1c a shallow crossing with a remote deep
stroke, F2 a 0.0001 mm deeper emitted cut, exact-surface controls, exact budget
reporting and safe fractional caps, for pocket and bowl parents. The base's
bowl outline gate already refused overlapping pocket/V actors; those RED
cases expose that earlier gate rather than the pocket review's publication.

## Clearance admission (CB-EDGE3)

Pending the driver's verification.

TRACED `src/job.js`: 0.2 V cutting depth is checked against local conical
reach, min(cutting length, (D-tip)/(2 tan(angle/2))), and total stock-top
access against cutting length and any supplied usable reach. Flat floor-tool
reach retains its legacy diagnostic alongside `tool-reach-insufficient`.
Bowl jobs retain their existing usable-reach and pass-ordered envelope proof
in `src/bowl.js`; a narrow shank can enter previously cleared space.
0.1 generation and program bytes are unchanged.

TRACED `toolClearance`: when non-cutting sections enter stock, installed
shank/holder cylinders must be coherent; absent geometry refuses
`tool-geometry-incomplete`. Swept cylinders are compared against the product
and cleared parent/current cutting cross-sections. A sloping segment uses its
deepest section plane for the whole segment, conservatively. Collisions
refuse `tool-envelope-collision`. This proof uses the completed cutting
cross-section; it does not prove temporal entry strategy. Cutting reach
remains an independent gate, so a holder check cannot waive short flutes.
Existing FF1 cutting-envelope jig/work-area checks remain in force.

TRACED `checkClearanceWebs`: positive maker `profile.minWebMm` is optional
for legacy profiles, required for a 0.2 document with multiple removal layers.
The effective web is max(document minimum, default 3 mm, maker minimum), with
the default applying only when the document omits its minimum. Bowls/pockets
use complete wall contours with islands; V layers use FF2's emitted cutting
sweeps at their own entry plane. Gaps use complete polygon-edge distances,
never centreline distances. The product boundary comes from the edge/release
contour or blank. Roundover removes an inward band of its declared radius.
Floor children may overlap their own parent, with their local sweep still
checked against its wall. Refusals name both layers and measured web.

TRACED compatibility boundary: existing overlapping flat removals and blind
profile/floor interactions retain their earlier conflict rules; they are not
reinterpreted as positive surviving webs. Profile actors are excluded from
pairwise web checks; engrave/drill actors retain existing conflict rules.
The B2 review control explicitly permits a 2.8248 mm bowl/engraving gap. These cases need driver resolution before claiming
all-removal web coverage. Same-layer disconnected components are not compared.

TRACED deferred edge boundary: roundover/channel/holding execution still
refuses publication. Their preflight web checks use the declared removal
regions (a conservative upper bound for capped V cuts), including the exact
roundover top band. CB-ROUND1 must connect actual edge sweeps, prove stock
entry/waste/corner access and non-cutting jig/fixture clearance. CB-HOLD1 must
prove retained stock, sequence and release access. The current section proof
does not claim those temporal or fixture checks.

MEASURED test commands and RED/GREEN logs live in the CB-EDGE3 run directory;
`test/clearance.test.js` covers short V flutes, missing/oversize holders,
bowl divider/rim widths, swept V spacing, edge bands, maker policy and local
floor webs. Existing goldens are retained.

## CB-ROUND1 — pre-cut jig point roundovers

TRACED `engine/src/roundover.js`: 0.2 external edge-roundovers on convex
pre-cut blanks use the retained contour's outward tip-radius offset (zero tip
stays on the edge). Each recipe stepdown makes one closed constant-depth
contour; the final radius-bottom datum is Z=-R. These Z words reference the
specified radius-bottom datum, not the physical lowest tip: the latter lies
another `tipBelowDatumMm` below it. Intermediate passes retain the original
R and tip offset; they are not scaled roundovers. Nonzero finishing allowance
and datum depths unrepresentable at four decimals are refused.

TRACED `engine/src/job.js`, `engine/src/profile.js`: optional profile `fixtures`
is a strict list of unique `{id, verified}` records without coordinates.
Pre-cut holding requires the named verified record, reported as
`holding: {mode, fixtureRecordId, verified:true}`. The exact profile bytes,
including these records, remain covered by the existing profile digest.
References and holding-required checks remain in the 0.2 design validator.

TRACED `engine/src/roundover.js`: symmetric whole-segment perimeter matching
uses geometry tolerance. Circle and all rectangle origins are supported;
ovals and rounded rectangles use outline blanks. Concave contours are
conservatively refused as `edge-inaccessible`, including inside corners
tighter than the tool. The entry lies beyond the convex blank's supporting
X plane by the full cutting radius plus recipe clearance. Plunges and
retracts occur there; every pass links at clearance. Noncutting sections
reaching stock are refused. Existing final G-code checks still apply.
Full cross-operation web and fixture clearance policy is CB-EDGE3;
channel-skin and release sequencing remain CB-HOLD1.

MEASURED tests: `engine/test/roundover.test.js` independently samples emitted
straight-edge/circle cuts against q(h)=a+R-sqrt(R²-h²), exercises zero and
finite tips, partial-depth access, circle/oval blanks, fixture/reference/datum
refusals, tight concave corners, and separate stage-5 numbering after pocket,
V-carve and blind profiles. `engine/test/cli.test.js` retains frozen 0.1
byte-parity checks. Pending the driver's verification; no physical cutting
or runtime machine/network contact is performed.


## Webs between separate removals (CB-EDGE3-FF)

Pending the driver's verification.

TRACED `src/job.js`, `checkClearanceWebs`: engraving, drilling and profiles
now participate in the 0.2 web proof. Their regions use `cutSweep` over
emitted cutting moves at the entry plane with the selected cutter's physical
radius, including compensated profiles and stationary drill plunges. Existing
bowl/pocket wall regions and local floor-child wall checks remain in place.
Every actor keeps the effective minimum to the retained product boundary,
less any roundover band; only the outside through profile defines that edge
and is exempt. Same-layer components are never compared with each other.
Different layers with intersecting or touching regions have no divider and
skip the pairwise web test. Bowl overlap and floor-support conflict checks
remain independent and cannot be waived by this exemption. This supersedes
the profile/engrave/drill exclusions described in CB-EDGE3 above.

MEASURED `test/clearance.test.js`: engraving 2.8 mm from a bowl, drilling
2 mm from a pocket and a blind inside profile 2 mm from a V label refuse
with layer names and measured web, empty files/toolpaths and no NC on disk;
3.5 mm controls publish. Engraving and drill centre gaps of 3.8 and 3 mm
respectively pass a centreline-only rule, but their 1 mm cutting radii leave
insufficient material. New outside-rim controls cover these actor kinds;
touch/overlap controls cover flat pockets with engraving, drilling, profiles,
V-carves and other pockets. Close components within one label publish.
`test/review-03.test.js` B2 is stricter: y36 (2.8248 mm swept web) now refuses
`edge-web-too-thin`; y36.7 publishes. FF2 floor-sweeps expectations are unchanged.

TRACED admission limitation: inside through profiles already refuse
`holding-required` before generation at this base. Their publication controls
cannot be exercised until CB-HOLD1 opens admission; the actor rule includes
them for future execution. Edge/holding execution also remains disabled;
preflight without emitted paths omits engrave/drill/profile regions rather
than treating points or compensated paths as filled area outlines. Actual
roundover-band execution coverage for those actors remains with CB-ROUND1
and CB-HOLD1. No 0.1 behavior or public interface is changed.

## CB-FILL1E: production fills and finish

0.2 fills (including explicit `none`) and finish now publish as exact
`production` metadata. Colour and finish never enter the G-code writer.
0.1 keeps its existing schema and result shape.

The optional machine-profile `fillPolicy` is a strict object with a versioned
`id`, positive finite `epoxyMinDepthMm` and `paintMinDepthMm`. The fixtures use
synthetic `ava-solid@1` (0.8 and 0.3 mm); these are test values, not machine
measurements. Epoxy/paint without a policy refuses `fill-policy-missing`.
The effective depth is the greater of the document and maker minima.

TRACED `engine/src/job.js` (`checkFillDepths`, `cutSweep`): after emission,
intersect the selected component (outer and its immediate holes, excluding
nested islands) with the union of its own cuts and floor-tool cuts at the
starting depth plus the effective minimum. V sections use the cone radius at
that plane; pockets and floor tools use the flat disc; bowls use the cutter
profile. Erode that qualified area by `geometryToleranceMm`; an empty area
refuses `fill-depth-insufficient`, naming fill and component. Supporting
pockets and unrelated layers cannot supply a floor label's local recess.

The eligibility sweep uses inscribed endpoint-disc hulls and minimum-radius
capsules, reserving 0.0004 mm for grid rounding. This is conservative: near a
numerical threshold it may refuse rather than overstate removed material.
Collision sweeps retain their existing outward bounds. Exact cap depth is
included so complete floor removal can qualify at the cap.

MEASURED by `engine/test/fills.test.js`: epoxy/paint policy, thin and bold Ava
strokes, local bowl-floor depth, cap/floor-tool proof, per-component checks,
tolerance erosion, holes/islands, exact metadata and program-byte invariance.
Pending the driver's verification.

## Exact floor-label clearance (CB-BOWLV2)

Pending the driver's verification.

TRACED `engine/src/job.js` `bowlFloorClear` replaces the full-diameter cutter
disc for labels and floor tools on a bowl floor (a flat-pocket floor keeps the
disc). Rule, per emitted cut piece (a sloping segment is split so no piece
drops more than 0.02 mm; each piece takes its deeper end, which a shallower
point never exceeds, so the check holds between vertices):
- below the floor plane: the cutter's radius where it crosses the plane (the
  V cone at the tip depth, not the diameter; a flat bit its diameter), plus the
  geometry tolerance, stays inside the proved flat floor, as before;
- above it, at every height up to the stock top: the cutter's radius at that
  height stays inside the bowl cavity at that height, by the geometry
  tolerance. The cavity is the bit-centre region (`planBowl().centre`) grown
  by the bowl bit's radius at that height (`cutterGeometry().cuttingRadiusAtHeight`
  up to the corner radius, then the full radius, which every pass cuts up to
  the top). The cutter radius is the V cone capped at its diameter, then the
  shank and holder of the tool's envelope (`engine/src/floorClearance.js`).
  The cutting profile is proved first and refuses `floor-carve-outside-flat`;
  only if it passes, the shank and holder are added and a miss reports
  `tool-envelope-collision` (the code CB-EDGE3's clearance test expects).

TRACED `contactMargin` finds the largest (cutter radius - bowl radius) without
sampling: between breakpoints (floor plane, corner radius, stock top, cone
cap, shank and holder ends) the bowl radius is concave and the cutter's linear
or constant, so the difference is convex and peaks at a breakpoint. The cut
centres must lie inside the centre region eroded by that margin plus the
tolerance (grown when the cutter is narrower than the cavity everywhere).
MEASURED against a 0.0005 mm height sweep in `engine/test/bowl-floor-exact.test.js`.

Stays conservative: a non-convex bowl uses the centre region itself, which is
at most as large as the true cavity (never larger); the tip height is bucketed
0.02 mm toward the deeper side; the centre region keeps its 2-unit grid
reserve. A flat-pocket floor, and any bowl with the cutter outside its proved
sweep, still refuse.

MEASURED room gained, 1/2 in bowl bit, 100 x 60 bowl, 90 degree V, 6 mm deep:
a label's right edge may now reach x = 43.9 (was 40.4); the reviewer's x = 41
case publishes. A 30 x 24 mm bowl with 60 degree V strokes may now reach the
cone's wall contact at 11.5 mm from the centre (was 5.5 mm).

## CB-HOLD1: perimeter channel, skin and final release

Pending the driver's verification. This section supersedes earlier notes
that defer channel-skin execution and EDGE3-FF's inside-through admission.

TRACED `src/profile.js:58`, `validateProfile`: fixture records now optionally
carry positive finite `minSkinMm` and boolean `retainsAfterRelease`. Old
`{id, verified}` records still admit pre-cut jig work. Channel mode requires
the named verified record, its maker skin minimum and affirmative retention
of the product after release; missing capabilities refuse `holding-unverified`.
The declared skin must be below stock thickness and at least that minimum
(`holding-region-removed`). Fixture and policy records stay in the exact
profile snapshot covered by `inputs.profileSha256`; CB-EXECSHA-E above adds
the separately hashed execution snapshot required by result readers.
All checked-in values and tooling are synthetic Ava data.

TRACED `src/profile.js:73`: the existing fixture record contract has no
registered support/remaining-stock polygons or extruded keep-out volumes.
Those additional execution-context requirements in design 0.2 section 7
cannot be geometrically verified by the two fixture fields authorized here.
Their interface expansion is escalated in the run handoff for the shop
profile follow-up. `holding.verified` identifies the verified maker record
and the checks implemented here; it is not a fixture-volume collision proof.

TRACED `src/design.js:407`, `checkV02`: channel, edge and flat outside through
release references must resolve; their whole contours match symmetrically
within geometry tolerance. Wrong references refuse `holding-reference-invalid`,
different contours `edge-boundary-mismatch`. Inside through cuts (including
drills), retained slugs/extra release contours, tabs-only holding, release
tabs and multiple releases refuse `operation-not-supported`. They need a
later holding contract; this closes the EDGE3-FF inside-through escalation.
0.1 retains its original schema, scheduling, tabs and programs.

TRACED `src/holding.js:24`: the channel is the annulus outward from the sharp
retained contour by `widthMm`. Flat tracks use rounded offsets, reserve
0.0005 mm at either boundary and overlap by the recipe stepover (at most
90% of diameter). Width must exceed cutter diameter by 0.001 mm to reserve
rounding. Every track retracts to clearance and plunges with the recipe feed.
Written depth rounds toward thicker skin from T-skin; only this linked
waste-side removal bypasses the product minFloor rule. The complete outer
region and emitted cutting envelope must fit the blank. Emitted upper/lower
disc sweeps prove no product removal and full annulus coverage within the
document tolerance, else `holding-region-removed` / `edge-inaccessible`.

TRACED `src/roundover.js:44`, `src/holding.js:76`: channel mode keeps the same
fixed tip compensation and radius-bottom datum as pre-cut mode. Its plunge
lies just beyond the product's supporting X plane by the full cutter radius;
it must fit wholly inside the emitted channel's cleared space. A conservative
full-radius sweep proves entry and links at all reached depths, excluding
only intentional edge engagement within geometry tolerance. Physical tip
extension must remain strictly above the skin. All pre-release cutting
segments also preserve the skin plane. Noncutting shank/holder sections
remain above stock in the admitted roundover configurations. The existing
convex-contour restriction remains (`edge-inaccessible` for concave access).

TRACED `src/job.js:1034`: 0.2 keeps six stages, stable document order and tightening
`after` prerequisites. Mandatory earlier-stage prerequisites also appear in
each file's `dependsOn`. Returning to a bit or crossing a stage produces a
new numbered program. The last outside flat profile uses actual cutter
compensation with a 0.0005 mm outward reserve, fine arc chords and the profile
breakthrough. This avoids compounding the legacy profile's 0.02 mm arc error
with a permitted reference mismatch. Its emitted through sweep must
sever a complete band around the product within geometry tolerance without
overcutting retained product. Every program still passes the machine check;
any refusal publishes diagnostics alone, never partial NC files.

MEASURED `test/holding.test.js`: RED at ae8648a names unsupported channel and
holding. Synthetic Ava coverage/skin/release oracles, fixture/reference and
sequence refusals, six-stage repeated-bit order, finite tips/extensions,
rounding and the complete unscaled section 10 tray exercise execution.
The worked tray uses a larger synthetic test window and publishes five
programs: bowls, labels, channel, roundover, release. Existing pre-cut and
0.1 golden tests remain in the suite. No physical trial is asserted.

## REVIEW-ENGINE-05 follow-up (CB-ENG05-FF)

Pending the driver's verification.

TRACED `engine/src/roundover.js` (`planRoundover`, `roundoverBody`) and
`engine/src/job.js`: roundover plan levels, generated vertices, emitted cuts
and the file's minimum Z now use the physical tip frame. Each radius-datum
level d becomes tip depth d+b; final Z is -(R+b). Rapid and clearance words
retain their original values. The cutter model itself still uses the
radius-bottom datum: `cutSweep`, `stockCuttingRadius` and noncutting envelope
checks translate tip heights back by b. Cutting reach is R; installed usable
reach includes b. No document or result interface changes. For CB-HOLD1's
merge: preserve this conversion when constructing roundover levels and job
`depth`, and retain the physical-tip writer comment; XY planning is unchanged.
This supersedes earlier notes describing radius-bottom G-code Z words.

TRACED `engine/src/job.js` (`toolClearance`): 0.2 cutting reach is measured
from the job's start surface. Absolute depth still checks installed usable
reach; beyond the flutes, coherent shank/holder geometry is required and its
swept envelope decides access. 0.1 does not invoke this check. Refused results
omit `holding`, including a competing destination detected during publication.

MEASURED `engine/test/roundover.test.js`: b=3.5 reaches Z=-7.5 with every
lateral rapid at physical-tip clearance. Analytic retained-polygon distances
check sampled emitted segments at every pass on rounded, rectangular,
acute-triangle, circle and oval boundaries. Straight-edge contacts replace
the old identity assertion. `engine/test/clearance.test.js` supplies an
installed roundover and verified synthetic fixture: a 2 mm band web refuses,
3.5 mm publishes, including engraving which reaches the post-generation
check. A 7 mm-flute floor V with slender shank publishes; the 40 mm holder
at 7.2 mm refuses solely for `tool-envelope-collision`.

ESCALATED revised web ruling: the literal intersection erosion passes the
new touching/sliver bowl regressions but refuses two required FF2 publication
controls (`pocket F1c surface V only overlaps above floor`, `pocket crossing
exactly at the emitted floor preserves support`). Their shared glyph footprint
is only 2 mm wide, so erosion by 1.5 mm empties it. It also refuses the existing
stage-order fixture's blind-profile/pocket overlap. The original web policy
remains pending a ruling; implementation and regressions are preserved outside
the repository in the run's `PARKED-WEB.patch`. No tests are weakened to admit
the literal rule. Recommended resolution: compare webs only for actors sharing
a cutting depth range, and update the stage-order fixture to provide adequate
webs or substantive overlap. This requires the driver's decision.


## REVIEW-ENGINE-05 on the holding tip (CB-ENG05-FF2)

Pending the driver's verification.

TRACED `src/roundover.js:78-89`, `src/job.js:1016-1018`: the FF merge
preserves HOLD1's compact cleared-channel entry and channel-depth admission,
while both channel and pre-cut plans emit physical-tip depths d+b and use
R+b as the file depth. Clearances still measure the lowest physical tip.
`src/holding.js:91-96` now checks emitted tip Z directly: the extension below
the radius datum is already included, so adding b again would double count
it. Installed noncutting sections remain above that tip; channel access and
skin checks remain mandatory until the final release.

MEASURED `test/holding.test.js`: the new channel b=3.5 RED refused a tip
0.025 mm above the skin as `holding-region-removed`. It now publishes with
minimum edge Z=-(3.175+3.5)=-6.675; an independent emitted-word reader checks
every lateral rapid against the profile minimum. The skin oracle checks
all pre-release segment endpoints in the physical-tip frame, and the final
release crosses the stock bottom. Exact skin contact and penetration still
refuse without programs. The existing finite-tip and skin controls remain.

TRACED `src/job.js:487-493`: d3's FF2 overlap ruling supersedes the parked
half-web erosion described above. Different layers form one removal only
when their shared region survives erosion by `geometryToleranceMm`, rounded
up to the boolean grid. Touches and slivers measure as separate removals
and refuse inadequate webs. The structural web minimum remains the maximum
of the document and maker minima; independent floor and bowl conflicts stay.
No wire interface or format 0.1 path changes.

MEASURED `test/clearance.test.js`: touching r15 bowls and 0.0001 mm overlaps
were RED (published); both now refuse `edge-web-too-thin`. Exact touches
refuse for engraving, drilling, blind profiles, V-carves and flat pockets;
0.5 mm overlaps still publish under the new ruling. Shared-strip controls
at tolerances 0.01 and 0.02 pin the erosion threshold independently of the
3 mm web minimum. `test/floor-sweeps.test.js` retains its pocket F1c and
exact-floor-crossing publication controls; stage-order and other existing
publication controls retain their assertions.

Reviewer probes are copied into the run directory with local worktree/temp
paths. The original P1 and P3 formulas assume datum-frame program Z; separate
copies explicitly adapt only their frame conversions/labels to tip-frame Z.
Both versions and their logs are retained so those obsolete assumptions are
visible. The run's EVIDENCE.md records the results and the final suite gate.

## CB-BOWLV2-FF: emitted bowl cavity and a shared floor datum

Floor clearance uses the final bowl's emitted pass levels and each pass's
finite flute interval. Non-cutting shanks never count as removed material.
The height proof partitions at pass starts, fillet ends, flute ends and child
profile changes; both one-sided flute-end limits are retained. Within each
interval the deepest active flute supplies the widest concave radius, so the
maximum required inset occurs at an endpoint.

Bowl floor children resolve their datum with the same depth rounding as their
parent, including flat floor clearing, installed envelope and fill checks.
Flat-pocket parents retain their existing declared-start rounding contract.
Exact declared parent/child depth equality remains required. Contact at stock
top is included. Non-cutting sections reserve one writer Z quantum (0.0001 mm),
and the emitted below-floor footprint is bounded against the label with that
quantum's radial amplification. This conservatively refuses both 179.5 degree
boundary controls: one quantum is about 0.0229 mm laterally, beyond their
0.02 mm geometry tolerance. The fractional shank control also cannot certify
separation by just one quantum.

`bowl-emitted-floor.test.js` pins the three review refusals, grid controls,
long-flute publication, curved-fillet contact and fractional flat/V datums.
The shared label runner additionally checks publications using an independent
sampled solid-removal oracle over final NC preview coordinates, finite flutes,
horizontal segments and vertical entries. It samples tool discs and heights,
including both sides of flute ends; it is regression evidence rather than a
continuous geometric proof. Existing analytic and floor-coverage tests remain.


## CB-FILL1E-FF: fill depth on the written grid

Fill eligibility measures at the next 0.0001 mm writer plane at or below
start + effective minimum (depth increases downward). The ceiling allows
the same 1e-9 mm floating-point slack as holding's emitted-depth check and
is bounded by the starting floor. Thus 2.1 + 0.8 measures at written depth
2.9000 rather than the float 2.9000000000000004; a cap one writer quantum
short still refuses. Minima between writer planes require the deeper plane.
No toolpaths or wire interfaces change.

`fills.test.js` pins the review's 2.1/0.8 publication and 0.7999 refusal,
sweeps all 81 one-decimal starts from 0 through 8 against minima 0.3, 0.5,
0.8 and 1.0 with exact/one-quantum-short caps, and checks a fractional-grid
minimum. The sweep uses synthetic 3 mm label tools and 8 mm one-pass supporting floors;
the separate review regression retains the 1 mm flat and 12.7 mm V tools.
The shallow 0.3 mm V ring and bold nested island have opposite verdicts;
removing hole exclusion makes that regression fail. The existing pocket
hole/island publication control remains.

## CB-FILL1E-FF2: default fill sweep subset

The default `fills.test.js` sweep computes which `start + minimum` float
sums differ from the writer's four-decimal value, in either direction, and
keeps every such pair. It also keeps starts 0, 1.2 and 8.0 for every minimum
as exact controls. Each selected pair still checks both the exact cap and
its one-quantum-short refusal: 37 float-difference pairs plus 12 controls,
98 engine runs in the default sweep.

Set `CB_FULL_SWEEP=1` to run all 648 cases (81 starts from 0 through 8 in
tenths, four minima, exact and short caps). From the repository root:

```sh
CB_FULL_SWEEP=1 node --test --test-name-pattern='one-decimal floor/minimum sweep' engine/test/fills.test.js
```

The test reports the selected pair/run counts. The dedicated review R-01
regression and fractional-grid minimum tests remain in the default suite.
Pending the driver's verification.

The two shared `format-v02.test.js` refusal fixtures now have matching
synthetic holding records and the review probe's installed tools/workspace.
They must reach their manifest `engineRefusal` (fill-depth-insufficient or
edge-inaccessible), reject holding-unverified as a substitute, and still
publish no programs or toolpaths. Existing expectations only get stricter.

## CB-V6-FF: certify repaired publication

A layer that uses medial repair now certifies every filled component against
its final depth-limited, clearance-corrected, writer-rounded V passes (including
floor contours). Earlier shallower passes have footprints contained in the last
pass, so the last pass suffices. Failure reports
`vcarve-coverage-insufficient`, a boundary witness and the largest measured
witness gap. The 0.02 mm limit is unchanged. This diagnostic is a sampled worst
witness, not a claim to locate the exact continuous maximum.

Coverage uses the 1-Lipschitz distance to the union of cone footprints: the
midpoint's evaluated distance plus half an interval's length bounds its whole
boundary interval. Adaptive subdivision either proves that bound or refuses;
reaching the subdivision limit also refuses. Segment minimization evaluates
actual footprints, giving upper bounds on nearest distance. The spatial index
only discards segments whose expanded footprint box cannot meet the limit.

Component validation includes finite XYZ, stock-top sign, bounding reach,
winding-signed XY and depth versus clearance. If repair cannot certify the
remaining graph, it raises the named numerical-instability refusal at that
component; rejected graphs never fall back to the older decoder. Cleanup-only
repair also marks the layer for final certification.

On repaired layers, segment clearance reserves XY half-quantum diagonal plus
Z half-quantum radial error for the four-decimal writer, inside the existing
0.0005 mm allowance. Unrepaired layers retain their previous output contract.
The independent rounded-NC midpoint regression uses the exact row 54 move;
row 59 exercises the full CLI and no-program-on-refusal rule. Native Lora,
in-window corruption, five residual-invalid classes and the short missing
ridge interval are pinned. Dense-glyph tests retain both a real unresolved
refusal and the repaired success. No existing expectation was relaxed.

Root-cause replays and corpus/control ledgers live in the run directory.
The three site/depth identities reproduce the reviewer record; V5's two-grid
join cleanup leaves the bad positive spans (120, 159 and 2383 positive points
respectively) and cannot clip the offending exterior medial edges.


## REVIEW-ENGINE-08: crossing cuts, coverage and writer-grid reach

Clearance bands check disconnected swept components in pairs, including their
holes. A layer-wide containment or intersection cannot exempt a separate nearby
component. Existing inner/outer bounds still prove substantive overlap or
containment through each depth band. A further certificate handles transverse
crossings: emitted centre segments clipped below the band's bottom must cross
in their interiors, inside both swept components, and the full sections must
have a tolerance-eroded overlap. This proves connection throughout the band
without mistaking a pointed groove's vanishing bottom ribbon for a stock fin.
Corner-pocket strips, parallel V/pocket fins, small flat overlaps and unrelated
close components still refuse with a layer pair and depth.

Flat-pocket and bowl labels resolve the same nearest writer-grid floor as their
parent. An on-grid 2.0003 mm floor no longer becomes a 2.0004 mm V start through
binary ceil noise. Three existing expectations are stricter (the start-depth fractional start,
floor-sweeps pocket declared budget and pocket fractional cap): a fractional flat
start (6.00001) that rounds above its declared surface now refuses
floor-reference-invalid, with no programs. It cannot simultaneously use the
actual nearest-grid pocket floor and preserve the previous promise that no V
move starts above the declared surface. No expectation was relaxed.

Repaired V coverage discards every segment whose two emitted endpoints are Z0
before adding the flat-tip radius. Surface endpoints of adjoining negative-Z
segments bound their below-surface closure; an entirely surface-level traverse
cannot certify any removed stock. The synthetic Alfa Slab One Ava ring with a
0.2 mm tip now refuses vcarve-coverage-insufficient. Pointed-bit corpus replay
results and logs are recorded in the run-directory handoff and evidence.

Bowl and roundover usable reach, including roundover admission, compare both
sides on the four-decimal writer grid. General cutting reach compares the total
tip depth and cutting reach plus datum offset on that same grid, replacing the
old one-quantum slack. Equal fractional reach publishes; a real extra quantum
still refuses. Declared bowl requests still must fit the installed reach before rounding
(the existing B5 refusal); emitted-depth comparisons use the writer grid.
Stock-floor and installed-envelope policies retain their own conservative bounds.

TRACED: engine/test/review08.test.js pins the reader cases and the paired fin
controls. Verification results are MEASURED in the run-directory EVIDENCE.md;
all work remains pending the driver's verification.

- CB-ENV2: Both 0.1 and 0.2 designs run the same installed shank/holder clearance check; holder contact at the stock top is a collision.
- CB-ENV2: Blind cuts reserve max(1 mm, requested minFloorMm or default 3 mm), with stock rounded down and floor/depths up to whole 0.0001 mm units.
- CB-ENV2-FF: 0.2 admission also refuses, with depth-beyond-stock, a perimeter-channel skin under the 1 mm physical floor (that floor only, as the shop's channel check) and an edge-roundover radius over stock minus the normal floor budget (max(1, minFloorMm or 3), whole 0.0001 mm units). A floor under 1 mm no longer gets the field-invalid "floor must be less than stock" message unless the floor really reaches the stock.
- CB-ENV2-FF: 0.2 ordering: the installed-holder check runs only after the other late checks (webs, floor conflicts) and only when the 0.2 block raised no error, so a document with a fill-depth error and a holder collision lists only the fill-depth error; it is refused either way.

### CB-TABS-PLACE-E: document-based holding tabs

TRACED `engine/src/tabs.js:103`, `:154`: new placement uses the document outline for
corner windows, equal shares and snapping. Candidates use a deterministic
0.25 mm search plus contour/turning events. Turning preference is measured on
a document-derived compensated loop, independent of worker traversal. Both
join rails must lie throughout the opened cutter cells; `holding.cellOpening`
uses the existing round Clipper erosion/dilation. Other emitted cuts below
the tab top exclude crossed candidates.

TRACED `engine/src/job.js:140`: placement disables all three worker tab
settings. After every operation is generated, the engine plans all tabs,
splits loops at the footprint grown by the actual bit radius, moves their
start into clear travel, and re-writes the bodies before the unchanged bridge
and freed-region proofs. Parallel footprint ends preserve the requested
bridge width across an inside curve; radial ends would taper toward its core.
There is no retry for placement. Legacy spacing tabs retain their worker and
widening branch. Q1 A is `AUTO_UNSOUND_SEVERITY` in tabs.js; Q2 A is
`requiredPlacementSizing` in design.js, with no default for minPartWidthMm.

MEASURED `engine/test/tabs-placement.test.js`: emitted NC covers the rounded
rectangle, a serif hairline, 100 mm circle, block/round O cases, 25 mm star,
snapping, traversal reversal, overlap/off-outline refusals, thin waste,
crossing work, missing fixed points, multi-contour compensation, and identical
reruns. A VM control also proves one worker run with tabs disabled.
`engine/test/tabs-legacy-parity.cjs` compares complete published file bytes at
a supplied revision and tip; the run evidence covers 30 distinct designs,
including channel-skin and separately compiled synthetic Ava signs.

TRACED `engine/src/design.js:207`: reversing an outer document contour still
refuses geometry-orientation. Reversal tests change the worker traversal,
keeping the admitted document winding. The block O's historic four-tab
count differs from the new count formula (three with 6 mm tabs); the new test
pins that formula and the fully cleared counter's zero tabs. These two design
wording conflicts are recorded in the run handoff. All work remains pending
the driver's verification.

### CB-TABS-PLACE-E-FF: review R-01 through R-06

TRACED `engine/test/tabs-placement.test.js`, `assertSerifBridges`: the serif
oracle removes D/2 from each end of emitted raised travel and projects the
bridge onto the visible outline before checking the hairline edges. It also
requires two stem bridges. The same H at `minPartWidthMm: 0.5` is a negative
control: its hairline bridges must trip that assertion.

TRACED `engine/src/tabs.js`, `planTabs`: auto reports every share's best
candidate, while only sound candidates become cutting footprints. A degraded
count warns `tab-place-unsound` with placed/asked counts, layer, point and main
reason. Fixed retention counts exclude every candidate whose reasons include
`crossed`, even if another reason comes first. A verified retaining fixture
supplies the alternative holding proof; the job passes that resolved record
into placement and allows auto contours deliberately left untabbed. Loop-lift
errors are reported at their layer in `engine/src/job.js`.

MEASURED focused placement tests: 28/28 passed, including the serif negative
control, the 25 mm body/finger warning with two emitted lifts, the crossed
fixed hinge refusal, fixture retention (also mixed contours), unverified
fixture refusals and the covered-loop layer diagnostic. The pocket-crossing
test still measures every emitted lift's cutter clearance and now requires
four sound lifts plus one uncut crossed suggestion.

TRACED `engine/test/tabs-legacy-parity.cjs`: `--verify <capture-directory>`
runs sequential base/tip processes against `a6095fb`, verifies a source-loading
control and compares complete published bytes. Its committed 31-design corpus
includes both channel skins and three frozen compiled Ava sign documents
received through the design-document interface, with synthetic tools/profile
values supplied by the generator. No layout implementation is included.

Pending the driver's verification.
