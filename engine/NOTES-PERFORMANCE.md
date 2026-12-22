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
