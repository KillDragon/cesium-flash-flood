// src/engine/flood-engine.ts — routed-wave flood analysis core.
//
// Contract (plan Task 7 + Global Constraints):
//   - `runFloodAnalysis` routes a flood wave from `source` across the masked
//     cells with Dijkstra (index-based binary heap over typed arrays, keyed
//     (arrivalSeconds, cell index) so the traversal is deterministic). Only
//     "inside" cells participate: mask === 1 AND elevations !== NODATA (the
//     same definition as hydro.ts; rasterizePolygon already excludes NODATA).
//   - Edge cost: (edgeDistMeters / frontSpeedMps) * (uphill ? uphillPenalty : 1)
//     where "uphill" means hydro.filled[target] > hydro.filled[current] — the
//     wave prefers the filled surface's downhill directions.
//   - Meters approximation (fixed choice, used everywhere): meters-per-degree
//     longitude = 111320 * cos(grid center latitude), latitude = 110540; a D8
//     step along direction k spans sqrt((dc*cellWm)^2 + (dr*cellHm)^2) meters,
//     which is exactly D8_OFFSETS dist * cell size for square cells.
//   - arrivalSeconds[srcIdx] = 0 and attenuation[srcIdx] = 1 (pathLen 0 →
//     exp(0) = 1). Unreached (disconnected) and outside cells keep
//     arrival = Infinity / attenuation = 0 and never contribute to stats.
//   - attenuation[i] = max(attenuationFloor, exp(-pathLen[i] / (1.5 * maxPathLen)))
//     where pathLen accumulates METERS along the fastest (min-time) path and
//     maxPathLen is taken over the reached cells. A single-cell mask
//     (maxPathLen === 0) gets attenuation 1 (never 0/0 = NaN).
//   - durationSeconds = max(rise + hold + fall, maxArrival + hold + 10) with
//     maxArrival over REACHED cells only (Infinity never leaks into it).
//   - stats are precomputed for every dtSeconds step s = 0..floor(duration/dt)
//     (floor(duration/dt) + 1 samples, t = 0 included):
//     areaM2 = wet-cell count * cellAreaM2, volumeM3 = Σ depth * cellAreaM2,
//     maxDepthM = max depth; a cell is wet when depth > 0.
//   - flowPaths: channel cells are inside cells with
//     flowAcc >= max(20, 0.02 * maskCount); a path starts at a channel cell
//     with no channel cell upstream and follows d8 downstream until the
//     receiver leaves the mask or is a sink (-1). Paths that are full suffixes
//     of a longer path (tributaries that merged into it) are dropped; the
//     longest <= 16 remain, each a Float32Array [lon, lat, lon, lat, ...] of
//     cell centers ordered upstream → downstream.
//   - `depthAt` is a pure function of (result, index, tSeconds): no hidden
//     state, so time-cursor seeks backwards work. Out-of-range or non-integer
//     indices throw instead of leaking NaN.
import { NODATA, type DemGrid } from './dem-grid';
import { D8_OFFSETS, type HydroField } from './hydro';

/** Stage hydrograph shape: piecewise-linear rise → hold → fall (t < 0 → 0). */
export interface StageParams {
  peakStageM: number;
  riseSeconds: number;
  holdSeconds: number;
  fallSeconds: number;
}

/** Tunable parameters of the routed-wave model (Global Constraints defaults). */
export interface HydrographParams extends StageParams {
  frontSpeedMps: number;
  uphillPenalty: number;
  attenuationFloor: number;
}

/** Global Constraints: peakStageM=2.5, rise=45, hold=30, fall=90, front=4,
 *  uphillPenalty=25, attenuationFloor=0.15; dt is fixed at 0.5 s. */
export const DEFAULT_PARAMS: HydrographParams = {
  peakStageM: 2.5,
  riseSeconds: 45,
  holdSeconds: 30,
  fallSeconds: 90,
  frontSpeedMps: 4,
  uphillPenalty: 25,
  attenuationFloor: 0.15,
};

/** Stats timeline step (Global Constraints). */
const DT_SECONDS = 0.5;

/** Per-step flood statistics, precomputed for s = 0..floor(duration/dt). */
export interface FloodStats {
  timeSeconds: Float32Array;
  areaM2: Float32Array;
  volumeM3: Float32Array;
  maxDepthM: Float32Array;
}

/** Everything the renderer/playback needs about one flood scenario. */
export interface FloodResult {
  dtSeconds: number;
  durationSeconds: number;
  grid: { width: number; height: number; west: number; south: number; east: number; north: number };
  /** Full-grid indices (row * width + col) of the participating cells. */
  maskedIndices: Uint32Array;
  /** Full-grid-indexed; unreached cells stay Infinity. */
  arrivalSeconds: Float32Array;
  /** Full-grid-indexed; 0..1; attenuation at the source is exactly 1. */
  attenuation: Float32Array;
  /** Copy of grid.elevations (the main thread computes depths against it). */
  bedElevation: Float32Array;
  sourceStage: StageParams;
  sourceCell: { row: number; col: number; lon: number; lat: number };
  stats: FloodStats;
  /** Each path a Float32Array [lon, lat, lon, lat, ...] of cell centers. */
  flowPaths: Float32Array[];
}

/**
 * Stage (meters) at time t (seconds) for a rise-hold-fall hydrograph:
 * linear up over riseSeconds, at peakStageM through holdSeconds, linear back
 * to 0 over fallSeconds. t <= 0 (and non-finite t) → 0.
 */
export function hydrographValue(p: StageParams, t: number): number {
  if (!(t >= 0)) return 0; // negative (and NaN / -Infinity) times are dry
  const { peakStageM, riseSeconds, holdSeconds, fallSeconds } = p;
  if (t < riseSeconds) return (t / riseSeconds) * peakStageM;
  if (t < riseSeconds + holdSeconds) return peakStageM;
  const fallT = t - riseSeconds - holdSeconds;
  if (fallT < fallSeconds) return (1 - fallT / fallSeconds) * peakStageM;
  return 0;
}

/**
 * Flood depth (meters) at full-grid `index` and time `tSeconds`:
 * max(0, attenuation[index] * hydrographValue(sourceStage, t - arrival)).
 * Pure — calling it with earlier times after later ones (seek) is exact.
 */
export function depthAt(result: FloodResult, index: number, tSeconds: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= result.arrivalSeconds.length) {
    throw new RangeError(
      `depthAt: index ${index} out of range [0, ${result.arrivalSeconds.length})`,
    );
  }
  const stage = hydrographValue(result.sourceStage, tSeconds - result.arrivalSeconds[index]);
  return Math.max(0, result.attenuation[index] * stage);
}

/** Is `small` (cell-index sequence) a full suffix of `big`? */
function isSuffixOf(small: number[], big: number[]): boolean {
  if (small.length === 0 || small.length > big.length) return false;
  const offset = big.length - small.length;
  for (let i = 0; i < small.length; i += 1) {
    if (big[offset + i] !== small[i]) return false;
  }
  return true;
}

/**
 * Route the flood wave from `source` over the masked cells and precompute the
 * full timeline. `hydro` must come from computeHydroField on the same
 * grid/mask pair. Throws RangeError for a mask/hydro length mismatch or an
 * out-of-bounds / unmasked / NODATA source.
 */
export function runFloodAnalysis(
  grid: DemGrid,
  mask: Uint8Array,
  hydro: HydroField,
  source: { row: number; col: number },
  params: HydrographParams,
): FloodResult {
  const { width, height, west, south, east, north, elevations } = grid;
  const n = width * height;
  if (mask.length !== n) {
    throw new RangeError(`runFloodAnalysis: mask length ${mask.length} != grid size ${n}`);
  }
  if (hydro.filled.length !== n || hydro.d8.length !== n || hydro.flowAcc.length !== n) {
    throw new RangeError(`runFloodAnalysis: hydro fields do not match grid size ${n}`);
  }
  const dxDeg = (east - west) / width;
  const dyDeg = (north - south) / height;
  if (!(dxDeg > 0) || !(dyDeg > 0)) {
    throw new RangeError('runFloodAnalysis: grid cell size must be positive');
  }
  const { row, col } = source;
  if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || row >= height || col < 0 || col >= width) {
    throw new RangeError(`runFloodAnalysis: source (${row}, ${col}) is out of bounds`);
  }
  const srcIdx = row * width + col;
  if (mask[srcIdx] !== 1 || elevations[srcIdx] === NODATA) {
    throw new RangeError(`runFloodAnalysis: source (${row}, ${col}) is not a valid masked cell`);
  }

  // Participating cells (same "inside" rule as hydro.ts), in scan order.
  const inside = new Uint8Array(n);
  let maskCount = 0;
  for (let i = 0; i < n; i += 1) {
    if (mask[i] === 1 && elevations[i] !== NODATA) {
      inside[i] = 1;
      maskCount += 1;
    }
  }
  const maskedIndices = new Uint32Array(maskCount);
  {
    let t = 0;
    for (let i = 0; i < n; i += 1) {
      if (inside[i]) {
        maskedIndices[t] = i;
        t += 1;
      }
    }
  }

  // Metric: constant meters-per-degree at the grid center latitude.
  const cellWm = dxDeg * 111320 * Math.cos(((north + south) / 2) * Math.PI / 180);
  const cellHm = dyDeg * 110540;
  const cellAreaM2 = cellWm * cellHm;
  const edgeDistM = new Float64Array(8);
  for (let k = 0; k < 8; k += 1) {
    const dc = D8_OFFSETS[k][1] * cellWm;
    const dr = D8_OFFSETS[k][0] * cellHm;
    edgeDistM[k] = Math.sqrt(dc * dc + dr * dr);
  }
  const deltas = new Int32Array(D8_OFFSETS.map((o) => o[0] * width + o[1]));

  // --- Dijkstra from the source over the inside cells ----------------------
  // Index-based binary min-heap with a position map (true decrease-key, each
  // cell in the heap at most once), keyed (arrival seconds, cell index).
  const arrival = new Float64Array(n).fill(Infinity);
  const pathLen = new Float64Array(n).fill(Infinity); // meters along the fastest path
  arrival[srcIdx] = 0;
  pathLen[srcIdx] = 0;

  const heapIdx = new Int32Array(n);
  const heapKey = new Float64Array(n);
  const heapPos = new Int32Array(n).fill(-1);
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
    heapPos[heapIdx[a]] = a;
    heapPos[heapIdx[b]] = b;
  };
  const bubbleUp = (h: number): void => {
    while (h > 0) {
      const p = (h - 1) >> 1;
      if (!less(h, p)) break;
      swap(h, p);
      h = p;
    }
  };
  const pushOrDecrease = (cell: number, key: number): void => {
    const h = heapPos[cell];
    if (h < 0) {
      heapIdx[heapSize] = cell;
      heapKey[heapSize] = key;
      heapPos[cell] = heapSize;
      heapSize += 1;
      bubbleUp(heapSize - 1);
    } else if (key < heapKey[h]) {
      heapKey[h] = key;
      bubbleUp(h);
    }
  };
  const pop = (): number => {
    const top = heapIdx[0];
    heapPos[top] = -1;
    heapSize -= 1;
    if (heapSize > 0) {
      heapIdx[0] = heapIdx[heapSize];
      heapKey[0] = heapKey[heapSize];
      heapPos[heapIdx[0]] = 0;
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

  const settled = new Uint8Array(n);
  pushOrDecrease(srcIdx, 0);
  while (heapSize > 0) {
    const u = pop();
    settled[u] = 1;
    const uRow = Math.floor(u / width);
    const uCol = u % width;
    const zU = hydro.filled[u];
    for (let k = 0; k < 8; k += 1) {
      const r = uRow + D8_OFFSETS[k][0];
      const c = uCol + D8_OFFSETS[k][1];
      if (r < 0 || r >= height || c < 0 || c >= width) continue;
      const v = r * width + c;
      if (!inside[v] || settled[v]) continue;
      const cost = (edgeDistM[k] / params.frontSpeedMps)
        * (hydro.filled[v] > zU ? params.uphillPenalty : 1);
      const candidate = arrival[u] + cost;
      if (candidate < arrival[v]) {
        arrival[v] = candidate;
        pathLen[v] = pathLen[u] + edgeDistM[k];
        pushOrDecrease(v, candidate);
      }
    }
  }

  // --- attenuation + duration ----------------------------------------------
  const arrivalSeconds = new Float32Array(n).fill(Infinity);
  const attenuation = new Float32Array(n); // unreached / outside stay 0
  let maxPathLen = 0;
  for (let j = 0; j < maskCount; j += 1) {
    const i = maskedIndices[j];
    if (arrival[i] === Infinity) continue; // unreached (disconnected) cell
    arrivalSeconds[i] = arrival[i];
    if (pathLen[i] > maxPathLen) maxPathLen = pathLen[i];
  }
  const attenScale = maxPathLen > 0 ? 1.5 * maxPathLen : 0;
  for (let j = 0; j < maskCount; j += 1) {
    const i = maskedIndices[j];
    if (arrival[i] === Infinity) continue;
    attenuation[i] = attenScale > 0
      ? Math.max(params.attenuationFloor, Math.exp(-pathLen[i] / attenScale))
      : 1; // only the source is reached (pathLen 0): attenuation exactly 1
  }
  // maxArrival is read back from the published Float32 array so that
  // durationSeconds is exactly reproducible from result.arrivalSeconds.
  let maxArrival = 0;
  for (let j = 0; j < maskCount; j += 1) {
    const a = arrivalSeconds[maskedIndices[j]];
    if (a !== Infinity && a > maxArrival) maxArrival = a;
  }

  const stage: StageParams = {
    peakStageM: params.peakStageM,
    riseSeconds: params.riseSeconds,
    holdSeconds: params.holdSeconds,
    fallSeconds: params.fallSeconds,
  };
  const durationSeconds = Math.max(
    params.riseSeconds + params.holdSeconds + params.fallSeconds,
    maxArrival + params.holdSeconds + 10,
  );

  // --- stats per dtSeconds step ---------------------------------------------
  const stepCount = Math.floor(durationSeconds / DT_SECONDS);
  const stats: FloodStats = {
    timeSeconds: new Float32Array(stepCount + 1),
    areaM2: new Float32Array(stepCount + 1),
    volumeM3: new Float32Array(stepCount + 1),
    maxDepthM: new Float32Array(stepCount + 1),
  };
  for (let s = 0; s <= stepCount; s += 1) {
    const t = s * DT_SECONDS;
    stats.timeSeconds[s] = t;
    let wetCells = 0;
    let volumeM3 = 0;
    let maxDepth = 0;
    for (let j = 0; j < maskCount; j += 1) {
      const i = maskedIndices[j];
      const att = attenuation[i];
      if (att <= 0) continue; // outside / unreached: dry, no NaN paths
      const stageNow = hydrographValue(stage, t - arrivalSeconds[i]); // t - Infinity → 0
      if (stageNow <= 0) continue;
      const depth = att * stageNow;
      if (depth <= 0) continue;
      wetCells += 1;
      volumeM3 += depth;
      if (depth > maxDepth) maxDepth = depth;
    }
    stats.areaM2[s] = wetCells * cellAreaM2;
    stats.volumeM3[s] = volumeM3 * cellAreaM2;
    stats.maxDepthM[s] = maxDepth;
  }

  // --- flow paths ------------------------------------------------------------
  const channelThreshold = Math.max(20, 0.02 * maskCount);
  const isChannel = new Uint8Array(n);
  for (let j = 0; j < maskCount; j += 1) {
    const i = maskedIndices[j];
    if (hydro.flowAcc[i] >= channelThreshold) isChannel[i] = 1;
  }

  const starts: number[] = [];
  for (let j = 0; j < maskCount; j += 1) {
    const i = maskedIndices[j];
    if (!isChannel[i]) continue;
    const r = Math.floor(i / width);
    const c = i % width;
    let hasChannelUpstream = false;
    for (let k = 0; k < 8 && !hasChannelUpstream; k += 1) {
      const ur = r + D8_OFFSETS[k][0];
      const uc = c + D8_OFFSETS[k][1];
      if (ur < 0 || ur >= height || uc < 0 || uc >= width) continue;
      const u = ur * width + uc;
      if (!inside[u]) continue;
      const ku = hydro.d8[u];
      if (ku >= 0 && u + deltas[ku] === i && isChannel[u]) hasChannelUpstream = true;
    }
    if (!hasChannelUpstream) starts.push(i);
  }

  const walked: number[][] = starts.map((start) => {
    const cells: number[] = [];
    const seen = new Set<number>(); // d8 is acyclic; guard anyway
    let cur = start;
    while (cur >= 0 && cur < n && inside[cur] === 1 && !seen.has(cur) && cells.length <= n) {
      seen.add(cur);
      cells.push(cur);
      const k = hydro.d8[cur];
      if (k < 0) break; // sink
      const next = cur + deltas[k];
      if (next < 0 || next >= n || inside[next] !== 1) break; // left the mask
      cur = next;
    }
    return cells;
  });
  // Drop paths that fully merge into a longer one (suffix dedupe), then keep
  // the longest 16.
  const kept = walked.filter(
    (p, i) => !walked.some((q, j) => j !== i && isSuffixOf(p, q)),
  );
  kept.sort((a, b) => b.length - a.length);
  const flowPaths = kept.slice(0, 16).map((cells) => {
    const path = new Float32Array(cells.length * 2);
    for (let m = 0; m < cells.length; m += 1) {
      const r = Math.floor(cells[m] / width);
      const c = cells[m] % width;
      path[2 * m] = west + (c + 0.5) * dxDeg;
      path[2 * m + 1] = north - (r + 0.5) * dyDeg;
    }
    return path;
  });

  return {
    dtSeconds: DT_SECONDS,
    durationSeconds,
    grid: { width, height, west, south, east, north },
    maskedIndices,
    arrivalSeconds,
    attenuation,
    bedElevation: elevations.slice(),
    sourceStage: stage,
    sourceCell: {
      row,
      col,
      lon: west + (col + 0.5) * dxDeg,
      lat: north - (row + 0.5) * dyDeg,
    },
    stats,
    flowPaths,
  };
}
