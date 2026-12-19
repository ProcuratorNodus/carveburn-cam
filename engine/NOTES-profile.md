# Machine profile and tools (CB-J1a)

This unit is pending the driver's verification. The engine is based on
OpenBuilds CAM and licensed under AGPL-3.0.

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
  3-second spin-up. The sender example uses a ±60 mm jig window, 3–15 mm
  clearance and maximum feeds of 2500 XY and 750 Z. The tool examples retain
  the two flat tools in descending diameter order.
- MEASURED `engine/test/profile.test.js` had 14 failing tests with only
  unimplemented interfaces, followed by 14 passing tests with the loaders
  and matcher implemented.

CB-J1b will add `checkProgram` at the marked location in
`engine/src/profile.js:125` after CB-E3. The program-check tests and the
writer parity-program checks from Task 7 step 4 belong to that unit.
