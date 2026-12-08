// src/engine/hydro.ts — priority-flood depression fill + D8 flow routing +
// flow accumulation + automatic source pick.
//
// Contract (plan Task 6):
//   - `computeHydroField` operates only on "inside" cells: mask[i] === 1 AND
//     elevations[i] !== NODATA (rasterizePolygon already excludes NODATA;
//     this re-check keeps the function safe for hand-made masks). All other
//     cells are inert: filled = original elevation, d8 = -1, flowAcc = 1,
//     and they never receive flow.
//   - `filled` is the priority-flood water surface: a cell is raised to
//     max(own elevation, popped parent's filled level), so filled >= original
//     everywhere and depressions become flats at their spill elevation.
//   - `d8[i]` is the D8 receiver of cell i on `filled`: the in-mask neighbor
//     with the steepest descent (drop / distance, ties broken by first in
//     D8_OFFSETS order); if no strictly lower in-mask neighbor exists, the
//     cell follows its priority-flood fill parent (equal elevation, so flat
//     areas drain toward their spill point in fill order); priority-flood
//     seed cells with no descent are outlets (-1). The result is provably
//     acyclic: every edge either strictly decreases `filled` or follows the
//     priority-flood parent forest.
//   - `flowAcc` starts at 1 per cell; cells are processed in REVERSE
//     priority-flood pop order (pop order is non-decreasing in filled, and a
//     parent always pops before the children it pushes, so reverse order is
//     a valid topological order of the d8 graph) and each adds its total to
//     its receiver.
//   - `pickAutoSource` starts at the in-mask argmax(flowAcc) and repeatedly
//     steps to the upstream neighbor (a cell whose d8 receiver is the
//     current one) with the largest flowAcc — flowAcc strictly decreases
//     along the walk — until no upstream neighbor exists: the main-channel
//     headwater.
//
// Performance: everything runs on preallocated typed arrays (index-based
// binary min-heap, no per-cell object allocation); total cost is
// O(n log n) for n masked cells.
import { NODATA, type DemGrid } from './dem-grid';

/** Hydrological fields derived from a DemGrid + rasterized mask. */
export interface HydroField {
  /** Priority-flood filled elevations (>= original; NODATA cells pass through). */
  filled: Float32Array;
  /** D8 receiver code per cell: -1 = sink/outlet, 0..7 = E..NE per D8_OFFSETS. */
  d8: Int8Array;
  /** Flow accumulation: 1 + sum of upstream cells' accumulation. */
  flowAcc: Float32Array;
}

/**
 * D8 neighbor offsets as [dr, dc, dist], encoding 0..7 = E, SE, S, SW, W, NW,
 * N, NE. dr > 0 = southward (row 0 = north edge); dist is 1 (cardinal) or
 * sqrt(2) (diagonal).
 */
export const D8_OFFSETS: ReadonlyArray<[number, number, number]> = [
  [0, 1, 1], // 0 E
  [1, 1, Math.SQRT2], // 1 SE
  [1, 0, 1], // 2 S
  [1, -1, Math.SQRT2], // 3 SW
  [0, -1, 1], // 4 W
  [-1, -1, Math.SQRT2], // 5 NW
  [-1, 0, 1], // 6 N
  [-1, 1, Math.SQRT2], // 7 NE
];

const D8_DR = new Int8Array(D8_OFFSETS.map((o) => o[0]));
const D8_DC = new Int8Array(D8_OFFSETS.map((o) => o[1]));
const D8_DIST = new Float64Array(D8_OFFSETS.map((o) => o[2]));

/** d8 code -> flat index delta (dr * width + dc) for a given grid width. */
function flatDeltas(width: number): Int32Array {
  return new Int32Array(D8_OFFSETS.map((o) => o[0] * width + o[1]));
}

/** True where the hydrology algorithms run: mask === 1 and not NODATA. */
function insideCells(grid: DemGrid, mask: Uint8Array): Uint8Array {
  const n = grid.width * grid.height;
  const inside = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    inside[i] = mask[i] === 1 && grid.elevations[i] !== NODATA ? 1 : 0;
  }
  return inside;
}

/**
 * Barnes-style priority-flood fill over the inside cells.
 *
 * Seeds are inside cells 8-adjacent to the grid border or to a non-inside
 * cell. The binary min-heap is keyed on (filled elevation, cell index) so
 * the traversal is deterministic. Fills `filled`, records each pushed
 * cell's parent and the pop order (a non-decreasing-elevation sequence).
 */
function priorityFlood(
  grid: DemGrid,
  inside: Uint8Array,
  filled: Float32Array,
  parent: Int32Array,
  order: Int32Array,
): number {
  const { width, height } = grid;
  const n = width * height;

  // Index-based binary min-heap: parallel arrays, lexicographic
  // (key, cell index) comparison, capacity n (every cell is pushed once).
  const heapIdx = new Int32Array(n);
  const heapKey = new Float32Array(n);
  let heapSize = 0;
  const less = (a: number, b: number): boolean =>
    heapKey[a] !== heapKey[b] ? heapKey[a] < heapKey[b] : heapIdx[a] < heapIdx[b];
  const swap = (a: number, b: number): void => {
    const i = heapIdx[a];
    heapIdx[a] = heapIdx[b];
    heapIdx[b] = i;
    const k = heapKey[a];
    heapKey[a] = heapKey[b];
    heapKey[b] = k;
  };
  const push = (cell: number, key: number): void => {
    let h = heapSize;
    heapSize += 1;
    heapIdx[h] = cell;
    heapKey[h] = key;
    while (h > 0) {
      const p = (h - 1) >> 1;
      if (!less(h, p)) break;
      swap(h, p);
      h = p;
    }
  };
  const pop = (): number => {
    const top = heapIdx[0];
    heapSize -= 1;
    if (heapSize > 0) {
      heapIdx[0] = heapIdx[heapSize];
      heapKey[0] = heapKey[heapSize];
      let h = 0;
      for (;;) {
        const l = 2 * h + 1;
        const r = l + 1;
        let m = h;
        if (l < heapSize && less(l, m)) m = l;
        if (r < heapSize && less(r, m)) m = r;
        if (m === h) break;
        swap(h, m);
        h = m;
      }
    }
    return top;
  };

  const visited = new Uint8Array(n);
  let popCount = 0;

  for (let i = 0; i < n; i += 1) {
    if (!inside[i] || visited[i]) continue;
    const row = Math.floor(i / width);
    const col = i % width;
    let isSeed = false;
    for (let k = 0; k < 8 && !isSeed; k += 1) {
      const r = row + D8_DR[k];
      const c = col + D8_DC[k];
      if (r < 0 || r >= height || c < 0 || c >= width || !inside[r * width + c]) isSeed = true;
    }
    if (!isSeed) continue;
    visited[i] = 1; // seeds have no parent (parent stays -1)
    push(i, filled[i]);
  }

  while (heapSize > 0) {
    const c = pop();
    order[popCount] = c;
    popCount += 1;
    const row = Math.floor(c / width);
    const col = c % width;
    const zc = filled[c];
    for (let k = 0; k < 8; k += 1) {
      const r = row + D8_DR[k];
      const c2 = col + D8_DC[k];
      if (r < 0 || r >= height || c2 < 0 || c2 >= width) continue;
      const ni = r * width + c2;
      if (!inside[ni] || visited[ni]) continue;
      visited[ni] = 1;
      if (filled[ni] < zc) filled[ni] = zc;
      parent[ni] = c;
      push(ni, filled[ni]);
    }
  }
  return popCount;
}

/**
 * Compute filled elevations, D8 flow directions, and flow accumulation for
 * the masked cells of `grid`. See the module header for the full contract.
 */
export function computeHydroField(grid: DemGrid, mask: Uint8Array): HydroField {
  const { width, height, elevations } = grid;
  const n = width * height;
  if (mask.length !== n) {
    throw new RangeError(`computeHydroField: mask length ${mask.length} != grid size ${n}`);
  }

  const filled = elevations.slice();
  const d8 = new Int8Array(n).fill(-1);
  const flowAcc = new Float32Array(n).fill(1);
  const inside = insideCells(grid, mask);
  const parent = new Int32Array(n).fill(-1);
  const order = new Int32Array(n);

  const popCount = priorityFlood(grid, inside, filled, parent, order);
  const deltas = flatDeltas(width);

  // D8 receivers on the filled surface. Steepest descent wins (ties: first
  // in D8_OFFSETS order); flat cells fall back to their fill parent; seed
  // cells with no descent stay -1 (outlets).
  for (let i = 0; i < n; i += 1) {
    if (!inside[i]) continue;
    const row = Math.floor(i / width);
    const col = i % width;
    let bestK = -1;
    let bestSlope = 0;
    for (let k = 0; k < 8; k += 1) {
      const r = row + D8_DR[k];
      const c = col + D8_DC[k];
      if (r < 0 || r >= height || c < 0 || c >= width) continue;
      const ni = r * width + c;
      if (!inside[ni]) continue;
      const drop = filled[i] - filled[ni];
      if (drop <= 0) continue;
      const slope = drop / D8_DIST[k];
      if (slope > bestSlope) {
        bestSlope = slope;
        bestK = k;
      }
    }
    if (bestK >= 0) {
      d8[i] = bestK;
    } else {
      const p = parent[i];
      if (p >= 0) {
        const dr = Math.floor(p / width) - row;
        const dc = (p % width) - col;
        for (let k = 0; k < 8; k += 1) {
          if (D8_DR[k] === dr && D8_DC[k] === dc) {
            d8[i] = k;
            break;
          }
        }
      }
    }
  }

  // Accumulate in reverse pop order (non-increasing filled; children before
  // their parents), so every cell's total is final when it is processed.
  for (let t = popCount - 1; t >= 0; t -= 1) {
    const i = order[t];
    const k = d8[i];
    if (k >= 0) flowAcc[i + deltas[k]] += flowAcc[i];
  }

  return { filled, d8, flowAcc };
}

/**
 * Pick the demo's default flood source: the main-channel headwater. Starts
 * at the inside-cell argmax of flow accumulation (the basin outlet) and
 * walks upstream to the neighbor with the largest accumulation until no
 * upstream neighbor remains. Throws for a mask with no valid cells.
 */
export function pickAutoSource(
  grid: DemGrid,
  mask: Uint8Array,
  hydro: HydroField,
): { row: number; col: number } {
  const { width, height, elevations } = grid;
  const n = width * height;
  if (mask.length !== n) {
    throw new RangeError(`pickAutoSource: mask length ${mask.length} != grid size ${n}`);
  }

  let cur = -1;
  for (let i = 0; i < n; i += 1) {
    if (mask[i] !== 1 || elevations[i] === NODATA) continue;
    if (cur < 0 || hydro.flowAcc[i] > hydro.flowAcc[cur]) cur = i;
  }
  if (cur < 0) throw new Error('pickAutoSource: mask has no valid cells');

  const deltas = flatDeltas(width);
  // flowAcc strictly decreases along the walk, so it terminates within n
  // steps; the guard turns a hypothetical d8 cycle into a loud failure.
  for (let step = 0; step <= n; step += 1) {
    const row = Math.floor(cur / width);
    const col = cur % width;
    let next = -1;
    let nextAcc = -1; // flowAcc >= 1 everywhere, so -1 means "no candidate"
    for (let k = 0; k < 8; k += 1) {
      const r = row + D8_DR[k];
      const c = col + D8_DC[k];
      if (r < 0 || r >= height || c < 0 || c >= width) continue;
      const u = r * width + c;
      if (mask[u] !== 1 || elevations[u] === NODATA) continue;
      const ku = hydro.d8[u];
      if (ku < 0 || u + deltas[ku] !== cur) continue; // not an upstream cell
      const acc = hydro.flowAcc[u];
      if (acc > nextAcc) {
        nextAcc = acc;
        next = u;
      }
    }
    if (next < 0) return { row, col };
    cur = next;
  }
  throw new Error('pickAutoSource: upstream walk failed to terminate (d8 cycle?)');
}
