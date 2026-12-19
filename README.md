# carveburn-cam

From the creators of [Procurator Nodus](https://procuratornodus.com).

A headless CAM engine for woodworking, built on a fork of
[OpenBuilds CAM](https://github.com/OpenBuilds/OpenBuilds-CAM). It reads a design document (JSON), plans
toolpaths with OpenBuilds CAM's own toolpath worker run in Node, and writes G-code that is checked against a
named machine profile.

It is maintained by Joel E. Mason for carveburn, a small woodworking business. It is work in progress, not a
product.

**Based on OpenBuilds CAM by OpenBuilds.** This fork is not affiliated with or endorsed by OpenBuilds.
"OpenBuilds" is their name and brand. Their original README is kept as
[README-OPENBUILDS.md](README-OPENBUILDS.md).

## What is OpenBuilds' code and what is ours

| Path | Whose | Notes |
|---|---|---|
| Everything outside `engine/` | OpenBuilds CAM, upstream commit `7369478` (2025-03-04) | Unchanged, except the files listed in [MODIFICATIONS.md](MODIFICATIONS.md) |
| `engine/` | Ours, added in December 2026 | The headless engine, its command line, tests and working notes |
| `README.md`, `MODIFICATIONS.md` | Ours | This page and the list of changes |

The branches keep the same split:

- `master` is OpenBuilds CAM exactly as published upstream.
- `main` is our line.
- `git diff 7369478 main -- . ':!engine'` shows every change we made to OpenBuilds' files.

## Licence

GNU Affero General Public License, version 3 ([LICENSE](LICENSE)), the same licence as OpenBuilds CAM. It covers
our code in `engine/` as well. If you run a modified version of this program for users over a network, the AGPL
requires you to offer those users its source.

This repository sits in the Procurator Nodus organisation on GitHub, but it is a separate program with its own
licence and is not part of Procurator Nodus.

## The engine

Node 22 or later. See [engine/README.md](engine/README.md). Run the tests with `node --test` inside `engine/`.

The engine never starts a machine and never sends a file to one. A person checks each program, opens it in
their own sender and starts the machine themselves. Like the rest of this program, it comes with no warranty
(LICENSE, sections 15 and 16).

`engine/NOTES*.md` are working notes. Codes in them such as `CB-J4a` or `R-05` name our internal work items
and review findings.

## Contributions

This fork does not take pull requests. Problems in OpenBuilds CAM itself belong upstream, with OpenBuilds.
