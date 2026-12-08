// tests/flood-engine.test.ts — routed-wave flood analysis core (Task 7).
//
// Toy grid per the brief: 5×40 flat-bed straight channel (mid-column bed=100,
// 110 flanks), cell size 0.001° at real coordinates (west=100, south=30) so
// the meters-per-degree approximation is exercised. The channel drains north
// (priority-flood parent chain toward the row-0 seed), so the headwater is
// (39, 2); runFloodAnalysis receives it explicitly.
//
//   - arrival grows monotonically along the channel at ≈ cellHeight / frontSpeed
//   - uphill flanks cost ~uphillPenalty× more per meter
//   - depthAt at the source at end-of-rise ≈ peakStageM (att = 1);
//     depthAt(cell, t < arrival) === 0; depthAt is a pure function
//   - stats: areaM2[0] === 0, volumeM3 non-decreasing through the rise,
//     maxDepthM peak ∈ (0, peakStageM]
//   - flowPaths ≥ 1 path, filled elevation non-increasing along each path
//   - depression grid: interior pit (95 amid 100/110) is filled to its spill
//     level, reached by the wave (finite arrival), wet at t = duration
//
// Mirrored implementation constants (documented choice): meters-per-degree
// lon = 111320 * cos(centerLat), lat = 110540; cell (r, c) center at
// (west + (c + 0.5) * dx, north - (r + 0.5) * dy).
import { describe, expect, it } from 'vitest';
import { NODATA, type DemGrid } from '../src/engine/dem-grid';
import { D8_OFFSETS, computeHydroField, pickAutoSource } from '../src/engine/hydro';
import {
  DEFAULT_PARAMS,
  depthAt,
  hydrographValue,
  runFloodAnalysis,
  type FloodResult,
} from '../src/engine/flood-engine';

const W = 5;
const H = 40;
const MID = 2;
const DX = 0.001;
const DY = 0.001;
const WEST = 100.0;
const SOUTH = 30.0;
const EAST = WEST + W * DX;
const NORTH = SOUTH + H * DY;

const CELL_W_M = DX * 111320 * Math.cos(((NORTH + SOUTH) / 2) * Math.PI / 180);
const CELL_H_M = DY * 110540;
const CELL_AREA_M2 = CELL_W_M * CELL_H_M;
const CHANNEL_STEP_S = CELL_H_M / DEFAULT_PARAMS.frontSpeedMps;

const idx = (row: number, col: number): number => row * W + col;
const fullMask = (): Uint8Array => new Uint8Array(W * H).fill(1);

function makeChannelGrid(pit?: { row: number; col: number; elev: number }): DemGrid {
  const elevations = new Float32Array(W * H);
  for (let row = 0; row < H; row += 1) {
    for (let col = 0; col < W; col += 1) {
      elevations[idx(row, col)] = col === MID ? 100 : 110;
    }
  }
  if (pit) elevations[idx(pit.row, pit.col)] = pit.elev;
  return { width: W, height: H, west: WEST, south: SOUTH, east: EAST, north: NORTH, elevations };
}

/** Cell (row, col) whose center is path[2m], path[2m+1]. */
function cellOfLonLat(lon: number, lat: number): { row: number; col: number } {
  return {
    row: Math.round((NORTH - lat) / DY - 0.5),
    col: Math.round((lon - WEST) / DX - 0.5),
  };
}

// ---------------------------------------------------------------------------
// hydrographValue + DEFAULT_PARAMS
// ---------------------------------------------------------------------------
describe('hydrographValue', () => {
  const p = { peakStageM: 2.5, riseSeconds: 45, holdSeconds: 30, fallSeconds: 90 };

  it('is the piecewise-linear rise-hold-fall stage; t < 0 → 0', () => {
    expect(hydrographValue(p, -1)).toBe(0);
    expect(hydrographValue(p, -0.001)).toBe(0);
    expect(hydrographValue(p, 0)).toBe(0);
    expect(hydrographValue(p, 22.5)).toBeCloseTo(1.25, 10); // mid-rise
    expect(hydrographValue(p, 45)).toBe(2.5); // end of rise
    expect(hydrographValue(p, 60)).toBe(2.5); // hold
    expect(hydrographValue(p, 75)).toBe(2.5); // start of fall
    expect(hydrographValue(p, 120)).toBeCloseTo(1.25, 10); // mid-fall
    expect(hydrographValue(p, 165)).toBe(0); // end of fall
    expect(hydrographValue(p, 300)).toBe(0);
  });
});

describe('DEFAULT_PARAMS', () => {
  it('matches the Global Constraints values', () => {
    expect(DEFAULT_PARAMS).toEqual({
      peakStageM: 2.5,
      riseSeconds: 45,
      holdSeconds: 30,
      fallSeconds: 90,
      frontSpeedMps: 4,
      uphillPenalty: 25,
      attenuationFloor: 0.15,
    });
  });
});

// ---------------------------------------------------------------------------
// Main toy grid: routed wave from the explicit headwater source
// ---------------------------------------------------------------------------
describe('runFloodAnalysis (5x40 flat channel)', () => {
  const grid = makeChannelGrid();
  const mask = fullMask();
  const hydro = computeHydroField(grid, mask);
  const SRC = { row: H - 1, col: MID };
  const srcIdx = idx(SRC.row, SRC.col);
  const res = runFloodAnalysis(grid, mask, hydro, SRC, DEFAULT_PARAMS);

  it('returns the grid frame, masked cells, and a copied bed', () => {
    expect(res.dtSeconds).toBe(0.5);
    expect(res.grid).toEqual({ width: W, height: H, west: WEST, south: SOUTH, east: EAST, north: NORTH });
    expect(res.maskedIndices.length).toBe(W * H);
    for (let i = 0; i < W * H; i += 1) {
      expect(res.maskedIndices.includes(i)).toBe(mask[i] === 1);
    }
    expect(res.bedElevation).not.toBe(grid.elevations);
    expect(res.bedElevation.length).toBe(W * H);
    expect(Array.from(res.bedElevation)).toEqual(Array.from(grid.elevations));
  });

  it('reports the source cell with its center coordinates, arrival 0, attenuation 1', () => {
    expect(res.sourceCell.row).toBe(SRC.row);
    expect(res.sourceCell.col).toBe(SRC.col);
    expect(res.sourceCell.lon).toBeCloseTo(WEST + (SRC.col + 0.5) * DX, 10);
    expect(res.sourceCell.lat).toBeCloseTo(NORTH - (SRC.row + 0.5) * DY, 10);
    expect(res.arrivalSeconds[srcIdx]).toBe(0);
    expect(res.attenuation[srcIdx]).toBe(1);
  });

  it('grows arrival monotonically along the channel at ~cellHeight/frontSpeed (±20%)', () => {
    for (let row = 1; row < H; row += 1) {
      // The source is the row-39 headwater, so arrival falls toward it:
      // arrival[row] < arrival[row-1] means strictly increasing downstream.
      expect(res.arrivalSeconds[idx(row, MID)]).toBeLessThan(res.arrivalSeconds[idx(row - 1, MID)]);
    }
    for (let row = 1; row < H; row += 1) {
      const step = res.arrivalSeconds[idx(row - 1, MID)] - res.arrivalSeconds[idx(row, MID)];
      expect(step).toBeGreaterThan(0.8 * CHANNEL_STEP_S);
      expect(step).toBeLessThan(1.2 * CHANNEL_STEP_S);
    }
  });

  it('makes uphill flank arrivals much later than the channel (uphillPenalty)', () => {
    for (let row = 0; row < H; row += 1) {
      expect(Number.isFinite(res.arrivalSeconds[idx(row, MID + 1)])).toBe(true);
      expect(res.arrivalSeconds[idx(row, MID + 1)]).toBeGreaterThan(res.arrivalSeconds[idx(row, MID)]);
    }
    // First hop out of the source: flat channel costs CHANNEL_STEP_S, the
    // uphill cardinal flank hop costs ~uphillPenalty x more.
    expect(res.arrivalSeconds[idx(H - 1, MID + 1)]).toBeGreaterThan(
      15 * CHANNEL_STEP_S,
    );
  });

  it('depthAt: source at end-of-rise = peakStageM; t < arrival → 0', () => {
    expect(depthAt(res, srcIdx, DEFAULT_PARAMS.riseSeconds)).toBeCloseTo(DEFAULT_PARAMS.peakStageM, 6);
    expect(depthAt(res, idx(20, MID), 100)).toBe(0); // arrival ≈ 19 * 27.6 > 100
    expect(depthAt(res, idx(0, MID), 1077)).toBe(0); // arrival(0,2) ≈ 1077.8
    expect(res.attenuation[srcIdx]).toBe(1);
  });

  it('depthAt is a pure function (seek backwards: t=100 then t=10)', () => {
    const at100 = depthAt(res, srcIdx, 100); // fall limb: (1 - 25/90) * 2.5
    expect(at100).toBeCloseTo((1 - 25 / 90) * DEFAULT_PARAMS.peakStageM, 6);
    const at10After = depthAt(res, srcIdx, 10); // must NOT be affected by the earlier call
    const at10Fresh = res.attenuation[srcIdx]
      * Math.max(0, hydrographValue(res.sourceStage, 10 - res.arrivalSeconds[srcIdx]));
    expect(at10After).toBeCloseTo(at10Fresh, 7);
    expect(at10After).toBeCloseTo((10 / 45) * DEFAULT_PARAMS.peakStageM, 6);
  });

  it('precomputes stats per dtSeconds step (t=0 and t=duration included)', () => {
    const steps = Math.floor(res.durationSeconds / res.dtSeconds) + 1;
    expect(res.stats.timeSeconds.length).toBe(steps);
    expect(res.stats.areaM2.length).toBe(steps);
    expect(res.stats.volumeM3.length).toBe(steps);
    expect(res.stats.maxDepthM.length).toBe(steps);
    expect(res.stats.timeSeconds[0]).toBe(0);
    expect(res.stats.timeSeconds[steps - 1]).toBeLessThanOrEqual(res.durationSeconds);
    expect(res.stats.timeSeconds[steps - 1]).toBeGreaterThan(res.durationSeconds - 1);
  });

  it('durationSeconds = max(rise+hold+fall, maxArrival + hold + 10)', () => {
    let maxArrival = 0;
    for (let j = 0; j < res.maskedIndices.length; j += 1) {
      const a = res.arrivalSeconds[res.maskedIndices[j]];
      if (Number.isFinite(a) && a > maxArrival) maxArrival = a;
    }
    const expected = Math.max(
      DEFAULT_PARAMS.riseSeconds + DEFAULT_PARAMS.holdSeconds + DEFAULT_PARAMS.fallSeconds,
      maxArrival + DEFAULT_PARAMS.holdSeconds + 10,
    );
    expect(res.durationSeconds).toBeGreaterThan(165); // arrival-driven branch
    expect(res.durationSeconds).toBeCloseTo(expected, 6);
  });

  it('stats: areaM2[0] = 0, first step = one wet source cell, volume monotone through the rise', () => {
    expect(res.stats.areaM2[0]).toBe(0);
    expect(res.stats.volumeM3[0]).toBe(0);
    expect(res.stats.maxDepthM[0]).toBe(0);
    expect(res.stats.areaM2[1]).toBeCloseTo(CELL_AREA_M2, 0); // t = 0.5: only the source is wet
    expect(res.stats.volumeM3[1]).toBeGreaterThan(0);

    const riseSteps = Math.floor(DEFAULT_PARAMS.riseSeconds / res.dtSeconds);
    for (let s = 1; s < riseSteps; s += 1) {
      expect(res.stats.volumeM3[s + 1]).toBeGreaterThanOrEqual(res.stats.volumeM3[s]);
    }
  });

  it('stats: maxDepthM peaks within (0, peakStageM] and reaches peakStageM during hold', () => {
    const peak = Math.max(...Array.from(res.stats.maxDepthM));
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(DEFAULT_PARAMS.peakStageM);
    expect(peak).toBeCloseTo(DEFAULT_PARAMS.peakStageM, 6); // att(source) = 1
  });

  it('produces 1..16 flowPaths that follow d8 downstream over non-increasing filled', () => {
    expect(res.flowPaths.length).toBeGreaterThanOrEqual(1);
    expect(res.flowPaths.length).toBeLessThanOrEqual(16);

    const threshold = Math.max(20, 0.02 * res.maskedIndices.length);
    for (const path of res.flowPaths) {
      expect(path.length).toBeGreaterThanOrEqual(4); // ≥ 2 points
      expect(path.length % 2).toBe(0);

      let prevFilled = Infinity;
      for (let m = 0; m < path.length / 2; m += 1) {
        const lon = path[2 * m];
        const lat = path[2 * m + 1];
        expect(lon).toBeGreaterThanOrEqual(WEST);
        expect(lon).toBeLessThanOrEqual(EAST);
        expect(lat).toBeGreaterThanOrEqual(SOUTH);
        expect(lat).toBeLessThanOrEqual(NORTH);

        const { row, col } = cellOfLonLat(lon, lat);
        const cell = idx(row, col);
        expect(mask[cell]).toBe(1);
        if (m === 0) {
          expect(hydro.flowAcc[cell]).toBeGreaterThanOrEqual(threshold); // starts on a channel cell
          expect(hydro.flowAcc[cell]).toBeGreaterThan(0);
        }
        expect(hydro.filled[cell]).toBeLessThanOrEqual(prevFilled); // non-increasing
        prevFilled = hydro.filled[cell];

        if (m + 1 < path.length / 2) {
          const nxt = cellOfLonLat(path[2 * (m + 1)], path[2 * (m + 1) + 1]);
          const k = hydro.d8[cell];
          expect(k).toBeGreaterThanOrEqual(0); // interior steps flow downstream
          expect(row + D8_OFFSETS[k][0]).toBe(nxt.row);
          expect(col + D8_OFFSETS[k][1]).toBe(nxt.col);
        }
      }
      // The path ends at a d8 sink (or where the receiver leaves the mask).
      const last = cellOfLonLat(path[path.length - 2], path[path.length - 1]);
      const kLast = hydro.d8[idx(last.row, last.col)];
      if (kLast >= 0) {
        const receiver = idx(last.row + D8_OFFSETS[kLast][0], last.col + D8_OFFSETS[kLast][1]);
        expect(mask[receiver]).toBe(0);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// pickAutoSource as the flood source (loose: near the channel head)
// ---------------------------------------------------------------------------
describe('runFloodAnalysis (auto source)', () => {
  const grid = makeChannelGrid();
  const mask = fullMask();
  const hydro = computeHydroField(grid, mask);

  it('picks a cell near the main-channel head (row range, not exact column)', () => {
    const auto = pickAutoSource(grid, mask, hydro);
    expect(auto.row).toBeGreaterThanOrEqual(H - 3); // headwater end of the channel
    expect(auto.row).toBeLessThan(H);
    expect(auto.col).toBeGreaterThanOrEqual(0);
    expect(auto.col).toBeLessThan(W);
    expect(mask[idx(auto.row, auto.col)]).toBe(1);

    const res = runFloodAnalysis(grid, mask, hydro, auto, DEFAULT_PARAMS);
    expect(res.arrivalSeconds[idx(auto.row, auto.col)]).toBe(0);
    expect(res.attenuation[idx(auto.row, auto.col)]).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Depression: interior pit is filled and wetted once the wave arrives
// ---------------------------------------------------------------------------
describe('runFloodAnalysis (depression)', () => {
  const PIT = { row: 2, col: 1, elev: 95 };
  const grid = makeChannelGrid(PIT);
  const mask = fullMask();
  const hydro = computeHydroField(grid, mask);
  // Long fall limb so the hydrograph still carries water at t = duration
  // (otherwise the flash wave has already drained past an early pit).
  const params = { ...DEFAULT_PARAMS, fallSeconds: 3000 };
  const res = runFloodAnalysis(grid, mask, hydro, { row: H - 1, col: MID }, params);
  const pitIdx = idx(PIT.row, PIT.col);

  it('priority-flood has filled the interior pit to its spill level', () => {
    expect(grid.elevations[pitIdx]).toBe(95);
    expect(hydro.filled[pitIdx]).toBeGreaterThan(95);
    expect(hydro.filled[pitIdx]).toBe(100); // spills into the 100 channel
  });

  it('the wave reaches the pit (finite arrival) and wets it at t = duration', () => {
    expect(Number.isFinite(res.arrivalSeconds[pitIdx])).toBe(true);
    expect(res.arrivalSeconds[pitIdx]).toBeGreaterThan(0);
    expect(depthAt(res, pitIdx, res.durationSeconds)).toBeGreaterThan(0);
  });

  it('duration takes the rise+hold+fall branch when it outlasts arrivals', () => {
    expect(res.durationSeconds).toBe(45 + 30 + 3000);
  });
});

// ---------------------------------------------------------------------------
// Outside-mask cells stay dry
// ---------------------------------------------------------------------------
describe('runFloodAnalysis (outside-mask cells)', () => {
  const grid = makeChannelGrid();
  const mask = fullMask();
  for (let row = 0; row < H; row += 1) mask[idx(row, W - 1)] = 0; // drop the east flank
  const hydro = computeHydroField(grid, mask);
  const res = runFloodAnalysis(grid, mask, hydro, { row: H - 1, col: MID }, DEFAULT_PARAMS);

  it('excludes unmasked cells and keeps them dry (arrival Infinity, attenuation 0)', () => {
    expect(res.maskedIndices.length).toBe(W * H - H);
    for (let row = 0; row < H; row += 1) {
      expect(res.arrivalSeconds[idx(row, W - 1)]).toBe(Infinity);
      expect(res.attenuation[idx(row, W - 1)]).toBe(0);
      expect(depthAt(res, idx(row, W - 1), 10000)).toBe(0); // no NaN either
    }
  });
});

// ---------------------------------------------------------------------------
// Invalid inputs
// ---------------------------------------------------------------------------
describe('runFloodAnalysis / depthAt (invalid inputs)', () => {
  const grid = makeChannelGrid();
  const mask = fullMask();
  const hydro = computeHydroField(grid, mask);

  it('throws on a mask length mismatch', () => {
    expect(() => runFloodAnalysis(grid, new Uint8Array(3), hydro, { row: 39, col: 2 }, DEFAULT_PARAMS)).toThrow(
      RangeError,
    );
  });

  it('throws on an out-of-bounds or unmasked source', () => {
    expect(() => runFloodAnalysis(grid, mask, hydro, { row: -1, col: 2 }, DEFAULT_PARAMS)).toThrow(RangeError);
    expect(() => runFloodAnalysis(grid, mask, hydro, { row: 40, col: 2 }, DEFAULT_PARAMS)).toThrow(RangeError);
    expect(() => runFloodAnalysis(grid, mask, hydro, { row: 0, col: 7 }, DEFAULT_PARAMS)).toThrow(RangeError);
    const holed = fullMask();
    holed[idx(0, 4)] = 0;
    expect(() => runFloodAnalysis(grid, holed, hydro, { row: 0, col: 4 }, DEFAULT_PARAMS)).toThrow(/source/);
  });

  it('throws on a NODATA source and on depthAt index out of range', () => {
    const nodataGrid = makeChannelGrid();
    nodataGrid.elevations[idx(39, 2)] = NODATA;
    const nodataHydro = computeHydroField(nodataGrid, fullMask());
    expect(() => runFloodAnalysis(nodataGrid, fullMask(), nodataHydro, { row: 39, col: 2 }, DEFAULT_PARAMS)).toThrow(
      /source/,
    );

    const res = runFloodAnalysis(grid, mask, hydro, { row: 39, col: 2 }, DEFAULT_PARAMS);
    expect(() => depthAt(res, -1, 10)).toThrow(RangeError);
    expect(() => depthAt(res, W * H, 10)).toThrow(RangeError);
    expect(() => depthAt(res as FloodResult, 1.5, 10)).toThrow(RangeError);
  });
});
