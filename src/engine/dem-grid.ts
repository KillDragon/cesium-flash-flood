// src/engine/dem-grid.ts — load an int16 EPSG:4326 GeoTIFF DEM into a
// north-up DemGrid and sample it bilinearly.
//
// Contract (plan Task 4):
//   - `elevations` is row-major with row 0 = NORTH edge (GeoTIFF north-up).
//   - Pixels are area-registered: cell (r, c) covers
//     [west + c*dx, west + (c+1)*dx] x [north - (r+1)*dy, north - r*dy],
//     so its value lives at the cell CENTER
//     (west + (c + 0.5)*dx, north - (r + 0.5)*dy).
//   - `elevationAt` bilinearly interpolates cell centers, clamps samples on
//     the bbox border to the edge cells, and returns NODATA outside the bbox
//     or when a positively-weighted neighbor cell is NODATA.
import { fromArrayBuffer, type GeoTIFF } from 'geotiff';

/** Repo-wide nodata sentinel (int16 GeoTIFF nodata tag value). */
export const NODATA = -32768;

/** North-up DEM grid in EPSG:4326 degrees. */
export interface DemGrid {
  width: number;
  height: number;
  west: number;
  south: number;
  east: number;
  north: number;
  /** Row-major, `width` samples per row, row 0 = north edge. */
  elevations: Float32Array;
}

const FILE_URL = /^file:\/\//i;
const WINDOWS_PATH = /^[a-zA-Z]:[\\/]/;

// Runtime-assembled specifier: no `node:` literal in the source, so browser
// bundlers (vite/rollup) never try to resolve it; Node still loads it through
// the dynamic import below. @vite-ignore keeps the import untouched.
const NODE_FS_PROMISES = ['node:fs', 'promises'].join('/');

/** Minimal file:// decoder: file:///D:/a/b.tif -> D:/a/b.tif, file:///a/b -> /a/b. */
function fileUrlToPath(url: string): string {
  const decoded = decodeURIComponent(url.slice('file://'.length));
  return decoded.replace(/^\/(?=[a-zA-Z]:)/, '');
}

/** Fetch `url` (browser/http) or read it from the filesystem (Node tests and tooling). */
async function readDemSource(url: string): Promise<ArrayBuffer> {
  if (FILE_URL.test(url) || WINDOWS_PATH.test(url)) {
    const fs = (await import(/* @vite-ignore */ NODE_FS_PROMISES)) as {
      readFile(path: string): Promise<Uint8Array>;
    };
    const target = FILE_URL.test(url) ? fileUrlToPath(url) : url;
    const bytes = await fs.readFile(target);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`loading DEM failed: HTTP ${response.status} for ${url}`);
  }
  return response.arrayBuffer();
}

/**
 * Load a DEM GeoTIFF from `url` and return it as a north-up DemGrid.
 *
 * Works in the browser (fetch, http(s)/relative URLs) and in Node (file://
 * URLs and plain filesystem paths, used by tests and tooling). Float32-izes
 * the samples and normalizes the file's nodata tag (and the raw -32768
 * sentinel) to NODATA.
 */
export async function loadDemGrid(url: string): Promise<DemGrid> {
  const geoTiff = await fromArrayBuffer(await readDemSource(url));
  try {
    return await demGridFromGeoTIFF(geoTiff);
  } finally {
    await geoTiff.close();
  }
}

/**
 * Build a DemGrid from an opened geotiff.js handle (first image).
 * Internal workhorse behind `loadDemGrid`, exported for tests/tooling that
 * already hold a parsed GeoTIFF.
 */
export async function demGridFromGeoTIFF(geoTiff: GeoTIFF): Promise<DemGrid> {
  const image = await geoTiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();

  // [west, south, east, north], derived by geotiff.js from ModelTiepoint +
  // ModelPixelScale (top-left corner registration).
  const [west, south, east, north] = image.getBoundingBox();

  const nodataTag = image.getGDALNoData();
  const values = (await image.readRasters())[0];
  const elevations = new Float32Array(width * height);
  for (let i = 0; i < elevations.length; i += 1) {
    const value = values[i];
    elevations[i] = value === NODATA || value === nodataTag ? NODATA : value;
  }
  return { width, height, west, south, east, north, elevations };
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Bilinear elevation (meters) at EPSG:4326 (lon, lat), in degrees.
 *
 * - Exact cell value at a cell center; mean of four cells at their shared corner.
 * - Samples on the bbox border clamp to the edge cells.
 * - Outside the bbox (or for non-finite input): NODATA.
 * - If a neighbor cell with positive interpolation weight is NODATA: NODATA.
 */
export function elevationAt(grid: DemGrid, lon: number, lat: number): number {
  const { width, height, west, south, east, north, elevations } = grid;
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return NODATA;
  if (lon < west || lon > east || lat < south || lat > north) return NODATA;

  const dx = (east - west) / width;
  const dy = (north - south) / height;
  if (!(dx > 0) || !(dy > 0)) return NODATA;

  // Fractional cell-center coordinates, clamped so bbox-border samples
  // extend the edge cells instead of running off the grid.
  const u = clamp((lon - west) / dx - 0.5, 0, width - 1);
  const v = clamp((north - lat) / dy - 0.5, 0, height - 1);
  const col0 = Math.floor(u);
  const row0 = Math.floor(v);
  const col1 = Math.min(col0 + 1, width - 1);
  const row1 = Math.min(row0 + 1, height - 1);
  const wu = u - col0;
  const wv = v - row0;

  const z00 = elevations[row0 * width + col0];
  const z10 = elevations[row0 * width + col1];
  const z01 = elevations[row1 * width + col0];
  const z11 = elevations[row1 * width + col1];
  const w00 = (1 - wu) * (1 - wv);
  const w10 = wu * (1 - wv);
  const w01 = (1 - wu) * wv;
  const w11 = wu * wv;
  if (
    (w00 > 0 && z00 === NODATA) || (w10 > 0 && z10 === NODATA)
    || (w01 > 0 && z01 === NODATA) || (w11 > 0 && z11 === NODATA)
  ) {
    return NODATA;
  }
  return z00 * w00 + z10 * w10 + z01 * w01 + z11 * w11;
}
