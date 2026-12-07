# Rubik's Cube solver

A dependency-free Rubik's Cube solver in a single TypeScript file (`main.ts`),
written for make.fun's "Build the best Rubik's Cube solver" bounty
(program/v1 harness).

## Interface

The grader runs `node main.ts` (Node 22, type-stripping) with three
environment variables set:

- `MAKEFUN_BOT_DIR` — this repository, mounted read-only
- `MAKEFUN_INPUT_DIR` — one directory per instance, each holding `cube.txt`:
  a 54-letter facelet string in Kociemba's order (faces U, R, F, D, L, B,
  nine facelets each, row-major)
- `MAKEFUN_OUTPUT_DIR` — the program creates `<id>/solution.txt` per instance:
  whitespace-separated moves in the half-turn metric (`U`, `U2`, `U'`, …)

The whole set of 10 instances is solved in one run (60 s wall clock, 1 CPU,
512 MB). The search is budgeted by node counts, never by the clock, so two
runs on the same input produce byte-identical output.

## Method

Kociemba's two-phase algorithm, implemented from scratch:

- **Cubie model** — corner/edge permutations and orientations; all move
  tables are derived from the six quarter turns at startup, so the
  repository ships no data files.
- **Coordinates** — phase 1: twist (2187), flip (2048), slice (495);
  phase 2: corner permutation (40320), U/D edge permutation (40320),
  slice permutation (24).
- **Pruning tables** — exact breadth-first distances for (twist, slice),
  (flip, slice), (corner permutation, slice permutation) and (U/D edge
  permutation, slice permutation), built at startup in about two seconds.
- **Search** — phase 1 is an IDA* bounded by its own length; whenever a
  prefix reaches the phase-2 subgroup, phase 2 finishes it within the
  remaining total length (itself an IDA* with heuristic-ordered children).
  A first solution (total ≤ 24) is then improved one move at a time; each
  improvement round has a node sub-budget, so an expensive optimality
  proof can never starve the set. Move sequences use axis-canonical
  ordering (no face twice in a row, opposite faces in a fixed order), and
  the seam between the phases is merged.
- **Three frames** — the whole search runs in three rotated frames of the
  cube (the phase-1 subgroup axis taken as U/D, R/L and F/B in turn) under
  one shared per-cube node budget: phase A in every frame, then phase-B
  improvement in order of increasing phase-A length. The shortest solution
  wins and is mapped back into the original frame.

On the kit's practice set the solver averages 19.2 moves per cube and
scores 649,939 of 1,000,000 against the house baseline's 585,405
(see `TESTING.md` for the full results).

## Running locally

```sh
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<output> node main.ts
```

No build step and no dependencies: Node 22 runs the TypeScript directly.

## License

MIT — see `LICENSE`.
