# Engine notes

The engine is based on OpenBuilds CAM and licensed under AGPL-3.0.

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
