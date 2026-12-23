# Tray clipping performance

The engine keeps the vendored Clipper implementation and its existing tolerances.
Open round offsets are partitioned only at gaps wider than both offset radii
plus integer rounding reserves. Each partition keeps its original input order;
a final union normalizes the disconnected results. Closed offsets retain their
original execution path, including negative-offset frame removal.

Floor conflict checks reject distant emitted cuts using conservative cutter
bounds before constructing swept regions. Nearby comparisons use the original
polygon proof. Fill and web checks reuse unions only for the same immutable
job list and exact depth plane; caches last for one check invocation.

`engine/test/performance.test.js` pins repeated union counts, independent offset
batch sizes, direct Clipper output agreement, and nearby floor collisions.

Validation against 747380c on the synthetic two-bowl tray: 63m25s to 17m31.23s
(3.62x), with Node CPU profiling enabled on both sequential timed runs. All
nine benchmark output files and all 458 output files across the 129-case
corpus are byte-identical by SHA-256; no result fields are excluded. The
corpus retains 109 publishing cases and 20 refusals. The engine gate passes
711 tests (704 existing and seven regression tests), with no skips. Absolute
runtimes depend on host load; the timed engine jobs from this run were isolated
from its other replay/test processes.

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
