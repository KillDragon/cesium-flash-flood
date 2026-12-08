// tests/rasterize.test.ts — polygon rasterization onto a DemGrid (Task 5).
//
// Coverage per brief: a synthetic 10x10 grid (all cells 100 m, 1-degree cells,
// bbox [0,10]x[0,10]) and axis-aligned / triangle / concave (L-shaped) rings.
// Fidelity is asserted by comparing the mask count against the shoelace area
// divided by the cell area (tolerance ±10%). Geometry notes:
//   - cell (row, col) center sits at (west + (col+0.5)*dx, north - (row+0.5)*dy)
//     so with this bbox: lon = col + 0.5, lat = 9.5 - row.
//   - all vertex latitudes are integers while scanline latitudes are
//     half-integers, so no scanline ever passes through a vertex.
import { describe, expect, it } from 'vitest';
import { NODATA, type DemGrid } from '../src/engine/dem-grid';
import { rasterizePolygon, type LonLat } from '../src/engine/rasterize';

const W = 10;
const H = 10;
const CELL_AREA = ((10 - 0) / W) * ((10 - 0) / H); // 1 deg^2 per cell

function makeGrid(nodataIndex = -1): DemGrid {
  const elevations = new Float32Array(W * H).fill(100);
  if (nodataIndex >= 0) elevations[nodataIndex] = NODATA;
  return { width: W, height: H, west: 0, south: 0, east: 10, north: 10, elevations };
}

function shoelaceArea(ring: LonLat[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function countOnes(mask: Uint8Array): number {
  let count = 0;
  for (const value of mask) count += value;
  return count;
}

/** Asserts the ±10% shoelace-vs-count fidelity required by the brief. */
function expectCount(mask: Uint8Array, ring: LonLat[]): number {
  const expectedCells = shoelaceArea(ring) / CELL_AREA;
  const count = countOnes(mask);
  expect(Math.abs(count - expectedCells) / expectedCells).toBeLessThanOrEqual(0.1);
  return count;
}

describe('rasterizePolygon (area fidelity, flat 10x10 grid)', () => {
  const grid = makeGrid();

  it('marks exactly the one cell covered by a unit square', () => {
    // lon [2,3] x lat [3,4]: the only cell center inside is (2.5, 3.5)
    // → col 2, row 9.5 - 3.5 = 6 → index 62.
    const ring: LonLat[] = [[2, 3], [3, 3], [3, 4], [2, 4]];
    const mask = rasterizePolygon(grid, ring);

    expect(mask).toBeInstanceOf(Uint8Array);
    expect(mask.length).toBe(W * H);
    expect(countOnes(mask)).toBe(1);
    expect(mask[6 * W + 2]).toBe(1);
  });

  it('fills a right triangle within ±10% of its shoelace area', () => {
    const ring: LonLat[] = [[0, 0], [10, 0], [0, 9]];
    const count = expectCount(rasterizePolygon(grid, ring), ring);
    expect(count).toBe(45); // exact: 9+8+...+1 centers under the hypotenuse
  });

  it('handles a concave L-shaped polygon within ±10% of its shoelace area', () => {
    const ring: LonLat[] = [[1, 1], [7, 1], [7, 4], [4, 4], [4, 7], [1, 7]];
    const mask = rasterizePolygon(grid, ring);
    const count = expectCount(mask, ring);
    expect(count).toBe(27); // 6x3 bottom bar + 3x3 left column

    // Concavity really excludes the notch: center (5.5, 5.5) → row 4, col 5
    // sits in the cut-out corner, while (2.5, 5.5) → row 4, col 2 is inside
    // the vertical bar.
    expect(mask[4 * W + 5]).toBe(0);
    expect(mask[4 * W + 2]).toBe(1);
  });

  it('leaves every cell outside the polygon at 0', () => {
    const ring: LonLat[] = [[2, 3], [3, 3], [3, 4], [2, 4]];
    const mask = rasterizePolygon(grid, ring);
    expect(countOnes(mask)).toBe(1);
    for (let i = 0; i < mask.length; i += 1) {
      expect(mask[i]).toBe(i === 6 * W + 2 ? 1 : 0);
    }
  });
});

describe('rasterizePolygon (NODATA exclusion)', () => {
  it('clears the mask over a NODATA cell covered by the polygon', () => {
    // NODATA punched at row 4, col 5 (center 5.5, 5.5) → index 45.
    const grid = makeGrid(4 * W + 5);
    // lon [3,7] x lat [4,7] covers rows 3..5 x cols 3..6 = 12 cells.
    const ring: LonLat[] = [[3, 4], [7, 4], [7, 7], [3, 7]];
    const mask = rasterizePolygon(grid, ring);

    expect(mask[4 * W + 5]).toBe(0);
    expect(countOnes(mask)).toBe(11);
    expect(mask[3 * W + 3]).toBe(1); // a valid covered neighbor stays on
  });
});

describe('rasterizePolygon (degenerate rings)', () => {
  const grid = makeGrid();

  it('returns an all-zero mask for rings with fewer than 3 vertices', () => {
    for (const ring of [[], [[5, 5]], [[1, 1], [2, 2]]] as LonLat[][]) {
      const mask = rasterizePolygon(grid, ring);
      expect(mask).toBeInstanceOf(Uint8Array);
      expect(mask.length).toBe(W * H);
      expect(countOnes(mask)).toBe(0);
    }
  });
});
