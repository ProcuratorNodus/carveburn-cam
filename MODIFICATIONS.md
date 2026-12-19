# Changes to OpenBuilds CAM

The AGPL (section 5a) asks a modified version to say that it was modified, and when. This file lists every
change we made to OpenBuilds' own files. The base is OpenBuilds CAM upstream commit `7369478` (2025-03-04).
The git history holds the details of each change.

## Changed or removed

| Date | File | Change |
|---|---|---|
| 2026-12-18 | `workers/toolpath/worker/toolpathworker.js` | Fixes found while running the worker headless: pocket clearance and coverage, holding tabs, and offsets of profiles with holes. Each is described, with its measurements, in `engine/NOTES.md` ("Changes to OpenBuilds code") and `engine/NOTES-geom.md` |
| 2026-12-19 | `js/basic-cad-text.js` | OpenBuilds' own Google Fonts API key removed. The browser text tool reads `GOOGLE_FONTS_API_KEY` (empty until you set your own key), and the font list refuses with an error while it is empty |
| 2026-12-19 | `CNAME` | Removed. It named OpenBuilds' own site, cam.openbuilds.com |
| 2026-12-19 | `README.md` | Moved to `README-OPENBUILDS.md`, unchanged; a new `README.md` describes this fork |

## Added

| Date | Path | What |
|---|---|---|
| 2026-12-16 to 2026-12-18 | `engine/` | The headless engine: the design-document reader, machine profiles and tools, the job runner, the G-code writer and program checks, the command line, tests and notes |
