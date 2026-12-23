# Machine profiles

These engine data files are based on OpenBuilds CAM and covered by the
repository's AGPL-3.0 licence. Real maker settings stay outside this public
repository; the reference profiles remain subject to their verification
and TODO checks.

TRACED `engine/src/profile.js:123`: spindle modes are `sender` (sender owns
spindle commands), `program` (fixed `rpm`, optional `spinUpSec`), and
`recipe` (each selected bit/material recipe's `rpm`, required positive
inclusive `minRpm`/`maxRpm`, optional `spinUpSec`). Recipe mode writes
`M3 S<recipe rpm>`, an optional spin-up dwell and a final `M5`; an invalid
recipe speed refuses publication. See [NOTES-profile.md](../NOTES-profile.md)
for the profile fields, per-file result `rpm`, and checker contract.
