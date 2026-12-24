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

TRACED (`engine/src/design.js`, `selfIntersects`, `contoursIntersect`,
`checkContours`): admission previously offered every self and cross-contour
edge pair to the integer contact predicates, even when their boxes were far
apart. Admission now caches edge bounds sorted by minimum X for each path.
The self sweep and cross-contour range tree reject disjoint bounds before
using the original `segmentsIntersect` predicate. Cross-contour queries use
the smaller path and a lazy balanced tree of sorted edge ranges with at most
eight edges per leaf. Subtree bounds skip expired ranges behind long edges,
which a sweep cursor alone cannot skip. Bounds are inclusive: zero-width boxes, shared
endpoints and collinear contacts still reach the exact grid predicates.
Adjacent and closing-edge retraces use the original `onSegment` test, in a
separate linear pass. Whole-path bounds also screen impossible nesting. For
paths longer than 64 edges, lazy inclusive Y buckets (at most 128) select
plausible nesting edges; bucket insertion and visits share the work ceiling.
The remaining ray crossings and signed areas are unchanged. Contour reporting
still follows the original path-pair and orientation order.

MEASURED: after pair indexing, an ordinary admission profile spent over seven
seconds reparsing decimal strings inside `commonUnits` for blank containment.
TRACED (`engine/src/design.js`, `blankRegion`): rectangle/circle containment
now converts the constant blank dimensions and tolerance once at a scale
including the 0.0001 mm point grid. Points reuse their existing integer grid
coordinates; all comparisons remain exact BigInt arithmetic. Coordinates
outside ±1e9 mm retain the original decimal conversion,
because `toFixed`/grid and `toString` can differ there. Differential tests
cover all five origins, decimal/tiny tolerances, corners and that fallback,
including a large fractional Number whose two decimal spellings disagree.

TRACED (`engine/src/design.js`, `admissionWork`, `withAdmissionWork`): long
parallel segments can defeat any bounds index. Each layer has a **50,000,000 work
unit ceiling**, shared by its paths, contacts and nesting. Building an edge
record or Y bucket entry, testing adjacency, visiting an X candidate (even one rejected by Y or
adjacency), building or visiting a range-tree node, advancing a cross-contour traversal, visiting a contour pair or
nesting candidate, and visiting a nesting edge each cost one unit. Sorting,
parsing, rounding and blank containment retain their input-dependent costs;
this is a deterministic geometry-verification bound, not a wall-clock promise.
The blank outline has its own budget for self-verification. Index memory is
local to the invocation. No dependency or document/result field was added.

Exhaustion adds the error **`geometry-too-dense`**, with message
`Geometry is too dense to verify within the admission work limit` and the
layer id where applicable. It returns no document, preserves earlier checks,
and stops that layer's geometry verification; later layers are still checked.
This new refusal is a product limit for d3's review. Below the ceiling, the
index changes no contact, orientation, blank or depth rule.

TRACED (`engine/test/admission-index.test.js`): complete answers are compared
against `engine/test/support/admission-base.cjs`, the frozen d1d70a9 reader
with only dependency paths relocated. The tests cover every design fixture,
the probe's synthetic parity cases, generated and named contact/nesting/open
path cases, and dense synthetic Ava art with a predicate-call bound. A layer
of 6,000 long parallel segments sharing X and Y bounds tests the real ceiling,
layer isolation and recovery on a subsequent read. A long early edge with
thousands of expired short edges tests range pruning. Private art and timing
logs stay outside the public repository. Pending the driver's verification.

MEASURED: the base self check offered 8,382,464 predicate pairs for a generated
4,096-edge ring. The indexed check visits 14,332 edge candidates and offers
zero disjoint boxes to the predicate. The long-early-edge regression verifies
4,098 edges with 73,796 charged visits. The adversarial parallel layer refuses
on attempted visit 50,000,001 (about 4.50 seconds in the targeted run), then
continues checking the later layer and admits an ordinary subsequent read.
