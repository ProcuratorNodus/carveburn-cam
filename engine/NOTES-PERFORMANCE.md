# Tray clipping performance

The engine keeps the vendored Clipper implementation and its existing tolerances.
Open round offsets use one Execute over the whole input batch. The earlier
PERF1 partition was removed during review because reuniting partitions could
move integer vertices. Closed offsets retain their original execution path,
including negative-offset frame removal.

Floor conflict checks reject distant emitted cuts using conservative cutter
bounds before constructing swept regions. Nearby comparisons use the original
polygon proof. Fill and web checks reuse unions only for the same immutable
job list and exact depth plane; caches last for one check invocation.

`engine/test/performance.test.js` pins repeated union counts, independent offset
batch sizes, direct Clipper output agreement, and nearby floor collisions.

Historical validation of the original PERF1 candidate against 747380c on the synthetic two-bowl tray: 63m25s to 17m31.23s
(3.62x), with Node CPU profiling enabled on both sequential timed runs. All
nine benchmark output files and all 458 output files across the 129-case
corpus are byte-identical by SHA-256; no result fields are excluded. The
corpus retains 109 publishing cases and 20 refusals. The engine gate passes
711 tests (704 existing and seven regression tests), with no skips. Absolute
runtimes depend on host load; the timed engine jobs from this run were isolated
from its other replay/test processes.


## Installed-envelope sweeps (CB-PERF2)

MEASURED: a twenty-minute base profile spent about 988 of 1200 seconds in
`toolClearance`, almost all in `cutSweep` offsets. At about twenty minutes,
82 sweep cache misses covered 41 contact planes: the supporting bowl and the
V job were rebuilt separately at each plane. The V sweep had 83 open paths
and 2839 input vertices. Its cone was already at full diameter at every
shank-contact plane, so the V polygon inputs were identical across planes.

TRACED (`engine/src/job.js:347`): `cutSweep` now shares a job-local cache entry for these saturated V sweeps.
Every moving segment must remain below the measuring plane by enough to
saturate both endpoint radii; a stationary plunge needs its deeper end to
saturate. Strictness, reserve and inner mode stay separate. All other sweeps
keep exact-plane keys, including cases at the cone's radius transition.
The collision checks still run for every segment.

MEASURED: the larger tray also reached a bowl-floor offset containing 7991
two-point pieces, with 7879 consecutive joins. Giving every piece its own
round caps made that one offset very expensive.

TRACED (`engine/src/job.js:769`): Bowl-floor radius buckets now keep
consecutive pieces as continuous runs only when their rounded XY endpoints
match within the same existing depth bucket. Runs retain input order, gaps
remain gaps, and each offset still uses one Execute. The upper-plane two-grid reach keeps its original pieces. This uses the
same run representation already used by `cutSweep`; it does not partition
offsets.

The vendored library, radius rules, tolerances and writer grid are unchanged.
Every existing clearance check still runs. `performance.test.js` bounds saturated V offsets and unions,
checks all proof options and the inner-radius transition against uncached
geometry, and bounds floor-bucket paths while retaining disconnected cavities.
The existing floor and clearance oracles remain in the engine gate.

### Remaining cold offset limit

MEASURED: these changes do not meet the twenty-minute publish target for the
larger tray. Its candidate run reached envelope validation at about 150 seconds
and still had not published at the 1200-second cap. An isolated, saturated
stock-plane sweep of its first V job (8264 cuts, 365 open paths, 7277 input
vertices) also failed to finish one offset within 1200 seconds. A 1170-second
profile spent about 1165 seconds inside that single Clipper offset execution;
intersection-list construction and scanbeam edge processing dominate.

The first construction cannot benefit from cache reuse. Further work is parked
at CB-PERF2's boundary: a reviewed self-clearance certificate for sloping moves,
or an approved vendored intersection-algorithm optimization, is needed before
claiming the tray publish target. This candidate retains the measured repeated-
work improvements and their regressions; it does not claim that target is met.

## CB-CLEAR1: clearance by radial dominance

Before constructing shank/holder polygons, `toolClearance` settles a moving
segment when both endpoints are at or below the section-bottom plane and the
cutting radius at each endpoint exceeds the section radius by at least 0.001 mm.
It shares `cutSweep`'s radius rule (including ball and form cutter geometry).
The ten-grid-unit margin covers the section's +2 and air's -2 reserves, arc
tolerance and coordinate rounding. The segment's own removed air therefore
contains the section sweep. The original level/stationary shortcut remains;
unsettled segments retain the original polygon check, ordering and refusals.
Wide sections and clipped ramps can still require expensive whole-job sweeps.
The frozen 1eeeab8 oracle and predicate tests guard the certificate, while a
dense synthetic Ava V label guards zero polygon calls on the dominated road.

# V-carve clearance

Dense outlines used to run a 48-iteration ternary clearance search against
every outline edge for every cutter segment, including distant islands.
The private-art baseline CPU profile spent 1,112.6 of its first 1,200 seconds
in `clearSegments`; document validation was not the dominant cost.

`clearSegments` now precomputes edge boxes and rejects an edge only when its
box is disjoint from the cutter segment box expanded by the largest cone
radius. The expansion also reserves the existing search's Lipschitz error
and arithmetic slack. Nearby edges retain the original search, subdivision,
depth capping, ordering, and clearance tolerances. This is a broad phase,
not a replacement for the cutter clearance proof.

`engine/test/vcarve-performance.test.js` generates a 3,072-vertex outline
and 64 islands. Its distance-call bound rejects the original all-edge search
(10,652,928 calls). Nearby edge and island-corner cases compare against the
exhaustive proof with varying cone slopes, tips, and rounding reserves.

## CB-PERF4: headless pocket publishing

MEASURED on VM 913: the supplied ten-contour, 2,616-vertex DXF pocket spent
19.3 of its 25.96 profiled seconds building browser stroke meshes through
`getMeshLineFromClipperPath`. It made 64 mesh calls, 24,834 stroke constructions,
24,920 preview unions and 1,837,716 decimal-rounding calls. Those meshes repeat
across depth passes and are not consumed by the engine writer, proofs or SVG.
The cutting path needed only 19 closed offsets, including the centre check.
The input is format 0.1; the format 0.2 holder proof was not on this road.

TRACED (`engine/src/job.js`, `engine/src/legacy.js`): publishing now requests
`loadLegacy({ preview: false })`. The adapter forwards the worker's existing
`performanceLimit` flag. That flag skips browser stroke meshes while retaining
the same cutting lines, tabs, offsets and centre checks. Direct adapter callers
keep previews by default. The worker and vendored libraries are unchanged.
The published SVG continues to come from emitted program moves.

MEASURED: three sequential unprofiled base runs had a 21.183 s median; the
candidate median was 4.102 s (all three under 4.25 s). Every published byte,
including G-code, SVG and complete result JSON, matched the base; no timing
fields needed exclusion. Absolute timings depend on host load.

`engine/test/pocket-performance.test.js` generates a rounded plate with nine
holes (2,592 vertices). Its publishing regression counts the named mesh site:
16 calls at base, zero with headless publishing. It also compares complete
cutting lines and G-code between preview modes for pockets, inside/outside
profiles, tabs, translated geometry and successive requests. Existing adapter
preview behavior and geometry checks remain covered by the engine suite.

## CB-ENGINE-ADMIT-INDEX: admission edge bounds

TRACED (`engine/src/design.js`, `boxIndex`, `queryBoxes`): one inclusive
2-D range index now supplies all charged candidates: self edge pairs,
cross-contour edge pairs, whole-contour pairs, closed-contour nesting point
queries and nesting rays. Entries are sorted by minimum X; balanced subtrees
carry both X and Y bounds and have at most eight entries per leaf. Every
query rejects disjoint bounds before charging or invoking a callback. Bounds
include zero-width edges, shared endpoints and collinear contacts. Trees are
built lazily and cached only within the admission invocation.

The prior X-only self sweep and exhaustive contour/nesting candidate loops
charged spatially disjoint art and could refuse thousands of separate islands
or an open hatch. The same tree now screens each of those roads in both axes.
Nesting rays use an inclusive horizontal ray box and retain the original exact
integer crossing predicate. Adjacency is determined by original edge indices;
shared endpoints still use the original retrace test. Contour candidates are
sorted back into original (i, j) order before contact checks and reporting,
with each contour's orientation check in its original position.

TRACED (`admissionWork`, `withAdmissionWork`): the ceiling remains
**50,000,000 units per layer**, with a separate budget for the blank outline's
self-verification. A successful whole-index bounds test, each overlapping
subtree visited and each overlapping entry returned cost one unit. A query
may therefore charge both the whole-index bounds test and its root subtree.
No disjoint node or entry, index construction, sorting or separate exhaustive
candidate scan consumes this density budget. The internal `pairs` diagnostic
counts entry hits, including contour and nesting candidates. Truly overlapping
boxes can still exhaust the ceiling. Exhaustion reports `geometry-too-dense`
with its existing message and layer id where applicable, returns no document
and allows later layers to retain their independent checks. Parsing, rounding,
sorting and blank containment remain input-dependent; this is not a
wall-clock deadline or a bound on every operation.

MEASURED: after the parent's pair indexing, decimal reparsing dominated
ordinary blank containment. The parent's cached exact rectangle/circle units
remain unchanged: constant dimensions and tolerance are converted once at a
scale including the 0.0001 mm point grid. Coordinates outside +/-1e9 mm retain
the original decimal conversion because grid and `toString` spellings can
differ. The frozen oracle tests retain this large-coordinate coverage.

TRACED (`engine/test/admission-index.test.js`): complete documents and every
check field are compared against `engine/test/support/admission-base.cjs`,
the unchanged frozen d1d70a9 reader. Tests include all design fixtures,
synthetic contact/retrace/nesting/orientation cases, generated differential
inputs, exact ray queries and dense synthetic Ava art. The sparse regression
compares 5,800 pocket islands, 10,001 engraved islands and a 10,200-rung open
hatch against the oracle, requiring admission and fewer than 32 work units
per edge. All three refused at 47689fa. A spatially reversed multi-leaf case
pins overlap/orientation report order. Real 50M exhaustion tests cover both
the adversarial layer and blank-outline roads, later checks and subsequent
reads. No oracle, golden, public interface, predicate or ceiling was changed.
Private art and timing evidence remain outside the repository. Pending the
driver's verification.

## CB-ENGINE-V-INDEX: V distance, winding and clearance queries

MEASURED on VM 913: the 11,758-point private probe spent 128.590 s in the
instrumented base V stage. It performed 2,551,983,048 exact edge-distance
evaluations, 333,341,682 winding edge visits and 669,738,427 containment edge
visits. The indexed trial took 17.540 s, with 14,047,580 distance evaluations,
6,209,264 winding visits and 4,112,005 containment visits. Its 273 lines /
170,887 points and every published G-code, preview SVG and complete result
JSON byte matched 0eeacc8. Counts include instrumentation overhead; this is
one observation per version, not a timing guarantee for other art or hosts.
Private inputs, output digests and capped large-input trials stay in the run
directory, outside this public repository.

TRACED (`engine/src/vcarve.js:198`, `:216`, `:226`):
balanced bounding-box trees enclose complete closed edges, with at most twelve
edges per leaf. Nearest queries visit the closer subtree first and reject a
subtree only when the L-infinity distance to its enclosing box exceeds the
current exact Euclidean minimum, plus arithmetic slack. Winding and parity
queries visit only a widened horizontal ray; their original signed-crossing
and directed-interpolation predicates decide all remaining edges. Component
validation and stripping share their own trees. Polygon trees last for one V
job; no cache survives a call or assumes caller geometry stays immutable.

TRACED (`engine/src/vcarve.js:270`, `:286`): the existing expanded move box now
queries the tree before testing individual edge boxes. A further support-plane
bound can settle a nearby edge without its 48-step search. For a normal n,
the support value is max(n dot u, n dot v); every point on edge uv is behind
that plane. Signed distance from either cutter centre to the plane, minus
its cone radius, is therefore a lower bound on clearance. This quantity is
affine along a move, so its endpoint minimum bounds the entire segment. The
prune requires the original clearance threshold plus more than the existing
ternary solver's Lipschitz interval error and arithmetic slack. Vanishing
normals retain the exact search. Uncertain edges keep the original equations,
endpoint capping, 48 iterations, error term, subdivision and tolerance.

The bundle, numerical-instability handling, cleanup, writer rounding, global
floor erosion and all floor/coverage checks are unchanged. Large jobs can
still spend substantial time in offsets and final coverage; those are the
separate proposed unit 7 and are not bypassed here.

TRACED (`engine/test/vcarve-index.test.js:34`): the synthetic Ava regression
requires fewer than 10,000 exact distances for 128 nearest queries on a
4,096-edge outline; the base fails at 524,288. Tests inspect each observed
nearest-tree prune, each ray rejection, tree clearance rejections, and
support-plane prunes against exhaustive original predicates. Cases include
cones at the clearance margin, sloped moves, long thin edges, coincident
points, near-degenerate edges, nested rings, multiple angles, tips and both
rounding reserves.

TRACED (`engine/test/vcarve-index-parity.test.js:51`, `:129`, `:144`): the frozen
`engine/test/support/vcarve-base.cjs` retains the complete 0eeacc8 V kernel,
with only relative dependency paths relocated. Every V fixture layer is
compared directly, including exact refusal messages and witnesses. Original
fixture jobs, geometry-only V fixtures and a deterministic generated set also
compare complete published files without removing result fields. The PERF3
exhaustive seam now uses that frozen kernel, so it disables both the old edge
box broad phase and the new tree/support prunes. PERF4 remains in the gate.
Pending the driver's verification.

## CB-ENGINE-FLOOR-INDEX: empty floors and the final coverage proof

After the V queries were indexed, two whole-face steps dominated large art.
The floor erosion offset every ring together, although narrow strokes leave
no floor at the full depth: every ring grows a raw curve one cone radius long,
those curves cross each other all over the face, and the clipper sorts every
crossing only to return nothing. The coverage proof then put the final
segments of the whole face into a cell map once per component group, and
measured every segment at each boundary point that its cell did not cover.

### The empty-floor certificate

TRACED (`engine/src/vcarve.js`, `floorProvedEmpty`). The stock offset is
skipped only when every group (an outer with its holes) is proved empty alone.

1. For an inward offset, ClipperOffset builds one raw closed curve per ring and
   keeps the points where the curves wind at least once in total
   (`lib/clipperjs/clipper_unminified.js`, `Execute`, `DoOffset`). It never
   merges the regions first.
2. A raw curve is its own ring minus the boundary of one strip per edge and one
   fan per reflex corner, each `r` long on the filled side. At any point the
   winding is `w - N(r)`: the ring's own winding minus the number of strips and
   fans that cover the point. Nearly straight corners that Clipper drops are
   dropped at every radius, so they change the ring, not this identity.
3. Strips and fans only grow with `r`. Hence a group whose winding is nowhere
   positive at a smaller radius stays that way at the full radius.
4. The total is the sum over groups. If no group is positive anywhere, the sum
   is not positive anywhere, and the stock result is empty.

Touching and abutting regions. The erosion of a union is not the union of
erosions: two abutting strokes merged into one could hold a cutter that
neither holds alone. The certificate does not claim otherwise. The stock code
erodes from every ring, including a shared edge or a shared point, and never
from the merged outline. The certificate predicts that stock result. Step 4
adds windings, so it holds for groups that touch, abut, nest or even overlap.
If the floor step ever merges regions before eroding, this certificate is no
longer valid and must go.

The proof radius is at least 0.001 mm (ten writer units) below the floor
radius. That exceeds the sum of what is not exact in steps 2 and 3: vertex
rounding at both radii (0.71 each), arc chords (at most 2.3, for a last chord
of one and a half steps) and sweep-line rounding (one unit for each side).
Clipper's sweep itself is integer code without a formal proof, so the bound is
also tested against it. Anything else keeps the stock offset unchanged:
a group that is not empty at the proof radius, a ring outside every group, a
non-positive outer, a radius near the margin, or a hole as high as its outer
(Clipper reverses all rings when the highest one is not positive).

The trial radius. An offset costs more as the radius passes the stroke width,
because more raw curves cross. Each group is therefore first tried 0.01 mm
above its largest medial radius. Step 3 makes any smaller empty radius
sufficient, so a wrong medial radius costs time and never correctness. If the
trial is not empty the group is tried at the proof radius. A group whose
medial radius clearly passes the floor radius goes to the stock offset at once.

### The coverage index

TRACED (`engine/src/vcarve.js`, `coneTree`, `nearestCone`). One tree holds the
final below-surface segments and serves every group. A node stores the box of
its complete segments and their largest cone radius. Every value the narrow
phase can return is `distance to a centre on the segment - radius there`, so
it is at least `distance to the box - largest radius`, and for one segment at
least `distance to the segment - largest radius`. A node or segment is skipped
only when that bound exceeds the smallest value measured so far, plus slack for
arithmetic. The minimum is therefore the exhaustive one, bit for bit.

The 40-step ternary search, the interval subdivision, the 0.02 mm limit and
the worst-witness rule are unchanged. The old proof already measured every
segment before it reported a gap, and its cell map could omit only segments
farther than the limit, so both the decision and the witness are the same.
The per-component check of a repaired graph uses the same search with its own
tree.

### Evidence

MEASURED on private inputs of 72,612 and 44,894 points: the floor stage takes
1.7 s and 1.5 s and stays empty, against 96.4 s and 53.6 s for the stock
offset alone. Both faces then reach the same coverage refusal and witness as
the earlier indexed probe. A 140,111-point face that had no verdict by 900 s
is refused in 484 s: floor 8.1 s, coverage proof 120 s. A refusal is a legitimate answer: this work makes
it arrive, and does not weaken it. One observation each on a shared host.

`engine/test/support/vcarve-floor-base.cjs` freezes the 5d858fa floor and
coverage code. `engine/test/vcarve-floor-index.test.js` checks the certificate
against it on generated widths around twice the radius (bars, frames, islands,
touching, abutting and overlapping regions), decisions and witnesses on
adversarial cones and every distinct fixture V layer, and each prune against
the measured value. Two count bounds fail at 5d858fa: rings offset together
for an empty floor, and cone evaluations per uncovered point.
Pending the driver's verification.

## Retry of V groups that fail coverage

TRACED (`engine/src/vcarve.js`, `planRetry`, `carveComponents`). The bundle
samples each contour edge as one site. On long or strongly reduced edges its
graph can stop short of the boundary, and the final coverage proof then
refuses. Only after that refusal:

1. Every refused group is rebuilt once. Its edges are split so that no two
   sites are more than 0.1 mm apart, rounded to the 0.0001 mm writer grid.
2. Clearance is computed for the new lines, and the complete final proof runs
   again over every group. Its 0.02 mm limit, interval rule and witnesses are
   unchanged. Clearance, floor and proof use the original contours, so a split
   site can never excuse a cut outside them or a strip left uncut.
3. The job publishes only if that proof passes. If it does not, or the finer
   graph is refused by name, the caller gets the first refusal and witness.

The bound is one round, at most 64 refused groups and at most 20,000 sites over
those groups. A refused group that gains no site also ends the retry. The site
limit is the cost limit: the bundle's time grows faster than its site count
(MEASURED: 3,038 sites 3.4 s, 9,539 sites 21 s, 60,394 sites 588 s).

A job whose first proof passes, or that never needs the proof, runs the code it
ran before and carries no extra field. A retried answer adds `coverageRetry`:
the rebuilt groups and the final proof's worst gap. The floor depends only on
the contours and each line is cleared alone, so the floor and the lines of the
kept groups are reused.

### Evidence

MEASURED on private inputs, one observation each on a shared host. A 72,612
point face refused at 7f10092 (0.049957 mm) passes after rebuilding 4 of its
337 groups; the 140,111 point version of the same face passes with the same 4
groups. A 44,894 point face is still refused at 0.077113 mm: 34 groups fail and
one of them alone needs 60,394 sites.

Limits. The retry is not a general repair. When the split sites make the bundle
return an invalid graph, `componentVCarve` cleans the group, which removes the
nearly collinear split sites again and restores the uncovered graph. Success is
therefore not monotonic in the spacing. The proof decides every time.

`engine/test/vcarve-coverage-retry.test.js` covers one synthetic contour that is
refused at 7f10092 and passes, one that stays refused with the original answer,
each bound, and the reuse against a complete recomputation. The fixture
`ava-review-coverage.json` was refused at 7f10092 and now publishes; its first
attempt still equals the frozen answer in `vcarve-index-parity.test.js`.
Pending the driver's verification.
