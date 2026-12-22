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
