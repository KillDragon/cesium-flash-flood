// tests/analysis-service.test.ts — analysis service orchestration (Task 8).
//
// Per controller ruling R11 the tests write their OWN synthetic int16
// EPSG:4326 GeoTIFF (60x60, real relief) into git-ignored tools/.cache/ and
// drive runAnalysis through a file:// URL; the scene fixtures of
// public/assets/dem/ belong to Task 3 and are never read here.
//
// Synthetic terrain (cell 0.001°, west=109, south=36, row 0 = north):
//   - straight V-valley channel along col 30, bed 200 - row (drops 1 m per
//     row, drains southward), flanks rising +2 m per cell away from the
//     channel. With that bed slope every flank cell's steepest descent is the
//     SE/SW DIAGONAL into the channel one row south, so no cell drains into
//     the channel head: pickAutoSource's upstream walk terminates exactly at
//     the northmost masked channel cell (Task 6 carry-forward).
//   - FLAT high plateau on cols 0..7 (260 m), strictly above its flank
//     neighbor at every row, so masked plateau cells in cols <= 6 have no
//     lower masked 8-neighbor on the filled surface — and the interior ones
//     that receive no flow keep flowAcc === 1: exactly the precondition of
//     the pinned manual-source error string.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeArrayBuffer } from 'geotiff';
import { loadDemGrid } from '../src/engine/dem-grid';
import { rasterizePolygon, type LonLat } from '../src/engine/rasterize';
import { D8_OFFSETS, computeHydroField } from '../src/engine/hydro';
import {
  runAnalysis,
  type AnalyzeRequest,
  type AnalyzeResponse,
} from '../src/engine/analysis-service';

const W = 60;
const H = 60;
const DX = 0.001;
const DY = 0.001;
const WEST = 109.0;
const SOUTH = 36.0;
const EAST = WEST + W * DX;
const NORTH = SOUTH + H * DY;
const CHANNEL_COL = 30;
const PLATEAU_COLS = 8; // cols 0..7 form the flat 260 m plateau
const PLATEAU_ELEV = 260;

function synthElevation(row: number, col: number): number {
  if (col < PLATEAU_COLS) return PLATEAU_ELEV;
  const bed = 200 - row; // channel bed, dropping 1 m per row southward
  return bed + 2 * Math.abs(col - CHANNEL_COL);
}

const CACHE_DIR = path.join(
  fileURLToPath(new URL('..', import.meta.url)),
  'tools',
  '.cache',
);
const MAIN_TIF = path.join(CACHE_DIR, 'task8-analysis-synthetic.tif');
const PROBE_TIF = path.join(CACHE_DIR, 'task8-cache-probe.tif');
const MAIN_URL = pathToFileURL(MAIN_TIF).href;
const PROBE_URL = pathToFileURL(PROBE_TIF).href;

function writeSyntheticTif(file: string): Promise<void> {
  const values = new Int16Array(W * H);
  for (let row = 0; row < H; row += 1) {
    for (let col = 0; col < W; col += 1) {
      values[row * W + col] = synthElevation(row, col);
    }
  }
  // geotiff 3.0.5 writeArrayBuffer cannot encode Int16Array samples (they
  // silently become doubles) — spell the same bits as a uint16 view and force
  // SampleFormat=2; see tests/dem-grid.test.ts and tools/prepare-dem.mjs.
  const bytes = writeArrayBuffer(new Uint16Array(values.buffer), {
    width: W,
    height: H,
    SampleFormat: [2],
    ModelPixelScale: [DX, DY, 0],
    ModelTiepoint: [0, 0, 0, WEST, NORTH, 0],
    GeographicTypeGeoKey: 4326,
    GTModelTypeGeoKey: 2,
    GTRasterTypeGeoKey: 1,
    GeogCitationGeoKey: 'WGS 84',
    GDAL_NODATA: '-32768',
  });
  return mkdir(path.dirname(file), { recursive: true }).then(() =>
    writeFile(file, new Uint8Array(bytes)),
  );
}

// Right-trapezoid ring over the valley plus the plateau edge: covers the
// whole channel (col 30) for rows ~10..52 and plateau cols 5..7.
const RING: LonLat[] = [
  [WEST + 5 * DX, SOUTH + 10 * DY],
  [WEST + 52 * DX, SOUTH + 8 * DY],
  [WEST + 52 * DX, SOUTH + 55 * DY],
  [WEST + 5 * DX, SOUTH + 52 * DY],
];

function analyzeRequest(overrides: Partial<AnalyzeRequest>): AnalyzeRequest {
  return { type: 'analyze', demUrl: MAIN_URL, ring: RING, mode: 'auto', ...overrides };
}

/** Fails the test with the error message when the response is not a result. */
function expectResult(res: AnalyzeResponse) {
  if (res.type !== 'result') throw new Error(`expected result, got error: ${res.message}`);
  return res.result;
}

// Shared fixtures computed once in beforeAll from the PUBLIC engine APIs:
// the expected rasterization of RING, and a plateau cell satisfying the
// manual-source error precondition (flowAcc === 1, no lower masked neighbor).
let expectedMask: Uint8Array;
let plateauSource: LonLat;

beforeAll(async () => {
  await writeSyntheticTif(MAIN_TIF);
  await writeSyntheticTif(PROBE_TIF);

  const grid = await loadDemGrid(MAIN_URL);
  const mask = rasterizePolygon(grid, RING);
  expectedMask = mask;

  const hydro = computeHydroField(grid, mask);
  let found: { row: number; col: number } | null = null;
  for (let row = 0; row < H && !found; row += 1) {
    for (let col = 0; col < W && !found; col += 1) {
      const i = row * W + col;
      if (mask[i] !== 1 || col >= PLATEAU_COLS) continue;
      if (hydro.flowAcc[i] !== 1) continue;
      let lower = false;
      for (let k = 0; k < 8 && !lower; k += 1) {
        const r = row + D8_OFFSETS[k][0];
        const c = col + D8_OFFSETS[k][1];
        if (r < 0 || r >= H || c < 0 || c >= W) continue;
        const ni = r * W + c;
        if (mask[ni] === 1 && hydro.filled[ni] < hydro.filled[i]) lower = true;
      }
      if (!lower) found = { row, col };
    }
  }
  if (!found) {
    throw new Error('synthetic terrain must contain a flat-plateau manual-source candidate');
  }
  plateauSource = [WEST + (found.col + 0.5) * DX, NORTH - (found.row + 0.5) * DY];
});

describe('runAnalysis (auto mode, synthetic V-valley GeoTIFF)', () => {
  it('returns a result whose maskedIndices match the rasterized mask count', async () => {
    const result = expectResult(await runAnalysis(analyzeRequest({})));

    let expectedCount = 0;
    for (let i = 0; i < expectedMask.length; i += 1) expectedCount += expectedMask[i];
    expect(result.maskedIndices.length).toBe(expectedCount);
    for (let j = 0; j < result.maskedIndices.length; j += 1) {
      expect(expectedMask[result.maskedIndices[j]]).toBe(1);
    }
  });

  it('returns the grid frame of the loaded DEM', async () => {
    const result = expectResult(await runAnalysis(analyzeRequest({})));
    expect(result.grid).toEqual({ width: W, height: H, west: WEST, south: SOUTH, east: EAST, north: NORTH });
  });

  it('picks the auto source in/near the channel band (Task 6/7 carry-forward)', async () => {
    const result = expectResult(await runAnalysis(analyzeRequest({})));
    expect(Math.abs(result.sourceCell.col - CHANNEL_COL)).toBeLessThanOrEqual(1);
    // Upstream end of the channel (the ring's northmost channel row is 6),
    // not the outlet near the south edge (~row 51) — mirrors Task 6's
    // "upstream end row, not the outlet row" assertion.
    expect(result.sourceCell.row).toBeGreaterThanOrEqual(4);
    expect(result.sourceCell.row).toBeLessThanOrEqual(10);
  });
});

describe('runAnalysis error paths (pinned UI strings)', () => {
  it("masked cells < 50 → '淹没区域过小或不在有效地形内'", async () => {
    // 4x4 cells on the western flank — far below the 50-cell minimum.
    const smallRing: LonLat[] = [
      [WEST + 20 * DX, SOUTH + 20 * DY],
      [WEST + 24 * DX, SOUTH + 20 * DY],
      [WEST + 24 * DX, SOUTH + 24 * DY],
      [WEST + 20 * DX, SOUTH + 24 * DY],
    ];
    const res = await runAnalysis(analyzeRequest({ ring: smallRing }));
    expect(res).toEqual({ type: 'error', message: '淹没区域过小或不在有效地形内' });
  });

  it("manual source on the flat high plateau → '该区域无明显沟道，试试示例多边形'", async () => {
    const res = await runAnalysis(analyzeRequest({ mode: 'manual', manualSource: plateauSource }));
    expect(res).toEqual({ type: 'error', message: '该区域无明显沟道，试试示例多边形' });
  });
});

describe('DemGrid cache (per demUrl, module level)', () => {
  it('reuses the cached grid: a second run succeeds after the file is deleted', async () => {
    const first = expectResult(await runAnalysis(analyzeRequest({ demUrl: PROBE_URL })));
    expect(first.grid.width).toBe(W);

    await rm(PROBE_TIF); // a cache miss would now fail to load the DEM
    const second = expectResult(await runAnalysis(analyzeRequest({ demUrl: PROBE_URL })));
    expect(second.grid).toEqual(first.grid);
  });
});
