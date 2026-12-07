// Rubik's Cube solver for the make.fun "Build the best Rubik's Cube solver" bounty.
//
// Reads every instance under MAKEFUN_INPUT_DIR (default /input): each instance
// directory holds cube.txt, a 54-letter facelet string in Kociemba's order
// (faces U, R, F, D, L, B). For each instance it writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt with a space-separated move string in
// the half-turn metric (U, U2, U', ...) that solves the cube.
//
// Method: a two-phase search (Kociemba's algorithm), implemented from scratch
// with no dependencies, run in three rotated frames of the cube (the phase-1
// subgroup axis taken as U/D, R/L and F/B in turn): each frame is solved
// independently under one shared node budget and the shortest solution wins,
// mapped back into the original frame. All move and pruning tables are
// generated at startup from the cubie model, so the repository ships no data
// files. The search is budgeted by node counts, never by the clock, so two
// runs on the same input produce byte-identical output.
//
// Layout of this file:
//   1. cubie model (corner/edge permutations and orientations)
//   2. facelet string -> cubie cube
//   3. coordinates (twist, flip, slice, permutations) and their move tables
//   4. pruning tables (breadth-first, built at startup)
//   5. the two-phase IDA* search with iterative length improvement
//   6. driver: read instances, solve, write answers

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// 1. Cubie model
//
// Corners are numbered URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB and edges
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR (the notation of the task:
// facelet order U1..U9, R1..R9, F1..F9, D1..D9, L1..L9, B1..B9).
// A move number is face * 3 + power with faces U, R, F, D, L, B in that order
// and power 0 = quarter turn clockwise, 1 = half turn, 2 = quarter turn
// counter-clockwise; every power counts one move (half-turn metric).

const FACE_NAMES = 'URFDLB';

// The six clockwise quarter turns as cubie permutations / orientation deltas.
// Applying a move m to a cube c gives, for every position `to`:
//   cp'[to] = cp[m.cp[to]],  co'[to] = (co[m.cp[to]] + m.co[to]) mod 3
//   ep'[to] = ep[m.ep[to]],  eo'[to] = (eo[m.ep[to]] + m.eo[to]) mod 2
const BASIC = [
  { // U
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // R
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // F
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  { // D
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // L
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // B
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
type BasicMove = (typeof BASIC)[number];

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

/** Returns a * mv (mv one of the six quarter turns), as a new cube. */
function multiply(a: Cubie, mv: BasicMove): Cubie {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    const from = mv.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mv.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + mv.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

/** Applies move number m (0..17) to a cube, returning a new cube. */
function applyMove(a: Cubie, m: number): Cubie {
  const face = BASIC[(m / 3) | 0];
  let out = a;
  for (let k = 0; k <= m % 3; k++) out = multiply(out, face);
  return out;
}

// ---------------------------------------------------------------------------
// 2. Facelet string -> cubie cube
//
// The facelet positions of each cubie, as indices into the 54-letter string.

function faceletIndex(face: string, n: number): number {
  return 9 * FACE_NAMES.indexOf(face) + n - 1;
}

const CORNER_FACELET: number[][] = [
  ['U9', 'R1', 'F3'], ['U7', 'F1', 'L3'], ['U1', 'L1', 'B3'], ['U3', 'B1', 'R3'],
  ['D3', 'F9', 'R7'], ['D1', 'L9', 'F7'], ['D7', 'B9', 'L7'], ['D9', 'R9', 'B7'],
].map((triple) => triple.map((t) => faceletIndex(t[0], Number(t.slice(1)))));

const EDGE_FACELET: number[][] = [
  ['U6', 'R2'], ['U8', 'F2'], ['U4', 'L2'], ['U2', 'B2'],
  ['D6', 'R8'], ['D2', 'F8'], ['D4', 'L8'], ['D8', 'B8'],
  ['F6', 'R4'], ['F4', 'L6'], ['B6', 'L4'], ['B4', 'R6'],
].map((pair) => pair.map((t) => faceletIndex(t[0], Number(t.slice(1)))));

const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Parses a 54-letter facelet string into a cubie cube, or null if invalid. */
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACE_NAMES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const first = s[CORNER_FACELET[i][ori]];
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === first && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  return c;
}

// ---------------------------------------------------------------------------
// 3. Coordinates and move tables
//
// Phase 1 coordinates: twist (3^7 = 2187), flip (2^11 = 2048) and slice
// (choose(12, 4) = 495, the positions of the four middle-slice edges).
// Phase 2 coordinates: corner permutation (8! = 40320), the permutation of
// the eight U/D edges (8! = 40320) and the permutation of the four slice
// edges inside the slice (4! = 24).
// Every move table is derived from the cubie model: take a representative
// cube for the coordinate, apply the move, read the new coordinate off.

const TWIST_N = 2187;
const FLIP_N = 2048;
const SLICE_N = 495;
const PERM8_N = 40320;
const SLICE_PERM_N = 24;

function twistCoord(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}

function flipCoord(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}

const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k === 0 ? 1 : k > n ? 0 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}
function binom(n: number, k: number): number {
  return k < 0 || k > n ? 0 : BINOM[n][k];
}

/**
 * Combinatorial rank of the set of positions holding slice edges (8..11):
 * for ascending occupied positions p1 < p2 < p3 < p4 the rank is
 * C(p1,1) + C(p2,2) + C(p3,3) + C(p4,4). The solved cube ranks 494.
 */
function sliceCoord(c: Cubie): number {
  let rank = 0;
  let seen = 0;
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] >= 8) {
      seen++;
      rank += binom(i, seen);
    }
  }
  return rank;
}

/** Inverse of sliceCoord: the ascending positions of the four slice edges. */
function sliceUnrank(rank: number): number[] {
  const pos: number[] = [];
  let r = rank;
  for (let need = 4; need >= 1; need--) {
    // Largest position i with C(i, need) <= r.
    let i = 11;
    while (binom(i, need) > r) i--;
    pos.push(i);
    r -= binom(i, need);
  }
  return pos.reverse();
}

/** Factorial (Lehmer) rank of a permutation of 0..n-1. */
function permRank(p: ArrayLike<number>): number {
  const n = p.length;
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    rank = rank * (n - i) + smaller;
  }
  return rank;
}

/** Inverse of permRank for permutations of 0..n-1. */
function permUnrank(rank: number, n: number): number[] {
  const digits: number[] = new Array(n).fill(0);
  let r = rank;
  for (let i = n - 1; i >= 0; i--) {
    digits[i] = r % (n - i);
    r = (r / (n - i)) | 0;
  }
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) out[i] = avail.splice(digits[i], 1)[0];
  return out;
}

function cornerPermCoord(c: Cubie): number {
  return permRank(c.cp);
}

function udEdgePermCoord(c: Cubie): number {
  return permRank(c.ep.slice(0, 8));
}

function slicePermCoord(c: Cubie): number {
  return permRank([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}

// Move tables, indexed [coordinate * 18 + move].
const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
const cornerPermMove = new Uint32Array(PERM8_N * 18);
const udEdgePermMove = new Uint32Array(PERM8_N * 18); // phase-2 moves only
const slicePermMove = new Uint16Array(SLICE_PERM_N * 18); // phase-2 moves only

// The ten moves of phase 2: U, U2, U', D, D2, D' and the half turns R2, F2, L2, B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildMoveTables(): void {
  for (let t = 0; t < TWIST_N; t++) {
    const c = solvedCubie();
    let x = t;
    let sum = 0;
    for (let i = 6; i >= 0; i--) {
      c.co[i] = x % 3;
      sum += c.co[i];
      x = (x / 3) | 0;
    }
    c.co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(applyMove(c, m));
  }
  for (let f = 0; f < FLIP_N; f++) {
    const c = solvedCubie();
    let parity = 0;
    for (let i = 10; i >= 0; i--) {
      c.eo[i] = (f >> (10 - i)) & 1;
      parity += c.eo[i];
    }
    c.eo[11] = parity % 2;
    for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipCoord(applyMove(c, m));
  }
  for (let s = 0; s < SLICE_N; s++) {
    const c = solvedCubie();
    const positions = sliceUnrank(s);
    const rest = [0, 1, 2, 3, 4, 5, 6, 7];
    let ri = 0;
    let si = 0;
    for (let i = 0; i < 12; i++) {
      if (positions.includes(i)) c.ep[i] = 8 + si++;
      else c.ep[i] = rest[ri++];
    }
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceCoord(applyMove(c, m));
  }
  for (let p = 0; p < PERM8_N; p++) {
    const perm = permUnrank(p, 8);
    const cc = solvedCubie();
    cc.cp = perm;
    for (let m = 0; m < 18; m++) cornerPermMove[p * 18 + m] = cornerPermCoord(applyMove(cc, m));
    const ce = solvedCubie();
    for (let i = 0; i < 8; i++) ce.ep[i] = perm[i];
    for (const m of PHASE2_MOVES) udEdgePermMove[p * 18 + m] = udEdgePermCoord(applyMove(ce, m));
  }
  for (let p = 0; p < SLICE_PERM_N; p++) {
    const c = solvedCubie();
    const perm = permUnrank(p, 4);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + perm[i];
    for (const m of PHASE2_MOVES) slicePermMove[p * 18 + m] = slicePermCoord(applyMove(c, m));
  }
}

// ---------------------------------------------------------------------------
// 4. Pruning tables
//
// Exact distances for coordinate pairs, breadth-first from the solved state.
// Phase 1: (twist, slice) and (flip, slice) over all 18 moves, indexed
// [coord * SLICE_N + slice]. Phase 2: (corner perm, slice perm) and
// (UD edge perm, slice perm) over the ten phase-2 moves, indexed
// [perm * SLICE_PERM_N + slicePerm].

const SLICE_SOLVED = sliceCoord(solvedCubie()); // 494 with the ranking above

function buildPruningPhase1(moveCoord: Uint16Array, size: number): Uint8Array {
  const table = new Uint8Array(size * SLICE_N).fill(255);
  const start = SLICE_SOLVED;
  table[start] = 0;
  const queue = new Int32Array(size * SLICE_N);
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const coord = (cur / SLICE_N) | 0;
    const slice = cur % SLICE_N;
    const dist = table[cur] + 1;
    for (let m = 0; m < 18; m++) {
      const next = moveCoord[coord * 18 + m] * SLICE_N + sliceMove[slice * 18 + m];
      if (table[next] === 255) {
        table[next] = dist;
        queue[tail++] = next;
      }
    }
  }
  return table;
}

function buildPruningPhase2(movePerm: Uint32Array): Uint8Array {
  const table = new Uint8Array(PERM8_N * SLICE_PERM_N).fill(255);
  table[0] = 0;
  const queue = new Int32Array(PERM8_N * SLICE_PERM_N);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const perm = (cur / SLICE_PERM_N) | 0;
    const sp = cur % SLICE_PERM_N;
    const dist = table[cur] + 1;
    for (const m of PHASE2_MOVES) {
      const next = movePerm[perm * 18 + m] * SLICE_PERM_N + slicePermMove[sp * 18 + m];
      if (table[next] === 255) {
        table[next] = dist;
        queue[tail++] = next;
      }
    }
  }
  return table;
}

let pruneTwist: Uint8Array;
let pruneFlip: Uint8Array;
let pruneCorner: Uint8Array;
let pruneUdEdge: Uint8Array;

function buildTables(): void {
  buildMoveTables();
  pruneTwist = buildPruningPhase1(twistMove, TWIST_N);
  pruneFlip = buildPruningPhase1(flipMove, FLIP_N);
  pruneCorner = buildPruningPhase2(cornerPermMove);
  pruneUdEdge = buildPruningPhase2(udEdgePermMove);
}

// ---------------------------------------------------------------------------
// 5. Search
//
// Move-order pruning shared by both phases: never turn the same face twice in
// a row, and within one axis (U/D, R/L, F/B) only allow the lower face first,
// which keeps exactly one representative of every commuting pair.

const AXIS_OF_FACE = [0, 1, 2, 0, 1, 2];

function moveAllowed(face: number, prevFace: number): boolean {
  if (prevFace < 0) return true;
  if (face === prevFace) return false;
  if (AXIS_OF_FACE[face] === AXIS_OF_FACE[prevFace] && face < prevFace) return false;
  return true;
}

/** Marker exception: the deterministic node budget is exhausted. */
class BudgetOut {}

/** Marker exception: the soft per-d1 node cap is exhausted (skip this d1). */
class CapOut {}

let nodeBudget = 0;
let nodesUsed = 0;
// Per-round sub-budget: an improvement round that cannot find a shorter
// solution quickly is cut off instead of burning the whole cube budget on
// the (very expensive) exhaustive proof that none exists.
// Soft node cap for the current sub-task (one frame's phase A, or one
// improvement round): exceeding it abandons the sub-task, not the cube.
let subCap = Infinity;
let subStart = 0;

function spendNode(): void {
  nodesUsed++;
  if (nodesUsed > nodeBudget) throw new BudgetOut();
  if (nodesUsed - subStart > subCap) throw new CapOut();
}

// --- Phase 2: depth-bounded DFS over (cornerPerm, udEdgePerm, slicePerm). --
// Finds a solution of length at most `limit`, or null.

const path2: number[] = [];

function phase2Search(cperm: number, eperm: number, sperm: number, limit: number): number[] | null {
  // Iterative deepening from the heuristic value: a plain DFS with a loose
  // limit wanders exponentially, so the depth bound must stay tight.
  const h0 = Math.max(
    pruneCorner[cperm * SLICE_PERM_N + sperm],
    pruneUdEdge[eperm * SLICE_PERM_N + sperm],
  );
  for (let d = h0; d <= limit; d++) {
    path2.length = 0;
    if (phase2Dfs(cperm, eperm, sperm, d, -1)) return path2.slice();
  }
  return null;
}

// Scratch buffers for child generation in phase2Dfs (max 10 children),
// one row per recursion depth (depth == path2.length at entry).
const MAXD2 = 40;
const kidHAll: Int32Array[] = [];
const kidMAll: Int32Array[] = [];
const kidCAll: Int32Array[] = [];
const kidEAll: Int32Array[] = [];
const kidSAll: Int32Array[] = [];
for (let i = 0; i < MAXD2; i++) {
  kidHAll.push(new Int32Array(10));
  kidMAll.push(new Int32Array(10));
  kidCAll.push(new Int32Array(10));
  kidEAll.push(new Int32Array(10));
  kidSAll.push(new Int32Array(10));
}

function phase2Dfs(cperm: number, eperm: number, sperm: number, depthLeft: number, prevFace: number): boolean {
  spendNode();
  const h = Math.max(
    pruneCorner[cperm * SLICE_PERM_N + sperm],
    pruneUdEdge[eperm * SLICE_PERM_N + sperm],
  );
  if (h > depthLeft) return false;
  if (h === 0) return true;
  // Generate children, pre-prune by their heuristic, try most promising first.
  const kidH = kidHAll[path2.length];
  const kidM = kidMAll[path2.length];
  const kidC = kidCAll[path2.length];
  const kidE = kidEAll[path2.length];
  const kidS = kidSAll[path2.length];
  let nk = 0;
  for (const m of PHASE2_MOVES) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    const nc = cornerPermMove[cperm * 18 + m];
    const ne = udEdgePermMove[eperm * 18 + m];
    const ns = slicePermMove[sperm * 18 + m];
    const ch = Math.max(pruneCorner[nc * SLICE_PERM_N + ns], pruneUdEdge[ne * SLICE_PERM_N + ns]);
    if (ch > depthLeft - 1) continue;
    kidH[nk] = ch; kidM[nk] = m; kidC[nk] = nc; kidE[nk] = ne; kidS[nk] = ns;
    nk++;
  }
  // Insertion sort by child heuristic ascending (nk <= 10).
  for (let i = 1; i < nk; i++) {
    const h0 = kidH[i], m0 = kidM[i], c0 = kidC[i], e0 = kidE[i], s0 = kidS[i];
    let j = i - 1;
    while (j >= 0 && kidH[j] > h0) {
      kidH[j + 1] = kidH[j]; kidM[j + 1] = kidM[j]; kidC[j + 1] = kidC[j]; kidE[j + 1] = kidE[j]; kidS[j + 1] = kidS[j];
      j--;
    }
    kidH[j + 1] = h0; kidM[j + 1] = m0; kidC[j + 1] = c0; kidE[j + 1] = e0; kidS[j + 1] = s0;
  }
  for (let i = 0; i < nk; i++) {
    const m = kidM[i];
    path2.push(m);
    const found = phase2Dfs(kidC[i], kidE[i], kidS[i], depthLeft - 1, (m / 3) | 0);
    if (found) return true;
    path2.pop();
  }
  return false;
}

// --- Combined search. ------------------------------------------------------
// The two length bounds are kept separate, as in Kociemba's formulation:
// phase 1 is an IDA* bounded by its own length d1 (prune: depth + h1 > d1),
// which keeps its tree tight; whenever a phase-1 prefix lands in the phase-2
// subgroup, phase 2 may use the remaining totalLimit - depth moves. A call
// that finishes with roundBest still null has proven that no decomposition
// with phase-1 length at most d1 reaches the total limit.

let startCube: Cubie = solvedCubie();
let roundBest: number[] | null = null;
let roundBestLength = Infinity;
// Phase-1 depth of the incumbent's decomposition (before the seam merge);
// used only as a search-order hint for improvement rounds.
let roundBestD1 = 0;
const path1: number[] = [];

function tryPhase2FromHere(depth: number, totalLimit: number): void {
  if (totalLimit - depth < 0) return;
  // Replay the phase-1 path on the start cube to get the cubie state.
  let c = startCube;
  for (const m of path1) c = applyMove(c, m);
  const sol2 = phase2Search(
    cornerPermCoord(c),
    udEdgePermCoord(c),
    slicePermCoord(c),
    totalLimit - depth,
  );
  if (sol2 !== null) {
    const total = mergeMoves(path1.concat(sol2));
    if (total.length < roundBestLength) {
      roundBestLength = total.length;
      roundBest = total;
      roundBestD1 = depth;
    }
  }
}

function phase1Dfs(
  twist: number,
  flip: number,
  slice: number,
  depth: number,
  p1Limit: number,
  totalLimit: number,
  prevFace: number,
): void {
  spendNode();
  if (roundBest !== null) return; // one solution for this round is enough
  const h = Math.max(
    pruneTwist[twist * SLICE_N + slice],
    pruneFlip[flip * SLICE_N + slice],
  );
  if (depth + h > p1Limit) return;
  if (h === 0) {
    // In the phase-2 subgroup: try to finish within the total limit.
    tryPhase2FromHere(depth, totalLimit);
    return;
  }
  if (depth >= p1Limit) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    path1.push(m);
    phase1Dfs(
      twistMove[twist * 18 + m],
      flipMove[flip * 18 + m],
      sliceMove[slice * 18 + m],
      depth + 1,
      p1Limit,
      totalLimit,
      face,
    );
    path1.pop();
    if (roundBestLength <= 14) return; // 14 moves scores full points anyway
  }
}

/** Merges consecutive moves of the same face (e.g. U U2 -> U'), across the seam of two sequences. */
function mergeMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0;
    const quarters = (m % 3) + 1;
    if (out.length > 0) {
      const last = out[out.length - 1];
      if (((last / 3) | 0) === face) {
        const total = ((last % 3) + 1 + quarters) % 4;
        out.pop();
        if (total !== 0) out.push(face * 3 + (total - 1));
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

// Coordinates of the cube currently being solved, and its phase-1 bound.
let sTwist = 0;
let sFlip = 0;
let sSlice = 0;
let sH1 = 0;

/** One search round: phase-1 length exactly bounded by d1, total by totalLimit. */
function searchRound(d1: number, totalLimit: number): number[] | null {
  roundBest = null;
  roundBestLength = Infinity;
  phase1Dfs(sTwist, sFlip, sSlice, 0, d1, totalLimit, -1);
  return roundBest;
}

/** Phase-1 lengths to try in an improvement round, closest to the incumbent's first. */
function d1Order(incumbentD1: number, maxD1: number): number[] {
  const order: number[] = [];
  for (let off = 0; off <= maxD1; off++) {
    const cands = off === 0 ? [incumbentD1] : [incumbentD1 - off, incumbentD1 + off];
    for (const cand of cands) {
      if (cand >= sH1 && cand <= maxD1 && !order.includes(cand)) order.push(cand);
    }
  }
  for (let d1 = sH1; d1 <= maxD1; d1++) if (!order.includes(d1)) order.push(d1);
  return order;
}

/**
 * Solves one cube with a deterministic node budget. Phase A finds a first
 * solution (phase-1 length from its lower bound up, total limit 24, keeping
 * the best of the first three productive phase-1 lengths); phase B then
 * lowers the total limit one move at a time until a full round proves no
 * shorter decomposition exists or the budget runs out. Returns the best
 * solution found, or null if the budget ran out before any solution.
 */
// ---------------------------------------------------------------------------
// Frame rotations: re-express a cube in a rotated frame (rotate facelets,
// then relabel colours so centres are canonical again). Solving the rotated
// cube with the standard two-phase subgroup is equivalent to solving the
// original cube with a different phase-1 axis. A solution move (face Y,
// power p) in the rotated frame maps back to (face invRelabel[Y], p).

const FACE_NORMALS: number[][] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];

function faceletPos(face: number, idx: number): number[] {
  const r = (idx / 3) | 0;
  const c = idx % 3;
  switch (face) {
    case 0: return [c - 1, 1, r - 1]; // U
    case 1: return [1, 1 - r, 1 - c]; // R
    case 2: return [c - 1, 1 - r, 1]; // F
    case 3: return [c - 1, -1, 1 - r]; // D
    case 4: return [-1, 1 - r, c - 1]; // L
    default: return [1 - c, 1 - r, -1]; // B
  }
}

type MatFn = (v: number[]) => number[];
const MAT_ID: MatFn = (v) => [v[0], v[1], v[2]];
const MAT_RZ: MatFn = (v) => [-v[1], v[0], v[2]]; // about F axis: UD axis -> RL axis
const MAT_RX: MatFn = (v) => [v[0], -v[2], v[1]]; // about R axis: UD axis -> FB axis

interface Frame {
  perm: Int32Array; // perm[i] = where facelet i moves to
  relabel: number[]; // relabel[oldFace] = newFace (where its centre went)
  invRelabel: number[]; // invRelabel[newFace] = oldFace
}

function buildFrame(mat: MatFn): Frame {
  const keyOf = (p: number[], n: number[]) => p.join(',') + '|' + n.join(',');
  const indexByKey = new Map<string, number>();
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 9; i++) {
      indexByKey.set(keyOf(faceletPos(f, i), FACE_NORMALS[f]), f * 9 + i);
    }
  }
  const perm = new Int32Array(54);
  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 9; i++) {
      const j = indexByKey.get(keyOf(mat(faceletPos(f, i)), mat(FACE_NORMALS[f])))!;
      perm[f * 9 + i] = j;
    }
  }
  const relabel = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    const n2 = mat(FACE_NORMALS[f]);
    relabel[f] = FACE_NORMALS.findIndex((n) => n[0] === n2[0] && n[1] === n2[1] && n[2] === n2[2]);
  }
  const invRelabel = new Array<number>(6);
  for (let f = 0; f < 6; f++) invRelabel[relabel[f]] = f;
  return { perm, relabel, invRelabel };
}

const FRAMES: Frame[] = [buildFrame(MAT_ID), buildFrame(MAT_RZ), buildFrame(MAT_RX)];

/** Applies a frame to a facelet string: rotate, then relabel colours. */
function applyFrame(s: string, fr: Frame): string {
  const moved = new Array<string>(54);
  for (let i = 0; i < 54; i++) moved[fr.perm[i]] = s[i];
  let out = '';
  for (let i = 0; i < 54; i++) out += FACE_NAMES[fr.relabel[FACE_NAMES.indexOf(moved[i])]];
  return out;
}

/** Maps a solution found in the rotated frame back to the original frame. */
function unmapMoves(moves: number[], fr: Frame): number[] {
  return moves.map((m) => fr.invRelabel[(m / 3) | 0] * 3 + (m % 3));
}


/** Sets the search globals for one cube (in one frame). */
function beginCube(cube: Cubie): void {
  startCube = cube;
  path1.length = 0;
  sTwist = twistCoord(cube);
  sFlip = flipCoord(cube);
  sSlice = sliceCoord(cube);
  sH1 = Math.max(pruneTwist[sTwist * SLICE_N + sSlice], pruneFlip[sFlip * SLICE_N + sSlice]);
}

/**
 * Phase A for one frame: phase-1 length from its lower bound up, total
 * limit 24, keeping the best of the first three productive phase-1 lengths.
 * Soft-capped: on cap-out the best solution found so far is kept.
 */
function phaseA(cube: Cubie): { sol: number[]; d1: number } | null {
  beginCube(cube);
  subStart = nodesUsed;
  subCap = 4_000_000;
  let kept: number[] | null = null;
  let keptD1 = 0;
  try {
    let firstD1 = -1;
    for (let d1 = sH1; d1 <= 16; d1++) {
      const sol = searchRound(d1, 24);
      if (sol !== null) {
        if (firstD1 < 0) firstD1 = d1;
        if (kept === null || sol.length < kept.length) {
          kept = sol;
          keptD1 = roundBestD1;
        }
        if (d1 >= firstD1 + 2 || kept.length <= 18) break;
      }
    }
  } catch (e) {
    if (!(e instanceof CapOut) && !(e instanceof BudgetOut)) throw e;
    if (kept === null && roundBest !== null) {
      kept = roundBest;
      keptD1 = roundBestD1;
    }
  } finally {
    subCap = Infinity;
  }
  return kept === null ? null : { sol: kept, d1: keptD1 };
}

/**
 * Phase B for one frame: lower the total limit one move at a time. Each
 * round is soft-capped; a capped round that found nothing ends this frame's
 * improvement (the budget is better spent on another frame), while a round
 * that completes proves no shorter decomposition exists for this frame.
 */
function improve(cube: Cubie, kept: number[], keptD1: number): number[] {
  beginCube(cube);
  let best = kept;
  let bestD1 = keptD1;
  while (best.length > 14) {
    const target = best.length - 1;
    subStart = nodesUsed;
    subCap = 20_000_000;
    let found: number[] | null = null;
    let foundD1 = 0;
    let capped = false;
    try {
      for (const d1 of d1Order(bestD1, Math.min(target, 16))) {
        const sol = searchRound(d1, target);
        if (sol !== null) {
          found = sol;
          foundD1 = roundBestD1;
          break;
        }
      }
    } catch (e) {
      if (!(e instanceof CapOut) && !(e instanceof BudgetOut)) throw e;
      capped = true;
      if (roundBest !== null) {
        found = roundBest;
        foundD1 = roundBestD1;
      }
    } finally {
      subCap = Infinity;
    }
    if (found === null) break;
    best = found;
    bestD1 = foundD1;
    if (capped) break;
  }
  return best;
}

/**
 * Solves one cube (given as a facelet string) by trying all three frames:
 * phase A in each frame, then phase-B improvement in order of increasing
 * phase-A length, all sharing the cube's node budget. Returns the best
 * solution in the original frame, or null if no frame produced one.
 */
function solveCubeFrames(text: string, budget: number): number[] | null {
  nodeBudget = budget;
  nodesUsed = 0;
  const frameCubes: (Cubie | null)[] = FRAMES.map((fr) => fromFacelets(applyFrame(text, fr)));
  const phaseAResults: ({ sol: number[]; d1: number } | null)[] = [];
  for (let fi = 0; fi < FRAMES.length; fi++) {
    const fc = frameCubes[fi];
    if (fc === null) {
      phaseAResults.push(null);
      continue;
    }
    phaseAResults.push(phaseA(fc));
    if (nodesUsed >= nodeBudget) break;
  }
  while (phaseAResults.length < FRAMES.length) phaseAResults.push(null);
  const order = [0, 1, 2].sort((x, y) => {
    const rx = phaseAResults[x];
    const ry = phaseAResults[y];
    const lx = rx === null ? Infinity : rx.sol.length;
    const ly = ry === null ? Infinity : ry.sol.length;
    return lx - ly || x - y;
  });
  let best: number[] | null = null;
  for (const fi of order) {
    const r = phaseAResults[fi];
    if (r === null) continue;
    const fc = frameCubes[fi];
    if (fc === null) continue;
    const improved = improve(fc, r.sol, r.d1);
    const mapped = unmapMoves(improved, FRAMES[fi]);
    if (best === null || mapped.length < best.length) best = mapped;
    if (best.length <= 14 || nodesUsed >= nodeBudget) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// 6. Driver

const MOVE_SUFFIX = ['', '2', "'"];

function moveName(m: number): string {
  return FACE_NAMES[(m / 3) | 0] + MOVE_SUFFIX[m % 3];
}

function main(): void {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  // One shared deterministic work budget for the whole set, plus a per-cube
  // cap, so no single cube can starve the others.
  let globalBudget = 550_000_000;
  const perCubeCap = 60_000_000;
  for (const id of ids) {
    let answer = '';
    try {
      const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
      const budget = Math.max(0, Math.min(perCubeCap, globalBudget));
      const sol = solveCubeFrames(text, budget);
      globalBudget -= nodesUsed;
      if (sol !== null) answer = sol.map(moveName).join(' ');
    } catch {
      answer = '';
    }
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), answer === '' ? '\n' : answer + '\n');
  }
}

main();
