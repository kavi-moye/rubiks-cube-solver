# Testing

All tests were run locally (Node v24, Linux VM, 1.5 shared vCPUs) against the
official kit for `rubiks-cube-solver-01-run-20261206`: solutions were scored
with the kit's own checker (`program/scorer/checker/check.mjs`, the cubie
model ported from cubejs), which replays the moves and applies the official
scoring rule — solved in `m` moves against par `p` earns
`200 + 800 * min(1, p/m)^2` points; the entry score is
`1000 * mean(points)` over the 10 instances.

## Practice set (kit's `practice/input`, pars from the reference manifest)

| instance | par | baseline moves | baseline pts | this solver moves | this solver pts |
|----------|-----|---------------|--------------|-------------------|-----------------|
| i001 | 16 | 22 | 623.1 | 21 | 664.4 |
| i002 | 14 | 22 | 524.0 | 20 | 592.0 |
| i003 | 15 | 22 | 571.9 | 20 | 650.0 |
| i004 | 14 | 22 | 524.0 | 21 | 555.6 |
| i005 | 16 | 20 | 712.0 | 19 | 767.3 |
| i006 | 14 | 22 | 524.0 | 20 | 592.0 |
| i007 | 16 | 22 | 623.1 | 21 | 664.4 |
| i008 | 15 | 22 | 571.9 | 18 | 755.6 |
| i009 | 15 | 22 | 571.9 | 20 | 650.0 |
| i010 | 15 | 21 | 608.2 | 21 | 608.2 |
| **score** | | | **585,405** | avg 20.1 moves | **649,939** |

The baseline is the kit's house two-phase solver (`baselines/two-phase/`),
the score an entry must beat to earn a reward. This solver beats it by
about 11% on the practice set. Full run wall time: ~8.0 s locally
(table construction ~2 s + solving), against the 60 s grading limit.

## Random sets (robustness)

Five extra sets of 10 cubes each, generated with the same rules as the
official generator (scramble length 16–18 face turns, never the same face
twice in a row, opposite faces only in U D / R L / F B order, par = L − 2),
using the kit's own cube model for facelets:

| set | this solver | baseline (same set) |
|-----|-------------|---------------------|
| 1 | 616,642 | 572,238 |
| 2 | 657,628 | — |
| 3 | 712,229 | 577,355 |
| 4 | 706,074 | — |
| 5 | 659,601 | — |

Every instance in every set was answered with a valid solving string
(50/50 across the random sets, 10/10 on the practice set). Per-set wall
time stayed at ~8 s.

## Determinism

The grading harness runs the program twice and requires byte-identical
output. The search is budgeted by node counts and never reads the clock,
uses no randomness and iterates instances in sorted order. Verified: two
consecutive runs on the practice set produced byte-identical output trees
(`diff -r` clean).

## Edge cases

- An already-solved cube yields an empty (well-formed) solution file.
- A malformed `cube.txt` (not a 54-letter facelet string, wrong centres,
  duplicated cubies) is rejected by the parser and answered with an empty
  solution file for that instance instead of crashing the run.
- Instances are processed independently: one bad instance cannot affect
  the others, and every instance directory gets a `solution.txt`.

## Improvement round (2026-12-07)

Changes versus the first submission: phase-2 children are tried in
heuristic order, and the search runs in three rotated frames (phase-1 axis
U/D, R/L, F/B) sharing one per-cube node budget (60M per cube, 550M per
set; phase A capped at 4M nodes per frame, each improvement round at 20M).
Same official checker, same practice set:

| set | first submission | this version |
|-----|------------------|--------------|
| practice | 649,939 (avg 20.1 moves, ~8 s) | **691,638** (avg 19.2 moves, ~28 s) |
| random seed 20261207 | 628,793 | 705,530 |
| random seed 987654321 | 655,895 | 721,372 |
| random seed 555777 | 700,249 | 722,134 |

Determinism re-verified: two consecutive runs on the practice set produced
byte-identical output trees (`diff -r` clean), as did a repeat run on the
first random set. Every instance in every set was answered with a valid
solving string (10/10 per set). Full-run wall time stayed at ~28 s per set
of 10 against the 60 s grading limit.
