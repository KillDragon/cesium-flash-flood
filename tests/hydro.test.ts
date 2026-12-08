// tests/hydro.test.ts — priority-flood fill + D8 + flow accumulation + auto
// source pick (Task 6).
//
// Toy grids per the brief:
//   1. V-valley (column elevations lowest at the mid column, tilted so the
//      thalweg drains north): every non-channel d8 points into the mid
//      column, the channel accumulates row by row, the single outlet at the
//      north edge collects every masked cell.
//   2. Single pit: filled[pit] = spill elevation (>= original, <= lowest
//      shore); all other cells unchanged.
//   3. Flat: following d8 from any cell reaches a -1 sink within
//      width*height steps (no cycles).
//   4. pickAutoSource on the V-valley lands on the upstream end row, not the
//      outlet row.
//   5. Outside-mask (and NODATA-inside-mask) cells stay inert and never
//      receive flow.
//
// Geometry: cell (row, col) with row 0 = north edge. D8 encoding 0..7 =
// E, SE, S, SW, W, NW, N, NE (dr > 0 = southward).
import { describe, expect, it } from 'vitest';
import { NODATA, type DemGrid } from '../src/engine/dem-grid';
import { D8_OFFSETS, computeHydroField, pickAutoSource, type HydroField } from '../src/engine/hydro';

const E = 0, W = 4, N = 6, NE = 7; // d8 codes used below

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function makeGrid(
  width: number,
  height: number,
  elevation: (row: number, col: number) => number,
): DemGrid {
  const elevations = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      elevations[row * width + col] = elevation(row, col);
    }
  }
  return { width, height, west: 0, south: 0, east: width, north: height, elevations };
}

function fullMask(grid: DemGrid): Uint8Array {
  return new Uint8Array(grid.width * grid.height).fill(1);
}

function isInside(grid: DemGrid, mask: Uint8Array, i: number): boolean {
  return mask[i] === 1 && grid.elevations[i] !== NODATA;
}

/** Follows d8 from (row, col) until a -1 sink; returns the hop count. */
function walkToSink(grid: DemGrid, hydro: HydroField, row: number, col: number): number {
  const { width, height } = grid;
  const maxSteps = width * height;
  let r = row;
  let c = col;
  let steps = 0;
  for (;;) {
    const k = hydro.d8[r * width + c];
    if (k < 0) return steps;
    r += D8_OFFSETS[k][0];
    c += D8_OFFSETS[k][1];
    steps += 1;
    if (r < 0 || r >= height || c < 0 || c >= width) {
      throw new Error(`d8 walked out of the grid from (${row}, ${col})`);
    }
    if (steps > maxSteps) {
      throw new Error(`d8 walk from (${row}, ${col}) exceeded ${maxSteps} steps (cycle?)`);
    }
  }
}

/** Asserts every in-mask cell's walk terminates at a sink (no d8 cycles). */
function expectAllWalksTerminate(grid: DemGrid, mask: Uint8Array, hydro: HydroField): void {
  const { width, height } = grid;
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      if (!isInside(grid, mask, row * width + col)) continue;
      expect(walkToSink(grid, hydro, row, col)).toBeLessThanOrEqual(width * height);
    }
  }
}

/** Local mass conservation: flowAcc[i] === 1 + sum of upstream flowAcc. */
function expectMassBalance(grid: DemGrid, mask: Uint8Array, hydro: HydroField): void {
  const { width, height } = grid;
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      const i = row * width + col;
      if (!isInside(grid, mask, i)) continue;
      let expected = 1;
      for (let k = 0; k < 8; k += 1) {
        const r = row + D8_OFFSETS[k][0];
        const c = col + D8_OFFSETS[k][1];
        if (r < 0 || r >= height || c < 0 || c >= width) continue;
        const u = r * width + c;
        if (!isInside(grid, mask, u)) continue;
        const ku = hydro.d8[u];
        if (ku >= 0 && u + D8_OFFSETS[ku][0] * width + D8_OFFSETS[ku][1] === i) {
          expected += hydro.flowAcc[u];
        }
      }
      expect(hydro.flowAcc[i]).toBe(expected);
    }
  }
}

// ---------------------------------------------------------------------------
// V-valley: 7x7, z(row, col) = row + 10 * |col - 3|. The 10x cross slope
// keeps every side cell's steepest descent cardinal (into the mid column of
// the SAME row) despite the northward thalweg tilt, so no tie-breaking is
// involved: z drops 10 toward the channel vs at most 11/sqrt(2) ~ 7.8
// diagonally along-channel.
// ---------------------------------------------------------------------------
const VW = 7;
const VH = 7;
const MID = 3;
const valley = makeGrid(VW, VH, (row, col) => row + 10 * Math.abs(col - MID));

// ---------------------------------------------------------------------------
// D8_OFFSETS contract
// ---------------------------------------------------------------------------
describe('D8_OFFSETS', () => {
  it('encodes 0..7 = E, SE, S, SW, W, NW, N, NE with 1 / sqrt(2) distances', () => {
    expect(D8_OFFSETS).toEqual([
      [0, 1, 1], // E
      [1, 1, Math.SQRT2], // SE
      [1, 0, 1], // S
      [1, -1, Math.SQRT2], // SW
      [0, -1, 1], // W
      [-1, -1, Math.SQRT2], // NW
      [-1, 0, 1], // N
      [-1, 1, Math.SQRT2], // NE
    ]);
  });
});

// ---------------------------------------------------------------------------
// V-valley: channel accumulation + d8 pointing to the mid column
// ---------------------------------------------------------------------------
describe('computeHydroField (V-valley)', () => {
  const mask = fullMask(valley);
  const hydro = computeHydroField(valley, mask);

  it('points every side cell into the mid column of its own row', () => {
    for (let row = 0; row < VH; row += 1) {
      for (let col = 0; col < VW; col += 1) {
        const d = hydro.d8[row * VW + col];
        if (col < MID) expect(d).toBe(E); // drains east into the channel
        if (col > MID) expect(d).toBe(W); // drains west into the channel
      }
    }
  });

  it('routes the channel north and makes the north-edge cell the outlet', () => {
    for (let row = 1; row < VH; row += 1) {
      expect(hydro.d8[row * VW + MID]).toBe(N);
    }
    expect(hydro.d8[0 * VW + MID]).toBe(-1);
  });

  it('accumulates the channel cell by cell: flowAcc = width * (height - row)', () => {
    // The upstream-most channel cell carries one row's worth of cells
    // (7 = height, the brief's "中列 flowAcc = 总行数"); each step downstream
    // adds another row; the outlet carries all 49 masked cells.
    for (let row = 0; row < VH; row += 1) {
      expect(hydro.flowAcc[row * VW + MID]).toBe(VW * (VH - row));
    }
    expect(hydro.flowAcc[0 * VW + MID]).toBe(VW * VH);
    // Side cells accumulate along the row toward the channel.
    expect(hydro.flowAcc[4 * VW + 0]).toBe(1);
    expect(hydro.flowAcc[4 * VW + 2]).toBe(3);
    expect(hydro.flowAcc[4 * VW + 4]).toBe(3);
    expect(hydro.flowAcc[4 * VW + 6]).toBe(1);
  });

  it('never raises anything (no depressions): filled === original', () => {
    for (let i = 0; i < valley.elevations.length; i += 1) {
      expect(hydro.filled[i]).toBe(valley.elevations[i]);
    }
  });

  it('conerves mass locally and reaches a sink from every cell', () => {
    expectMassBalance(valley, mask, hydro);
    expectAllWalksTerminate(valley, mask, hydro);
  });
});

// ---------------------------------------------------------------------------
// Single pit: 3x3, border shore at 10 with a 7 notch at (0, 1), pit 4 at the
// center. The pit spills through the notch, so it fills to exactly 7.
// ---------------------------------------------------------------------------
describe('computeHydroField (single pit)', () => {
  const PIT = 1 * 3 + 1;
  const NOTCH = 0 * 3 + 1;
  const grid = makeGrid(3, 3, (row, col) => (row === 1 && col === 1 ? 4 : row === 0 && col === 1 ? 7 : 10));
  const mask = fullMask(grid);
  const hydro = computeHydroField(grid, mask);

  it('fills the pit to its spill elevation: >= original, <= lowest shore', () => {
    expect(hydro.filled[PIT]).toBe(7); // spill level = the 7 notch
    expect(hydro.filled[PIT]).toBeGreaterThanOrEqual(4);
    expect(hydro.filled[PIT]).toBeLessThanOrEqual(7);
  });

  it('leaves every non-pit cell at its original elevation', () => {
    for (let i = 0; i < grid.elevations.length; i += 1) {
      if (i === PIT) continue;
      expect(hydro.filled[i]).toBe(grid.elevations[i]);
    }
  });

  it('drains the filled pit across the flat toward the notch (outlet)', () => {
    // The pit was raised level with the notch: no strictly lower neighbor,
    // so its d8 follows the priority-flood fill order (to its parent, the
    // notch cell to the north); the notch itself is the outlet.
    expect(hydro.d8[PIT]).toBe(N);
    expect(hydro.d8[NOTCH]).toBe(-1);
    expect(walkToSink(grid, hydro, 1, 1)).toBeLessThanOrEqual(9);
  });

  it('routes the whole grid into the single outlet with mass conserved', () => {
    expect(hydro.flowAcc[NOTCH]).toBe(9); // all 9 masked cells
    expectMassBalance(grid, mask, hydro);
    expectAllWalksTerminate(grid, mask, hydro);
  });
});

// ---------------------------------------------------------------------------
// Flat: 6x4 uniform 42 — d8 must be acyclic everywhere.
// ---------------------------------------------------------------------------
describe('computeHydroField (flat)', () => {
  it('terminates every d8 walk within width*height steps (no cycles)', () => {
    const grid = makeGrid(6, 4, () => 42);
    const mask = fullMask(grid);
    const hydro = computeHydroField(grid, mask);

    expectAllWalksTerminate(grid, mask, hydro);
    // Border cells are priority-flood seeds with no lower neighbor: outlets.
    // Interior flat cells resolve via fill order toward some seed.
    for (let row = 0; row < 4; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        const d = hydro.d8[row * 6 + col];
        const border = row === 0 || row === 3 || col === 0 || col === 5;
        if (border) {
          expect(d).toBe(-1);
        } else {
          expect(d).toBeGreaterThanOrEqual(0);
          expect(d).toBeLessThanOrEqual(7);
        }
      }
    }
    expectMassBalance(grid, mask, hydro);
  });

  it('terminates on a flat whose mask has an interior hole', () => {
    const grid = makeGrid(7, 7, () => 42);
    const mask = fullMask(grid);
    mask[3 * 7 + 3] = 0; // interior hole: its 8 neighbors become seeds too
    const hydro = computeHydroField(grid, mask);

    expectAllWalksTerminate(grid, mask, hydro);
    expectMassBalance(grid, mask, hydro);
    expect(hydro.filled[3 * 7 + 3]).toBe(42); // hole cell untouched
    expect(hydro.d8[3 * 7 + 3]).toBe(-1);
    expect(hydro.flowAcc[3 * 7 + 3]).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Outside-mask / NODATA inertness
// ---------------------------------------------------------------------------
describe('computeHydroField (outside-mask cells)', () => {
  it('keeps unmasked cells inert and never routes into them', () => {
    const mask = fullMask(valley);
    for (let row = 0; row < VH; row += 1) {
      mask[row * VW + 0] = 0; // drop the outer shoulders from the mask
      mask[row * VW + VW - 1] = 0;
    }
    const hydro = computeHydroField(valley, mask);

    for (let i = 0; i < VW * VH; i += 1) {
      if (mask[i] === 1) continue;
      expect(hydro.filled[i]).toBe(valley.elevations[i]);
      expect(hydro.d8[i]).toBe(-1);
      expect(hydro.flowAcc[i]).toBe(1);
    }
    // Receivers of masked cells are always masked...
    for (let i = 0; i < VW * VH; i += 1) {
      const k = hydro.d8[i];
      if (mask[i] !== 1 || k < 0) continue;
      const row = Math.floor(i / VW) + D8_OFFSETS[k][0];
      const col = (i % VW) + D8_OFFSETS[k][1];
      expect(mask[row * VW + col]).toBe(1);
    }
    // ...and the outlet still collects every masked cell (35 = 5 cols x 7 rows).
    expect(hydro.flowAcc[0 * VW + MID]).toBe(35);
    expectMassBalance(valley, mask, hydro);
    expectAllWalksTerminate(valley, mask, hydro);
  });

  it('treats a NODATA cell inside the mask as inert and routes around it', () => {
    const HOLE_ROW = 3;
    const HOLE_COL = 2;
    const holed = makeGrid(VW, VH, (row, col) => valley.elevations[row * VW + col]);
    holed.elevations[HOLE_ROW * VW + HOLE_COL] = NODATA;
    const mask = fullMask(holed); // mask says 1, elevation says NODATA
    const hydro = computeHydroField(holed, mask);
    const hole = HOLE_ROW * VW + HOLE_COL;

    expect(hydro.filled[hole]).toBe(NODATA);
    expect(hydro.d8[hole]).toBe(-1);
    expect(hydro.flowAcc[hole]).toBe(1);
    // (3, 1) cannot flow east into the NODATA cell; its steepest remaining
    // descent is the diagonal back into the channel (z 23 -> 12, slope
    // 11/sqrt(2), beating the due-north drop of 1).
    expect(hydro.d8[HOLE_ROW * VW + 1]).toBe(NE);
    // No masked cell drains into the hole; everything still reaches the
    // single outlet (48 = 49 - 1 valid cells).
    for (let i = 0; i < VW * VH; i += 1) {
      const k = hydro.d8[i];
      if (k < 0) continue;
      const row = Math.floor(i / VW) + D8_OFFSETS[k][0];
      const col = (i % VW) + D8_OFFSETS[k][1];
      expect(row * VW + col === hole ? 1 : 0).toBe(0);
    }
    expect(hydro.flowAcc[0 * VW + MID]).toBe(48);
    expectAllWalksTerminate(holed, mask, hydro);
    expectMassBalance(holed, mask, hydro);
  });
});

// ---------------------------------------------------------------------------
// Degenerate inputs
// ---------------------------------------------------------------------------
describe('computeHydroField (degenerate inputs)', () => {
  it('returns an all-inert field for an empty mask', () => {
    const hydro = computeHydroField(valley, new Uint8Array(VW * VH));
    for (let i = 0; i < VW * VH; i += 1) {
      expect(hydro.filled[i]).toBe(valley.elevations[i]);
      expect(hydro.d8[i]).toBe(-1);
      expect(hydro.flowAcc[i]).toBe(1);
    }
  });

  it('handles a 1x1 grid', () => {
    const grid = makeGrid(1, 1, () => 5);
    const hydro = computeHydroField(grid, fullMask(grid));
    expect(hydro.filled[0]).toBe(5);
    expect(hydro.d8[0]).toBe(-1);
    expect(hydro.flowAcc[0]).toBe(1);
    expect(pickAutoSource(grid, fullMask(grid), hydro)).toEqual({ row: 0, col: 0 });
  });

  it('throws on a mask length mismatch', () => {
    expect(() => computeHydroField(valley, new Uint8Array(3))).toThrow(RangeError);
    expect(() => pickAutoSource(valley, new Uint8Array(3), computeHydroField(valley, fullMask(valley)))).toThrow(
      RangeError,
    );
  });
});

// ---------------------------------------------------------------------------
// pickAutoSource
// ---------------------------------------------------------------------------
describe('pickAutoSource (V-valley)', () => {
  it('walks upstream from the outlet to the valley source row, not the outlet row', () => {
    const mask = fullMask(valley);
    const hydro = computeHydroField(valley, mask);
    const source = pickAutoSource(valley, mask, hydro);

    // The thalweg drains north (outlet at row 0), so the main-channel
    // headwater sits at the upstream end: the last row.
    expect(source.row).toBe(VH - 1);
    expect(source.row).not.toBe(0);
    expect(source.col).toBeGreaterThanOrEqual(0);
    expect(source.col).toBeLessThan(VW);
    expect(mask[source.row * VW + source.col]).toBe(1);
  });

  it('also ends on the source row when the outer columns are unmasked', () => {
    const mask = fullMask(valley);
    for (let row = 0; row < VH; row += 1) {
      mask[row * VW + 0] = 0;
      mask[row * VW + VW - 1] = 0;
    }
    const hydro = computeHydroField(valley, mask);
    const source = pickAutoSource(valley, mask, hydro);
    expect(source.row).toBe(VH - 1);
    expect(source.col).toBeGreaterThanOrEqual(1);
    expect(source.col).toBeLessThanOrEqual(5);
  });

  it('throws for a mask with no valid cells', () => {
    const hydro = computeHydroField(valley, new Uint8Array(VW * VH));
    expect(() => pickAutoSource(valley, new Uint8Array(VW * VH), hydro)).toThrow();
  });
});
