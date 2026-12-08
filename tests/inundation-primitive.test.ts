// tests/inundation-primitive.test.ts — render-cell batching rules (Task 11).
//
// Contract (plan Task 11 + binding global constraints):
//   - buildRenderCells(grid, mask, maxCells = 20000):
//     * mask count <= maxCells: 1:1 cells — one RenderCell per masked source
//       cell, members exactly [that cell's full-grid index], rectangle exactly
//       the source cell's bounds (west + c*dx .. west + (c+1)*dx,
//       north - (r+1)*dy .. north - r*dy, row 0 = north).
//     * mask count > maxCells: merge into 2^k x 2^k blocks of source cells with
//       the SMALLEST k >= 1 whose block count ceil(width/2^k) * ceil(height/2^k)
//       <= maxCells; emit only blocks holding >= 1 masked cell; a block's
//       rectangle is the union of its member cells' rectangles (edge blocks
//       clamp to the grid); members are the block's masked indices in scan
//       order.
//     * all-zero mask: [].
//   - Emitted cell count is always <= maxCells, members partition the masked
//     index set exactly (total == mask count, each index once), and every
//     rectangle stays inside the grid bbox.
//
// InundationPrimitive itself is browser-only (Cesium viewer/scene) and is
// covered by typecheck + build evidence plus the Task 15 smoke pass, per the
// brief.
import { describe, expect, it } from 'vitest';
import { buildRenderCells } from '../src/render/inundation-primitive';
import type { DemGrid } from '../src/engine/dem-grid';

/** Uniform synthetic grid: `width` x `height` over a degree bbox, flat 0 m. */
function makeGrid(width: number, height: number): DemGrid {
  return {
    width,
    height,
    west: 114,
    south: 30,
    east: 114 + width * 0.001,
    north: 30 + height * 0.001,
    elevations: new Float32Array(width * height),
  };
}

/** Mask that flags every cell in [row0, row1) x [col0, col1). */
function blockMask(grid: DemGrid, row0: number, row1: number, col0: number, col1: number): Uint8Array {
  const mask = new Uint8Array(grid.width * grid.height);
  for (let r = row0; r < row1; r += 1) {
    for (let c = col0; c < col1; c += 1) mask[r * grid.width + c] = 1;
  }
  return mask;
}

/** Expected rectangle of one source cell (row 0 = north, area registration). */
function cellRect(grid: DemGrid, index: number): { west: number; south: number; east: number; north: number } {
  const dx = (grid.east - grid.west) / grid.width;
  const dy = (grid.north - grid.south) / grid.height;
  const r = Math.floor(index / grid.width);
  const c = index % grid.width;
  return {
    west: grid.west + c * dx,
    east: grid.west + (c + 1) * dx,
    north: grid.north - r * dy,
    south: grid.north - (r + 1) * dy,
  };
}

/** Every emitted rectangle must sit inside the grid bbox (with fp tolerance). */
function allRectsWithinBbox(cells: ReturnType<typeof buildRenderCells>, grid: DemGrid): boolean {
  const eps = 1e-12;
  return cells.every(
    (cell) =>
      cell.west >= grid.west - eps && cell.east <= grid.east + eps
      && cell.south >= grid.south - eps && cell.north <= grid.north + eps,
  );
}

describe('buildRenderCells', () => {
  it('10000-cell mask under maxCells stays 1:1: exactly 10000 cells, members all length 1, exact rectangles', () => {
    const grid = makeGrid(200, 200);
    const mask = blockMask(grid, 0, 100, 0, 100); // 100 x 100 = 10000 masked
    expect(mask.reduce((s, v) => s + v, 0)).toBe(10000);

    const cells = buildRenderCells(grid, mask);

    expect(cells.length).toBe(10000);
    let prev = -1;
    for (const cell of cells) {
      expect(cell.members.length).toBe(1);
      const idx = cell.members[0];
      expect(idx).toBeGreaterThan(prev); // scan order, one cell per masked index
      prev = idx;
      const rect = cellRect(grid, idx);
      expect(cell.west).toBeCloseTo(rect.west, 12);
      expect(cell.east).toBeCloseTo(rect.east, 12);
      expect(cell.south).toBeCloseTo(rect.south, 12);
      expect(cell.north).toBeCloseTo(rect.north, 12);
    }
    expect(prev).toBe(99 * 200 + 99); // last masked index of the 100x100 block
  });

  it('~60000-cell mask merges: cells <= 20000, members total == mask count, partition exact, rects within bbox', () => {
    const grid = makeGrid(300, 300);
    const mask = blockMask(grid, 0, 300, 0, 200); // 200 x 300 = 60000 masked
    const maskCount = 60000;
    expect(mask.reduce((s, v) => s + v, 0)).toBe(maskCount);

    const cells = buildRenderCells(grid, mask);

    expect(cells.length).toBeLessThanOrEqual(20000);
    // Smallest-k rule, total-block-count reading: k=1 -> 150*150 = 22500 > 20000,
    // k=2 -> 75*75 = 5625 <= 20000, so 4x4-cell blocks. The masked region
    // (block cols 0..49, all 75 block rows) lights up 50 * 75 = 3750 blocks.
    expect(cells.length).toBe(3750);

    let totalMembers = 0;
    const seen = new Uint32Array(grid.width * grid.height); // coverage counter
    for (const cell of cells) {
      totalMembers += cell.members.length;
      expect(cell.members.length).toBeLessThanOrEqual(16); // 4x4 block max
      for (const idx of cell.members) {
        expect(mask[idx]).toBe(1); // only masked indices are members
        expect(seen[idx]).toBe(0); // each masked index in exactly one cell
        seen[idx] = 1;
      }
    }
    expect(totalMembers).toBe(maskCount);
    expect(allRectsWithinBbox(cells, grid)).toBe(true);
  });

  it('merged block rectangles are unions of member cells (a 4x4 interior block spans 4 cells wide/tall)', () => {
    const grid = makeGrid(300, 300);
    const mask = blockMask(grid, 0, 300, 0, 200);
    const cells = buildRenderCells(grid, mask);

    const dx = (grid.east - grid.west) / grid.width;
    const dy = (grid.north - grid.south) / grid.height;
    const interior = cells.find((cell) => cell.members.length === 16
      && cell.members[0] > grid.width && cell.members[0] % grid.width >= 4)!;
    expect(interior).toBeDefined();
    expect(interior.east - interior.west).toBeCloseTo(4 * dx, 12);
    expect(interior.north - interior.south).toBeCloseTo(4 * dy, 12);
    const r0 = Math.floor(interior.members[0] / grid.width);
    const c0 = interior.members[0] % grid.width;
    const rect = {
      west: grid.west + c0 * dx,
      east: grid.west + (c0 + 4) * dx,
      north: grid.north - r0 * dy,
      south: grid.north - (r0 + 4) * dy,
    };
    expect(interior.west).toBeCloseTo(rect.west, 12);
    expect(interior.east).toBeCloseTo(rect.east, 12);
    expect(interior.north).toBeCloseTo(rect.north, 12);
    expect(interior.south).toBeCloseTo(rect.south, 12);
  });

  it('edge blocks clamp to the grid: 5x3 grid, maxCells=2 -> two 4x4 blocks (12 + 3 members)', () => {
    const grid = makeGrid(5, 3);
    const mask = blockMask(grid, 0, 3, 0, 5); // all 15 cells
    const cells = buildRenderCells(grid, mask, 2);

    // k=1: ceil(5/2)*ceil(3/2) = 6 > 2; k=2: ceil(5/4)*ceil(3/4) = 2 <= 2.
    expect(cells.length).toBe(2);
    const [a, b] = cells;
    expect(a.members.length).toBe(12); // rows 0..2 x cols 0..3 (height clamps)
    expect(b.members.length).toBe(3); // rows 0..2 x cols 4..4 (width clamps)

    const dx = (grid.east - grid.west) / grid.width;
    const dy = (grid.north - grid.south) / grid.height;
    expect(a.west).toBeCloseTo(grid.west, 12);
    expect(a.east).toBeCloseTo(grid.west + 4 * dx, 12);
    expect(a.north).toBeCloseTo(grid.north, 12);
    expect(a.south).toBeCloseTo(grid.north - 3 * dy, 12); // only 3 rows exist
    expect(b.west).toBeCloseTo(grid.west + 4 * dx, 12);
    expect(b.east).toBeCloseTo(grid.east, 12); // clamped to the east edge
    expect(b.south).toBeCloseTo(grid.south, 12);
    expect(allRectsWithinBbox(cells, grid)).toBe(true);
  });

  it('all-zero mask yields no cells', () => {
    const grid = makeGrid(10, 10);
    expect(buildRenderCells(grid, new Uint8Array(100))).toEqual([]);
  });

  it('mask count exactly equal to maxCells stays 1:1', () => {
    const grid = makeGrid(10, 10);
    const mask = blockMask(grid, 0, 2, 0, 2); // 4 masked, maxCells 4
    const cells = buildRenderCells(grid, mask, 4);
    expect(cells.length).toBe(4);
    expect(cells.every((cell) => cell.members.length === 1)).toBe(true);
  });

  it('throws RangeError when mask length does not match the grid', () => {
    const grid = makeGrid(10, 10);
    expect(() => buildRenderCells(grid, new Uint8Array(99))).toThrow(RangeError);
  });
});
