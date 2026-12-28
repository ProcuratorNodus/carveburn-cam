# Machine profile and tools (CB-J1a)

This unit is pending the driver's verification. The engine is based on
OpenBuilds CAM and licensed under AGPL-3.0.

## Per-file recipe spindle speed (CB-SPINDLE-RPM)

TRACED `engine/src/profile.js:123`: `spindle.mode: "recipe"` selects each
file's bit/material recipe RPM. It requires positive finite `minRpm` and
`maxRpm`, with `minRpm <= maxRpm`. Optional `spinUpSec` has the same finite,
non-negative rule as fixed `program` mode (negative zero is refused).
For example, this is a **synthetic** spindle configuration, not a machine
profile or recommendation:

```json
{ "mode": "recipe", "minRpm": 8000, "maxRpm": 21000, "spinUpSec": 2 }
```

TRACED `engine/src/job.js:1376`: every selected bit's
`materials[blank.material].rpm` must be positive, finite and within that
inclusive range. This includes internally generated flat-floor jobs and
form tools. Missing or out-of-range RPM refuses the whole publication with
`tool-recipe-incomplete`; range errors name the bit and requested RPM.
There is no fallback to `spindle.rpm` and no clamping. Unselected ordinary
recipes do not acquire a new RPM requirement. Fixed `program` mode retains
its existing form-tool recipe equality check.

TRACED `engine/src/job.js:1428`: each scheduled file starts with
`M3 S<recipe rpm>` and, when configured, `G4 P<spinUpSec>`, before its first
cut. It still stops with `M5` before the profile's end snippet. The post's
start snippet precedes the generated spindle block. Each recipe-mode
`result.files[]` entry adds numeric `rpm`, the same value used to assemble
and check that file. Existing `sender` and fixed `program` modes retain
their prior result shape and G-code bytes.

TRACED `engine/src/profile.js:249`: callers checking a recipe-mode file
must supply its independent planned speed as
`checkProgram(text, profile, { minZ, rpm })`; the existing optional `tool`
bound still applies. Missing, non-finite, non-positive or out-of-range
planned RPM refuses. Every moving G1 block, including modal moves, requires
the spindle running at exactly that file's planned RPM. A different RPM
inside the machine range still refuses. Legacy calls need no new argument.
The checker does not infer the plan from an S word in the file.

MEASURED at base `2acfe67` with the new `spindle-rpm.test.js`: 43 tests
failed because recipe mode and its planned-RPM check were absent; both
legacy golden comparisons passed. The tests also cover inclusive range
edges, whole-job refusal, form tools, persisted result RPM, wrong-speed,
missing-M3 and premature-M5 mutants. Work remains pending the driver's
verification; no machine or sender was contacted.

MEASURED after implementation: all 122 tests in `spindle-rpm.test.js`,
`profile.test.js` and `cli.test.js` passed, including both legacy byte
comparisons. The run directory's EVIDENCE.md records commands and logs.

To verify from the repository root, run the focused tests with
`node --test --test-concurrency=2 engine/test/spindle-rpm.test.js engine/test/profile.test.js engine/test/cli.test.js`,
then the engine gate with `npm test --prefix engine -- --test-concurrency=2`.

## Start spot inside the work area (CB-ENGINE-WORK-AREA)

The profile has no `jig`: one that does is refused ("jig was replaced by
startSpotMm"). `workMm.x` and `workMm.y` are the travel and must be positive.
`startSpotMm: [x, y]` is optional: the usual place of the part's front-left,
measured from the front-left end of travel and inside it. To find it, jog to the
front-left end of travel and zero X and Y, jog to the usual spot, and read the
work position. It is not needed to verify a profile.

`checkProgram(text, profile, { minZ, clearance, tool, footprint })` grows the caller's
`footprint` object (`minX`, `maxX`, `minY`, `maxY`, in program coordinates) by
every move's two ends, rapids included; a move below stock top is widened by the
cutter radius at its deepest end. It no longer refuses any X or Y by itself. A
job passes one object for all its files, because one zero serves them all, and
`placeFootprint(footprint, profile)` judges it: a span over the travel refuses
`outside-work-area`, naming the axis and the overshoot. Because zero is where the
first lift happens, X0 Y0 is always part of the footprint.

A published `result.json` (and the CLI's printed line) has a top-level
`placement`: `footprintMm`, `startRangeMm` (`x: [-minX, workMm.x - maxX]`, `y`
the same) and, when the profile has `startSpotMm`, `startSpotFits`. A refused
job has no `placement`. Program bytes do not depend on any of this.

The footprint is added up in decimal (each number's shortest written form, which
names that double exactly), not in binary, and nothing has a tolerance. The
edges stay exact decimal strings (`footprint.minX` and so on) until the fit is
decided; refusal and `startSpotFits` use them. Published numbers never overstate
the room: the footprint and a refusal's span and overshoot are rounded out to 4
decimals (an overshoot is never 0), and a start range is rounded in (low end up,
high end down). When no 4-decimal value lies inside an axis's range, that axis
gets the nearest doubles inside it. A range narrower than the spacing of doubles
holds none: no start can be stated, so the job is refused `outside-work-area`
with the exact range in its message (CB-ENGINE-WORK-AREA-FF run 3). `startSpotFits` can be true for a spot less than 0.0001 mm outside the
published range: it is still inside the true one.

## Safe Z per job (CB-ENGINE-SAFE-Z)

`clearanceMm` is `{ aboveStockMm, ceilingAboveSpoilboardMm }`, both positive.
Program Z0 is the stock top. Rapids move `aboveStockMm` above it (a form tool
moves at its recipe clearance when that is higher), and no move goes higher than
`ceilingAboveSpoilboardMm` over the spoilboard. For a board `t` mm thick
(`blank.thicknessMm`), the job's pair above the stock top is
`min = aboveStockMm` and `max = ceilingAboveSpoilboardMm - t`. When `max` is
below `min` the job refuses `stock-over-safe-z`, naming the thickness and the
thickest board the profile allows; `max = min` publishes. The ceiling assumes the
board lies on the spoilboard: a spacer or fixture under it is not counted.

Nothing is rounded before a decision (CB-ENGINE-SAFE-Z-FF). Like the work area,
each number stands for its shortest decimal form and `ceilingAboveSpoilboardMm - t`
is subtracted exactly; `max` is the largest double at or under it, which accepts
and refuses the same heights. The refusal's "at most" figure is rounded down to
4 decimals. The channel, roundover and release writers state 4 decimals, so they
round the minimum up.

The old `{ min, max }` shape is refused by name. `jobClearance(profile, t)`
gives the pair, and `checkProgram` takes it as `clearance`: without it every
program is refused.

## Verification and provenance (CB-S1E)

TRACED `engine/src/profile.js`: profiles require `verified` (boolean) and
`owner` (string: `carveburn` today, a maker id later). Optional `sources`
maps field paths such as `workMm.x` to `{ "url": "…", "date": "2026-12-21" }`
or `{ "measured": "on the machine", "date": "2026-12-21" }`. Measurement
notes may also identify owner reports or synthetic fixtures. Sources are
provenance only; loading never fetches a URL or contacts a machine.

TRACED `engine/src/job.js`: a complete unverified profile runs the ordinary
checks, then gains the error `profile-unverified`. No program is written.
Verified profiles retain the existing result shape and program bytes.
Only mark a profile verified after its limits and setup are confirmed on
the machine; neither an internet citation nor an owner id verifies it.

TRACED `engine/profiles/`: the LongMill file holds approximate published
cutting travel and cutting maxima with dated Sienci citations; the FoxAlien
reference holds the owner's 15-inch XY report. Both remain unverified.
Unknown settings, including the clearance, breakthrough and custom
post, remain `TODO-from-gSender`. The existing loader refuses these files
until those settings are supplied. Runs report both that refusal and
`profile-unverified`; these files can be inspected as JSON for comparison.
Allowing incomplete profiles to load requires a separate contract decision.

- TRACED `engine/src/profile.js:41-84` implements the Task 7 machine profile
  loader. Both controller kinds and spindle modes are supported. Program mode
  requires RPM and accepts optional spin-up seconds. The custom post retains
  its start, end and extra words verbatim.
- TRACED `engine/src/profile.js:29-39,43` detects TODO-from-gSender anywhere
  in the parsed profile, including nested strings and keys, and names the
  field. The loader also checks required fields, finite numbers, field types
  and the canonical start words.
- TRACED `engine/src/profile.js:86-123` validates the tool library and its
  material recipes, including stepover in (0, 1]. Matching uses exact
  diameter and angle, inclusive diameter limits, the material's own recipe
  entry and file order.
- TRACED `engine/test/fixtures/profile-test.json`,
  `profile-program-test.json` and `tools-test.json` in the same directory
  contain synthetic examples. The program example uses RPM 18000 and a
  3-second spin-up. The sender example uses 200 x 200 mm of travel, 3–15 mm
  clearance and maximum feeds of 2500 XY and 750 Z. The tool examples retain
  the two flat tools in descending diameter order.
- MEASURED `engine/test/profile.test.js` had 14 failing tests with only
  unimplemented interfaces, followed by 14 passing tests with the loaders
  and matcher implemented.

## Full program checks (CB-J1b)

- TRACED `engine/src/profile.js`: a minus sign on a G4 P token is refused before rounding can hide it; program-mode `spindle.spinUpSec` also refuses negative zero (CB-N1-FF).
- TRACED `engine/src/profile.js:84,216`: G4 requires exactly one finite, non-negative P and no other words; optional `spindle.spinUpSec` must also be non-negative (CB-N1).
- TRACED `engine/src/profile.js:125-252` implements `checkProgram` over the
  assembled lines, including custom start and end snippets. Its initial
  logical position is (0, 0, 0) in the program's coordinate frame and it requires
  an initial Z-only lift. Actual start position, work zero and clearance
  require the human checks in Task 10.
- MEASURED `engine/test/profile.test.js` passed all 35 tests (14 existing,
  21 new). The initial RED was `checkProgram is not a function` for all 21
  new tests. Coverage includes compact lowercase words, both comment forms,
  modal motion and feed, both endpoints, clearance, spindle mode and custom
  post words, with line-numbered refusals.

### Task 7 step 4, writer parity programs

MEASURED at base `df50817` with CB-J1b's check in the worktree. The square
and tab-circle cases from `engine/test/gcode.test.js` were run on the real
worker, the resulting bodies matched the original writer, and
`assembleProgram` was called with the parity post (including its `M5` end
snippet). All eight assembled programs were refused with the synthetic
sender profile. Depth bounds were -3 mm for the square and -6 mm for the
circle, matching their programmed depths. Line numbers below are one-based
in the assembled file, inclusive ranges, and `/2` means every second line.

| Case | hasSpindle | sNewline | Refused S lines | Refused M3 line | Refused M5 line |
| --- | --- | --- | --- | --- | --- |
| Square | false | false | 13–36, 38–61, 63–86 | | 90 |
| Square | false | true | 13–59/2, 62–108/2, 111–157/2 | | 162 |
| Square | true | false | 7, 15–38, 40–63, 65–88 | 7 | 92 |
| Square | true | true | 7, 15–61/2, 64–110/2, 113–159/2 | 7 | 164 |
| Tab circle | false | false | 13–192, 194–373, 375–554 | | 558 |
| Tab circle | false | true | 13–371/2, 374–732/2, 735–1093/2 | | 1098 |
| Tab circle | true | false | 7, 15–194, 196–375, 377–556 | 7 | 560 |
| Tab circle | true | true | 7, 15–373/2, 376–734/2, 737–1095/2 | 7 | 1100 |

With `hasSpindle: false`, both output forms emit `S250`. With
`hasSpindle: true`, line 7 starts the spindle at `S12000` and adds repeated
`S12000` inline or `S250` on separate lines. Line 8 in each true case is the
fixed `G4 P8` dwell. The synthetic profile explicitly lists `G4`, so its
parameter `P` and that dwell pass the word check. CB-J3's spindle mapping
must eliminate the writer's spindle and power words in sender mode,
including the parity end snippet's `M5`, and emit the profile's configured
RPM and optional spin-up dwell in program mode. The writer remains at parity.

MEASURED additional `gcode.test.js` cases on the same profile:

- Assembly-only base post refuses `M5` at line 10. Empty snippets lack G90
  at motion lines 4 and 6.
- Drill refuses `M3` at line 7, S at 7, 15–16, 18–19, 21–22 and `M5` at 26.
  Its fixed dwell is at 8. The laser case (outside phase 1) refuses S at
  14–18, 30–34, 46–50, `M5` at 54 and Z below its zero-depth bound at
  13–18, 20, 29–34, 36, 45–50, 52.
- Both custom-post forms refuse unlisted Q at 13–59/2, 62–108/2, 111–157/2
  and `M5` at 162. Leading-zero `G00`/`G01` are understood.
- Both default-speed/post forms refuse `M3` at 5, S at 5, 13–36, 38–61,
  63–86, and motion without G90 at 8–9, 11–86, 88. Their fixed dwell is at 6.

The run directory's `check-parity.cjs` reproduces these diagnostics and
`parity.log` lists every refused line. Task 2's tab defect is still a separate
finding about the worker at this base.

## Clearance writer precision (CB-ENGINE-WRITER-PRECISION)

TRACED `engine/src/job.js`: the channel, release and roundover bodies use
`writtenAbove` on their entire required clearance. For roundover this is the
larger of the profile minimum and the recipe clearance, so 12.70004 mm writes
Z12.7001. Before constructing these bodies, a rounded height over the exact
job ceiling refuses `program-unsafe`, naming the required minimum, job ceiling
and the 4-decimal grid (0.0001 mm). Publication remains atomic: a refused job
writes only its result, with no programs or preview. A recipe already above
the ceiling retains `tool-recipe-incomplete` at admission.

The adapted parity writer preserves extra decimal places in clearance words;
it already states the required height directly and remains checked against
the exact ceiling. Its published bytes and its exact non-grid fit behavior
are preserved. MEASURED coverage and golden comparisons are recorded in the
run's EVIDENCE.md. Pending the driver's verification.
