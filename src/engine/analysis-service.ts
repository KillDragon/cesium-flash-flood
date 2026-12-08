// src/engine/analysis-service.ts — one-shot flash-flood analysis orchestration.
//
// Contract (plan Task 8):
//   - `runAnalysis` is a pure async function: load the DEM (cached per
//     demUrl at module level — a scene never changes mid-session), rasterize
//     the ring, compute the hydro fields, pick the source (auto = the
//     main-channel headwater via pickAutoSource; manual = the grid cell
//     whose center is nearest to the clicked point), and run the routed-wave
//     engine with DEFAULT_PARAMS.
//   - It NEVER throws: every failure comes back as { type: 'error', message }.
//     The two user-triggerable cases use the repo-pinned UI strings
//     (Global Constraints, verbatim):
//       masked cells < 50 → '淹没区域过小或不在有效地形内'
//       manual source cell with no lower masked 8-neighbor AND flowAcc === 1
//                         → '该区域无明显沟道，试试示例多边形'
//     Remaining edge cases (DEM unreadable, malformed request, source outside
//     the ring) are unreachable from the shipped UI and use dedicated
//     non-pinned strings rather than crashing the caller.
//   - The optional request field `gen` is a main-thread request identity
//     (final-review race fix): it is echoed VERBATIM onto the response and
//     never interpreted here, so the app can tell concurrent replies apart.
import { loadDemGrid, type DemGrid } from './dem-grid';
import { rasterizePolygon, type LonLat } from './rasterize';
import { D8_OFFSETS, computeHydroField, pickAutoSource } from './hydro';
import { DEFAULT_PARAMS, runFloodAnalysis, type FloodResult } from './flood-engine';

/** Worker request: analyze one ring against one scene DEM. */
export type AnalyzeRequest = {
  type: 'analyze';
  demUrl: string;
  ring: LonLat[];
  mode: 'auto' | 'manual';
  manualSource?: LonLat;
  /**
   * Request identity assigned by the app from a strictly increasing counter
   * and echoed verbatim onto the response (see runAnalysis). Requests built
   * without one — tests, direct callers — get responses without one.
   */
  gen?: number;
};

/** Worker response: the full scenario, or a user-facing error string. */
export type AnalyzeResponse =
  | { type: 'result'; result: FloodResult; gen?: number }
  | { type: 'error'; message: string; gen?: number };

/** Global Constraints: rings rasterizing to fewer cells are rejected. */
const MIN_MASKED_CELLS = 50;

/**
 * DemGrid cache keyed by demUrl. Stores the load PROMISE (not the grid), so
 * concurrent analyses of one scene share a single fetch; failed loads are
 * evicted so a later attempt can retry (e.g. after the network returns).
 */
const demGridCache = new Map<string, Promise<DemGrid>>();

function loadCachedDem(demUrl: string): Promise<DemGrid> {
  let pending = demGridCache.get(demUrl);
  if (!pending) {
    pending = loadDemGrid(demUrl);
    demGridCache.set(demUrl, pending);
    pending.catch(() => demGridCache.delete(demUrl));
  }
  return pending;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Grid cell whose CENTER is nearest to (lon, lat), clamped into the grid. */
function nearestCell(
  grid: DemGrid,
  lon: number,
  lat: number,
): { row: number; col: number } {
  const dx = (grid.east - grid.west) / grid.width;
  const dy = (grid.north - grid.south) / grid.height;
  return {
    col: clamp(Math.round((lon - grid.west) / dx - 0.5), 0, grid.width - 1),
    row: clamp(Math.round((grid.north - lat) / dy - 0.5), 0, grid.height - 1),
  };
}

/**
 * True iff cell (row, col) has a masked (inside-ring) 8-neighbor strictly
 * lower on the FILLED surface — i.e. some direction a wave could drain to.
 */
function hasLowerMaskedNeighbor(
  grid: DemGrid,
  mask: Uint8Array,
  filled: Float32Array,
  row: number,
  col: number,
): boolean {
  for (let k = 0; k < 8; k += 1) {
    const r = row + D8_OFFSETS[k][0];
    const c = col + D8_OFFSETS[k][1];
    if (r < 0 || r >= grid.height || c < 0 || c >= grid.width) continue;
    const ni = r * grid.width + c;
    if (mask[ni] === 1 && filled[ni] < filled[row * grid.width + col]) return true;
  }
  return false;
}

/** Synchronous analysis pipeline; every failure is a typed error response. */
function analyzeLoaded(grid: DemGrid, req: AnalyzeRequest): AnalyzeResponse {
  const mask = rasterizePolygon(grid, req.ring);
  let maskCount = 0;
  for (let i = 0; i < mask.length; i += 1) maskCount += mask[i];
  if (maskCount < MIN_MASKED_CELLS) {
    return { type: 'error', message: '淹没区域过小或不在有效地形内' };
  }

  const hydro = computeHydroField(grid, mask);

  let source: { row: number; col: number };
  if (req.mode === 'manual') {
    if (!req.manualSource) {
      return { type: 'error', message: '未提供水源点坐标' };
    }
    source = nearestCell(grid, req.manualSource[0], req.manualSource[1]);
    const srcIdx = source.row * grid.width + source.col;
    if (mask[srcIdx] !== 1) {
      return { type: 'error', message: '水源点不在有效地形内' };
    }
    // Pinned rule (Global Constraints): a manual source on flat high ground
    // with no channel through it (nothing drains in, nothing to drain to)
    // cannot launch a routed wave.
    if (
      hydro.flowAcc[srcIdx] === 1
      && !hasLowerMaskedNeighbor(grid, mask, hydro.filled, source.row, source.col)
    ) {
      return { type: 'error', message: '该区域无明显沟道，试试示例多边形' };
    }
  } else {
    source = pickAutoSource(grid, mask, hydro);
  }

  return { type: 'result', result: runFloodAnalysis(grid, mask, hydro, source, DEFAULT_PARAMS) };
}

/**
 * Attach the request's identity (when present) onto its response. The worker
 * shell posts back whatever this module returns, so the echo rides along
 * without touching worker.ts — the app's PendingAnalysisQueue matches each
 * reply to the request that produced it via this field.
 */
function echoGen(req: AnalyzeRequest, response: AnalyzeResponse): AnalyzeResponse {
  return req.gen === undefined ? response : { ...response, gen: req.gen };
}

/**
 * Run the full flash-flood analysis for `req`. Pure apart from the per-demUrl
 * DemGrid cache; NEVER rejects — failures are { type: 'error' } responses.
 */
export async function runAnalysis(req: AnalyzeRequest): Promise<AnalyzeResponse> {
  let grid: DemGrid;
  try {
    grid = await loadCachedDem(req.demUrl);
  } catch (err) {
    console.error('runAnalysis: DEM load failed:', err);
    return echoGen(req, { type: 'error', message: 'DEM 数据加载失败' });
  }
  try {
    return echoGen(req, analyzeLoaded(grid, req));
  } catch (err) {
    // Unreachable through the shipped UI (all user-facing failures return
    // above); keeps the never-throw contract if the engine ever does.
    console.error('runAnalysis: analysis threw:', err);
    return echoGen(req, { type: 'error', message: '淹没分析失败' });
  }
}
