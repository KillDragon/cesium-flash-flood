// tests/dem-grid.test.ts — DemGrid loader + bilinear sampling (Task 4).
//
// Loader coverage uses a SYNTHETIC int16 EPSG:4326 GeoTIFF written into
// tools/.cache/ (git-ignored) per controller ruling R11: the scene fixtures
// belong to Task 3 (tests/dem-fixture.test.ts) and are never read here.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeArrayBuffer } from 'geotiff';
import { NODATA, elevationAt, loadDemGrid, type DemGrid } from '../src/engine/dem-grid';

// ---------------------------------------------------------------------------
// Synthetic GeoTIFF: 5 wide x 4 tall (non-square, to catch transposition),
// tied to a small loess-plateau-like bbox. Cell (2, 3) is punched as NODATA.
// ---------------------------------------------------------------------------
const W = 5;
const H = 4;
const BBOX = { west: 109.0, south: 36.0, east: 109.5, north: 36.4 };
const NODATA_CELL = { row: 2, col: 3 };

function synthValue(row: number, col: number): number {
  if (row === NODATA_CELL.row && col === NODATA_CELL.col) return NODATA;
  return 100 + row * 10 + col * 7;
}

const SYNTHETIC_TIF = path.join(
  fileURLToPath(new URL('..', import.meta.url)),
  'tools',
  '.cache',
  'task4-dem-grid-synthetic.tif',
);

beforeAll(async () => {
  // geotiff 3.0.5 writeArrayBuffer cannot encode Int16Array samples (they
  // silently become 8-byte doubles tagged int16 — see tools/prepare-dem.mjs).
  // Workaround: spell the same bits as a Uint16Array and force SampleFormat=2;
  // two's-complement int16 bits are identical to their uint16 spelling.
  const values = new Int16Array(W * H);
  for (let row = 0; row < H; row += 1) {
    for (let col = 0; col < W; col += 1) {
      values[row * W + col] = synthValue(row, col);
    }
  }
  const bytes = writeArrayBuffer(new Uint16Array(values.buffer), {
    width: W,
    height: H,
    SampleFormat: [2],
    ModelPixelScale: [(BBOX.east - BBOX.west) / W, (BBOX.north - BBOX.south) / H, 0],
    ModelTiepoint: [0, 0, 0, BBOX.west, BBOX.north, 0],
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2,
    GTRasterTypeGeoKey: 1,
    GeogCitationGeoKey: 'WGS 84',
    GDAL_NODATA: String(NODATA),
  });
  await mkdir(path.dirname(SYNTHETIC_TIF), { recursive: true });
  await writeFile(SYNTHETIC_TIF, new Uint8Array(bytes));
});

// ---------------------------------------------------------------------------
// elevationAt — bilinear sampling on a hand-made 4x4 grid.
// Cells are 1 deg wide/tall; cell (r, c) center sits at (c + 0.5, 3.5 - r).
// ---------------------------------------------------------------------------
const grid: DemGrid = {
  width: 4,
  height: 4,
  west: 0,
  south: 0,
  east: 4,
  north: 4,
  elevations: Float32Array.from([
    10, 20, 30, 40, // row 0 = north edge (lat band [3, 4])
    50, 60, 70, 80,
    90, 100, 110, 120,
    130, 140, 150, 160, // row 3 = south edge (lat band [0, 1])
  ]),
};

describe('elevationAt (bilinear sampling)', () => {
  it('exports the repo-wide NODATA sentinel', () => {
    expect(NODATA).toBe(-32768);
  });

  it('treats row 0 as the north edge', () => {
    expect(elevationAt(grid, 0.5, 3.5)).toBe(10); // top-left cell center
    expect(elevationAt(grid, 3.5, 0.5)).toBe(160); // bottom-right cell center
  });

  it('returns the exact cell value at a grid cell center', () => {
    expect(elevationAt(grid, 1.5, 2.5)).toBe(60);
    expect(elevationAt(grid, 2.5, 1.5)).toBe(110);
  });

  it('blends linearly between two neighboring cells', () => {
    expect(elevationAt(grid, 2.0, 2.5)).toBeCloseTo(65, 10); // avg(60, 70)
    expect(elevationAt(grid, 1.5, 2.0)).toBeCloseTo(80, 10); // avg(60, 100)
    expect(elevationAt(grid, 1.75, 2.5)).toBeCloseTo(62.5, 10); // 25% toward 70
    expect(elevationAt(grid, 2.5, 1.25)).toBeCloseTo(120, 10); // 25% toward 150
  });

  it('returns the mean of four cells at their shared corner', () => {
    expect(elevationAt(grid, 1.0, 2.0)).toBeCloseTo(75, 10); // avg(50, 60, 90, 100)
  });

  it('clamps bbox-border samples to the edge cells', () => {
    expect(elevationAt(grid, 0, 4)).toBe(10); // exact NW bbox corner
    expect(elevationAt(grid, 4, 0)).toBe(160); // exact SE bbox corner
  });

  it('returns NODATA outside the bbox', () => {
    expect(elevationAt(grid, -0.001, 2)).toBe(NODATA);
    expect(elevationAt(grid, 4.001, 2)).toBe(NODATA);
    expect(elevationAt(grid, 2, 4.001)).toBe(NODATA);
    expect(elevationAt(grid, 2, -0.001)).toBe(NODATA);
  });
});

describe('elevationAt (nodata handling)', () => {
  const holed: DemGrid = {
    width: 2,
    height: 2,
    west: 0,
    south: 0,
    east: 2,
    north: 2,
    elevations: Float32Array.from([10, 20, NODATA, 40]),
  };

  it('ignores NODATA neighbors that carry zero weight', () => {
    expect(elevationAt(holed, 0.5, 1.5)).toBe(10); // exact center of valid cell
    expect(elevationAt(holed, 1.5, 1.0)).toBeCloseTo(30, 10); // avg(20, 40)
  });

  it('returns NODATA when a positively-weighted neighbor is NODATA', () => {
    expect(elevationAt(holed, 1.0, 1.0)).toBe(NODATA); // four-cell corner
  });
});

// ---------------------------------------------------------------------------
// loadDemGrid — synthetic int16 GeoTIFF round-trip through the file:// path.
// ---------------------------------------------------------------------------
describe('loadDemGrid (synthetic int16 GeoTIFF)', () => {
  it('reads width/height/bbox/elevations and normalizes nodata to NODATA', async () => {
    const loaded = await loadDemGrid(pathToFileURL(SYNTHETIC_TIF).href);

    expect(loaded.width).toBe(W);
    expect(loaded.height).toBe(H);
    expect(loaded.west).toBeCloseTo(BBOX.west, 6);
    expect(loaded.south).toBeCloseTo(BBOX.south, 6);
    expect(loaded.east).toBeCloseTo(BBOX.east, 6);
    expect(loaded.north).toBeCloseTo(BBOX.north, 6);
    expect(loaded.elevations).toBeInstanceOf(Float32Array);
    expect(loaded.elevations.length).toBe(W * H);

    for (let row = 0; row < H; row += 1) {
      for (let col = 0; col < W; col += 1) {
        expect(loaded.elevations[row * W + col]).toBe(synthValue(row, col));
      }
    }
    expect(loaded.elevations[NODATA_CELL.row * W + NODATA_CELL.col]).toBe(NODATA);
  });

  it('keeps north-up row order (row 0 = north edge)', async () => {
    const loaded = await loadDemGrid(pathToFileURL(SYNTHETIC_TIF).href);
    const dx = (BBOX.east - BBOX.west) / W;
    const dy = (BBOX.north - BBOX.south) / H;

    // Sample the top-left and bottom-right cell centers through the public
    // API: a row flip between tif and grid would swap these two.
    expect(elevationAt(loaded, BBOX.west + 0.5 * dx, BBOX.north - 0.5 * dy)).toBeCloseTo(synthValue(0, 0), 6);
    expect(elevationAt(loaded, BBOX.west + (W - 0.5) * dx, BBOX.north - (H - 0.5) * dy)).toBeCloseTo(
      synthValue(H - 1, W - 1),
      6,
    );
  });
});
