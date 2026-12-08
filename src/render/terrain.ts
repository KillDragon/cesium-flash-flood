// src/render/terrain.ts — Ion-free terrain + imagery wiring (Task 9).
//
// Three concerns, layered so the math is node-testable and only the thin
// Viewer-facing wrappers require a browser:
//
//   1. Terrain: a CustomHeightmapTerrainProvider whose callback bilinearly
//      samples the DemGrid across each tile rectangle (corner-registered,
//      row-major north→south / west→east — the exact contract of Cesium's
//      HeightmapTerrainData, verified against the installed cesium 1.140.0).
//      Out-of-grid samples clamp to the nearest edge value and NODATA holes
//      fall back to the finite mean, so terrain heights always stay finite.
//   2. Hillshade fallback: computeHillshade() turns the grid into a plain
//      RGBA buffer (NOT the DOM ImageData type — node-testable);
//      createHillshadeLayer() uploads it as a SingleTileImageryProvider
//      draped over the grid bbox (browser-only).
//   3. Basemap: Esri World Imagery via UrlTemplateImageryProvider. No Cesium
//      Ion is used anywhere.
import * as Cesium from 'cesium';
import { NODATA, elevationAt, type DemGrid } from '../engine/dem-grid';

/** Samples per heightmap tile edge (both width and height). */
export const HEIGHTMAP_TILE_SIZE = 64;

/**
 * Esri World Imagery tile endpoint. Template order is {z}/{y}/{x} — verbatim
 * from the global constraints; do not "fix" it to the more common {z}/{x}/{y}.
 */
export const ESRI_WORLD_IMAGERY_URL =
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';

/** Required attribution string, verbatim. */
export const ESRI_CREDIT = 'Esri, Maxar, Earthstar Geographics, and the GIS User Community';

/** Esri World Imagery finest published zoom level. */
export const ESRI_MAXIMUM_LEVEL = 18;

// Hillshade light: from azimuth 315° (northwest) at 45° above the horizon.
const LIGHT_AZIMUTH_DEG = 315;
const LIGHT_ALTITUDE_DEG = 45;

// Meters-per-degree approximation, kept identical to the engine's
// (src/engine/flood-engine.ts): longitude scaled by cos(grid center lat).
const METERS_PER_DEG_LON_AT_EQUATOR = 111320;
const METERS_PER_DEG_LAT = 110540;

/**
 * Hillshade image as plain data: RGBA, 4 bytes per pixel, row-major with
 * row 0 = north edge (same orientation as the DemGrid, so the buffer maps
 * onto the grid bbox without flipping). Deliberately NOT the DOM ImageData
 * type so computeHillshade stays runnable in node.
 */
export interface HillshadeImage {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/** Heightmap callback options; every field optional. */
export interface HeightmapCallbackOptions {
  /** Samples per tile row (west→east). Default: {@link HEIGHTMAP_TILE_SIZE}. */
  width?: number;
  /** Samples per tile column (north→south). Default: {@link HEIGHTMAP_TILE_SIZE}. */
  height?: number;
  /**
   * Scheme mapping (x, y, level) → geographic tile rectangle. Default: a
   * fresh GeographicTilingScheme — the same default the provider uses.
   */
  tilingScheme?: Cesium.GeographicTilingScheme;
}

/** min/max/mean over the grid's finite cells (NODATA excluded). */
function finiteStats(elevations: Float32Array): { min: number; max: number; mean: number; anyFinite: boolean } {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < elevations.length; i += 1) {
    const value = elevations[i];
    if (value === NODATA || !Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    count += 1;
  }
  return count === 0
    ? { min: 0, max: 0, mean: 0, anyFinite: false }
    : { min, max, mean: sum / count, anyFinite: true };
}

/**
 * Bilinear elevation for terrain meshes: like elevationAt, but sample
 * coordinates are clamped into the bbox (outside → nearest edge value) and
 * NODATA results fall back to `fallback`, so the result is always finite.
 */
function terrainElevationAt(grid: DemGrid, lon: number, lat: number, fallback: number): number {
  const lonC = Math.min(Math.max(lon, grid.west), grid.east);
  const latC = Math.min(Math.max(lat, grid.south), grid.north);
  const value = elevationAt(grid, lonC, latC);
  return value === NODATA || !Number.isFinite(value) ? fallback : value;
}

/**
 * Build the GeometryCallback handed to CustomHeightmapTerrainProvider.
 *
 * The returned sampler maps (x, y, level) through the tiling scheme's tile
 * rectangle, then lays out `width` x `height` samples across that rectangle
 * corner-to-corner (samples sit ON the west/east/north/south edges; Cesium's
 * heightmap meshes are corner-registered). Row 0 = north edge, column 0 =
 * west edge. Pure math + typed arrays — no Cesium provider instantiation —
 * which is what makes it testable in node.
 */
export function createHeightmapCallback(
  grid: DemGrid,
  options?: HeightmapCallbackOptions,
): Cesium.CustomHeightmapTerrainProvider.GeometryCallback {
  const width = Math.max(1, Math.floor(options?.width ?? HEIGHTMAP_TILE_SIZE));
  const height = Math.max(1, Math.floor(options?.height ?? HEIGHTMAP_TILE_SIZE));
  const tilingScheme = options?.tilingScheme ?? new Cesium.GeographicTilingScheme();
  const fallback = finiteStats(grid.elevations).mean; // finite fill for NODATA holes

  return (x: number, y: number, level: number): Float32Array => {
    const rect = tilingScheme.tileXYToRectangle(x, y, level);
    const west = Cesium.Math.toDegrees(rect.west);
    const south = Cesium.Math.toDegrees(rect.south);
    const east = Cesium.Math.toDegrees(rect.east);
    const north = Cesium.Math.toDegrees(rect.north);

    const heights = new Float32Array(width * height);
    for (let row = 0; row < height; row += 1) {
      // row 0 = north edge; a 1-sample edge collapses onto the rect border.
      const lat = height === 1 ? north : north - (row / (height - 1)) * (north - south);
      for (let col = 0; col < width; col += 1) {
        const lon = width === 1 ? west : west + (col / (width - 1)) * (east - west);
        heights[row * width + col] = terrainElevationAt(grid, lon, lat, fallback);
      }
    }
    return heights;
  };
}

/**
 * Wire the DemGrid into a CustomHeightmapTerrainProvider (Ion-free terrain).
 * Callback and provider share one GeographicTilingScheme instance so tile
 * rectangles cannot drift apart.
 */
export function createTerrainProvider(grid: DemGrid): Cesium.CustomHeightmapTerrainProvider {
  const tilingScheme = new Cesium.GeographicTilingScheme();
  return new Cesium.CustomHeightmapTerrainProvider({
    callback: createHeightmapCallback(grid, { tilingScheme }),
    width: HEIGHTMAP_TILE_SIZE,
    height: HEIGHTMAP_TILE_SIZE,
    tilingScheme,
  });
}

/**
 * Hillshade of the grid: light from azimuth 315° (NW) at 45° altitude,
 * gradients by central differences (one-sided on the grid border), cell size
 * in meters via the engine's meters-per-degree approximation.
 *
 * The shade value is the Lambertian factor max(0, n̂·l̂)·255 with the surface
 * normal n̂ = (−p, −q, 1)/‖·‖ (p = ∂z/∂east, q = ∂z/∂north): flat ground is a
 * uniform mid-gray (~180), westward-facing terrain lights up, eastward-facing
 * terrain darkens. NODATA cells are pre-filled with the finite mean so the
 * output stays finite everywhere. Output: RGBA, alpha 255.
 */
export function computeHillshade(grid: DemGrid): HillshadeImage {
  const { width, height, elevations } = grid;
  const data = new Uint8ClampedArray(width * height * 4);

  // NODATA → finite mean (0 for an all-NODATA grid → flat mid-gray).
  const fallback = finiteStats(elevations).mean;
  const filled = new Float32Array(elevations.length);
  for (let i = 0; i < elevations.length; i += 1) {
    const value = elevations[i];
    filled[i] = value === NODATA || !Number.isFinite(value) ? fallback : value;
  }

  // Cell size in meters — same approximation as src/engine/flood-engine.ts.
  const dxDeg = (grid.east - grid.west) / width;
  const dyDeg = (grid.north - grid.south) / height;
  const centerLatRad = ((grid.north + grid.south) / 2) * (Math.PI / 180);
  const cellWm = Math.max(dxDeg * METERS_PER_DEG_LON_AT_EQUATOR * Math.cos(centerLatRad), 1e-9);
  const cellHm = Math.max(dyDeg * METERS_PER_DEG_LAT, 1e-9);

  // Unit vector from the surface toward the light source.
  const azRad = (LIGHT_AZIMUTH_DEG * Math.PI) / 180;
  const altRad = (LIGHT_ALTITUDE_DEG * Math.PI) / 180;
  const lightX = Math.cos(altRad) * Math.sin(azRad); // east
  const lightY = Math.cos(altRad) * Math.cos(azRad); // north
  const lightZ = Math.sin(altRad); // up

  const at = (row: number, col: number): number =>
    filled[Math.min(Math.max(row, 0), height - 1) * width + Math.min(Math.max(col, 0), width - 1)];

  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      // Central differences; border cells use the one-sided neighbor.
      const colL = Math.max(col - 1, 0);
      const colR = Math.min(col + 1, width - 1);
      const rowN = Math.max(row - 1, 0); // north (row 0 = north edge)
      const rowS = Math.min(row + 1, height - 1);
      const denomX = Math.max(colR - colL, 1) * cellWm;
      // rowS - rowN (not rowN - rowS): row increases southward, so the span
      // count is positive; Math.max guards the degenerate 1-row grid.
      const denomY = Math.max(rowS - rowN, 1) * cellHm;
      const p = (at(row, colR) - at(row, colL)) / denomX; // ∂z/∂east
      const q = (at(rowN, col) - at(rowS, col)) / denomY; // ∂z/∂north

      // max(0, n̂·l̂) with n̂ ∝ (−p, −q, 1).
      const dot = (-p * lightX - q * lightY + lightZ) / Math.sqrt(1 + p * p + q * q);
      const shade = Math.max(0, dot) * 255;

      const idx = (row * width + col) * 4;
      data[idx] = shade;
      data[idx + 1] = shade;
      data[idx + 2] = shade;
      data[idx + 3] = 255;
    }
  }
  return { width, height, data };
}

/**
 * Drape the hillshade over the grid bbox as a single-tile ImageryLayer —
 * the offline fallback when Esri imagery is unavailable. Browser-only
 * (canvas); the shading itself is computed by the node-testable
 * {@link computeHillshade}.
 */
export function createHillshadeLayer(viewer: Cesium.Viewer, grid: DemGrid): Cesium.ImageryLayer {
  const shade = computeHillshade(grid);
  const canvas = document.createElement('canvas');
  canvas.width = shade.width;
  canvas.height = shade.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('createHillshadeLayer: 2D canvas context unavailable');
  context.putImageData(new ImageData(shade.data, shade.width, shade.height), 0, 0);

  const provider = new Cesium.SingleTileImageryProvider({
    url: canvas.toDataURL('image/png'),
    tileWidth: shade.width,
    tileHeight: shade.height,
    rectangle: Cesium.Rectangle.fromDegrees(grid.west, grid.south, grid.east, grid.north),
  });
  return viewer.imageryLayers.addImageryProvider(provider);
}

/**
 * Build the Esri World Imagery provider (WebMercator tiles, level ≤ 18, credit
 * verbatim from the global constraints). Split out of {@link attachEsriImagery}
 * so the provider wiring itself is constructible (and assertable) in node.
 */
export function createEsriImageryProvider(): Cesium.UrlTemplateImageryProvider {
  return new Cesium.UrlTemplateImageryProvider({
    url: ESRI_WORLD_IMAGERY_URL,
    maximumLevel: ESRI_MAXIMUM_LEVEL,
    credit: ESRI_CREDIT,
  });
}

/** Attach Esri World Imagery as the viewer's basemap imagery. */
export function attachEsriImagery(viewer: Cesium.Viewer): void {
  viewer.imageryLayers.addImageryProvider(createEsriImageryProvider());
}
