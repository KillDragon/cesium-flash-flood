// tests/terrain.test.ts — render/terrain.ts (Task 9).
//
// Node-testable coverage per the controller's adaptations:
//   - computeHillshade returns plain {width, height, data: Uint8ClampedArray}
//     (RGBA), NOT the DOM ImageData type.
//   - createHeightmapCallback exposes the sampling math without requiring a
//     Cesium provider; a fitted GeographicTilingScheme (rectangle = the grid
//     bbox) yields tile rectangles INSIDE the bbox so corner values can be
//     compared against elevationAt directly.
//   - CustomHeightmapTerrainProvider itself happens to instantiate in node
//     (verified against the installed cesium 1.140.0); those assertions are a
//     bonus, the contract under test is the callback math.
import { describe, expect, it } from 'vitest';
import * as Cesium from 'cesium';
import { NODATA, elevationAt, type DemGrid } from '../src/engine/dem-grid';
import {
  ESRI_CREDIT,
  ESRI_WORLD_IMAGERY_URL,
  HEIGHTMAP_TILE_SIZE,
  computeHillshade,
  createEsriImageryProvider,
  createHeightmapCallback,
  createTerrainProvider,
} from '../src/render/terrain';

// ---------------------------------------------------------------------------
// Fixtures.
// ---------------------------------------------------------------------------

/** Flat 8x6 grid, 1-deg cells near the equator: hillshade must be uniform. */
const FLAT: DemGrid = {
  width: 8,
  height: 6,
  west: 0,
  south: 0,
  east: 8,
  north: 6,
  elevations: new Float32Array(8 * 6).fill(100),
};

/**
 * North-south ridge: 16x10 grid of 0.001-deg cells at the equator, elevation
 * 111.32 * (7.5 - |col - 7.5|) m — crest on the center column. Cells are
 * 0.001 deg lon wide ≈ 111.32 m at the equator, so the central difference
 * gradient is p = ±1 (45-deg flanks). The west flank rises
 * eastward (faces WEST → lit by the 315-deg light); the east flank faces
 * east (shadowed).
 */
const RIDGE: DemGrid = (() => {
  const width = 16;
  const height = 10;
  const elevations = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      elevations[row * width + col] = 111.32 * (7.5 - Math.abs(col - 7.5));
    }
  }
  return { width, height, west: 0, south: 0, east: 0.016, north: 0.01, elevations };
})();

/**
 * Uniform north-facing 45-deg slope: 10x10 grid of 0.001-deg cells at the
 * equator, elevation rising 110.54 m per row northward (row 0 = north edge).
 * cellHm = 0.001 deg * 110540 m/deg = 110.54 m, so the N/S gradient is
 * q = ∂z/∂north = +1 and p = 0 at EVERY cell — the regression anchor for the
 * hillshade N/S denominator (interior two-span vs one-span central difference).
 */
const NORTH_SLOPE: DemGrid = (() => {
  const width = 10;
  const height = 10;
  const elevations = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      elevations[row * width + col] = 110.54 * (height - 1 - row);
    }
  }
  return { width, height, west: 0, south: 0, east: 0.01, north: 0.01, elevations };
})();

/**
 * Ramp 10x8 grid, 0.5-deg cells, elevation = 100 + row*10 + col*7 with one
 * NODATA hole at (row 2, col 6) — center (3.25E, 2.75N), inside tile
 * (x=2, y=0, level=1) of the fitted tiling scheme below but clear of that
 * tile's corner-sample bilinear footprints (rows 0-1 / 3-4 x cols 4-5 / 7).
 */
const RAMP: DemGrid = (() => {
  const width = 10;
  const height = 8;
  const elevations = new Float32Array(width * height);
  for (let row = 0; row < height; row += 1) {
    for (let col = 0; col < width; col += 1) {
      elevations[row * width + col] = 100 + row * 10 + col * 7;
    }
  }
  elevations[2 * width + 6] = NODATA;
  return { width, height, west: 0, south: 0, east: 5, north: 4, elevations };
})();

/** Fitted scheme: exactly the RAMP bbox, so level-1 tiles sit inside the grid. */
function fittedScheme(): Cesium.GeographicTilingScheme {
  return new Cesium.GeographicTilingScheme({
    rectangle: Cesium.Rectangle.fromDegrees(RAMP.west, RAMP.south, RAMP.east, RAMP.north),
  });
}

function redChannel(shade: { data: Uint8ClampedArray }): number[] {
  const lum: number[] = [];
  for (let i = 0; i < shade.data.length; i += 4) lum.push(shade.data[i]);
  return lum;
}

// ---------------------------------------------------------------------------
// computeHillshade — {width, height, data: Uint8ClampedArray} (RGBA).
// ---------------------------------------------------------------------------
describe('computeHillshade', () => {
  it('returns an RGBA buffer sized 4 * width * height with alpha 255', () => {
    const shade = computeHillshade(FLAT);
    expect(shade.width).toBe(FLAT.width);
    expect(shade.height).toBe(FLAT.height);
    expect(shade.data).toBeInstanceOf(Uint8ClampedArray);
    expect(shade.data.length).toBe(FLAT.width * FLAT.height * 4);
    for (let i = 3; i < shade.data.length; i += 4) {
      expect(shade.data[i]).toBe(255);
    }
  });

  it('flat grid → near-uniform mid-gray (max - min ≤ 2)', () => {
    const lum = redChannel(computeHillshade(FLAT));
    const max = Math.max(...lum);
    const min = Math.min(...lum);
    expect(max - min).toBeLessThanOrEqual(2);
    expect(min).toBeGreaterThan(100); // mid-gray, not black/white
    expect(max).toBeLessThan(220);
  });

  it('flat grid → grayscale (R = G = B)', () => {
    const { data } = computeHillshade(FLAT);
    for (let i = 0; i < data.length; i += 4) {
      expect(data[i]).toBe(data[i + 1]);
      expect(data[i]).toBe(data[i + 2]);
    }
  });

  it('synthetic ridge → two-sided luminance split (min < max - 30)', () => {
    const shade = computeHillshade(RIDGE);
    const lum = redChannel(shade);
    const max = Math.max(...lum);
    const min = Math.min(...lum);
    expect(min).toBeLessThan(max - 30);

    // Lit from 315° (NW): the west-facing flank (west half of each row) must
    // average clearly brighter than the east-facing flank.
    const westVals = lum.filter((_, i) => i % RIDGE.width < RIDGE.width / 2);
    const eastVals = lum.filter((_, i) => i % RIDGE.width >= RIDGE.width / 2);
    const westMean = westVals.reduce((a, b) => a + b, 0) / westVals.length;
    const eastMean = eastVals.reduce((a, b) => a + b, 0) / eastVals.length;
    expect(westMean).toBeGreaterThan(eastMean + 30);
  });

  it('north-facing 45-deg slope (p=0, q=+1) shades to the hand-computed 37', () => {
    // Regression test: denomY was Math.max(rowN - rowS, 1), which is always 1
    // (rowN < rowS), so interior two-span differences were divided by a
    // one-span denominator → q = 2 here → dot < 0 → the whole slope went
    // black (0). With the fixed Math.max(rowS - rowN, 1) the expected value:
    //
    //   Interior cell: rowN = row-1, rowS = row+1, z rises 110.54 m per row
    //   northward, so z[rowN] - z[rowS] = 2 * 110.54 and
    //     q = 2 * 110.54 / (2 * 110.54) = 1,   p = 0
    //   (border rows use one span: 110.54 / 110.54 = 1 — same q everywhere).
    //   Light 315 deg / 45 deg (from computeHillshade):
    //     lightX = cos45·sin315 = -1/2, lightY = cos45·cos315 = +1/2,
    //     lightZ = sin45 = √2/2
    //   dot = (-p·lightX - q·lightY + lightZ) / √(1 + p² + q²)
    //       = (0 - 1/2 + √2/2) / √2 = 1/2 - 1/(2√2) = 0.14644661
    //   shade = 255 · 0.14644661 = 37.34 → 37  (Uint8Clamped rounds)
    const lum = redChannel(computeHillshade(NORTH_SLOPE));
    for (const value of lum) {
      expect(value).toBe(37);
    }
  });

  it('fills NODATA cells with the finite mean (hole in a flat grid stays flat)', () => {
    const holed: DemGrid = {
      ...FLAT,
      elevations: Float32Array.from([...FLAT.elevations.slice(0, 4), NODATA, ...FLAT.elevations.slice(5)]),
    };
    const lum = redChannel(computeHillshade(holed));
    expect(Math.max(...lum) - Math.min(...lum)).toBeLessThanOrEqual(2);
  });

  it('all-NODATA grid degrades to uniform mid-gray', () => {
    const empty: DemGrid = { ...FLAT, elevations: new Float32Array(FLAT.width * FLAT.height).fill(NODATA) };
    const lum = redChannel(computeHillshade(empty));
    expect(Math.max(...lum) - Math.min(...lum)).toBeLessThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// createHeightmapCallback — bilinear tile sampling, corner-registered,
// row-major north→south / west→east (Cesium HeightmapTerrainData contract).
// ---------------------------------------------------------------------------
describe('createHeightmapCallback', () => {
  it('returns a Float32Array of length w*h for each tile shape', () => {
    for (const [w, h] of [[4, 4], [7, 3], [65, 65]] as const) {
      const callback = createHeightmapCallback(RAMP, { width: w, height: h, tilingScheme: fittedScheme() });
      const heights = callback(2, 0, 1);
      expect(heights).toBeInstanceOf(Float32Array);
      expect(heights.length).toBe(w * h);
    }
  });

  it('corner samples match elevationAt at the tile rectangle corners', () => {
    const w = 9;
    const h = 7;
    const scheme = fittedScheme();
    const callback = createHeightmapCallback(RAMP, { width: w, height: h, tilingScheme: scheme });
    const heights = callback(2, 0, 1); // rect: lon 2.5..3.75, lat 2..4 (inside bbox)

    const rect = scheme.tileXYToRectangle(2, 0, 1);
    const west = Cesium.Math.toDegrees(rect.west);
    const east = Cesium.Math.toDegrees(rect.east);
    const south = Cesium.Math.toDegrees(rect.south);
    const north = Cesium.Math.toDegrees(rect.north);

    expect(heights[0]).toBeCloseTo(elevationAt(RAMP, west, north), 5); // NW
    expect(heights[w - 1]).toBeCloseTo(elevationAt(RAMP, east, north), 5); // NE
    expect(heights[(h - 1) * w]).toBeCloseTo(elevationAt(RAMP, west, south), 5); // SW
    expect(heights[(h - 1) * w + (w - 1)]).toBeCloseTo(elevationAt(RAMP, east, south), 5); // SE
  });

  it('keeps every value within [minElev - 1, maxElev + 1] and never NODATA', () => {
    const minElev = 100; // min/max of RAMP's finite cells
    const maxElev = 100 + 7 * 10 + 9 * 7;
    const callback = createHeightmapCallback(RAMP, { width: 17, height: 13, tilingScheme: fittedScheme() });
    const heights = callback(2, 0, 1); // covers the NODATA hole at (2.75, 2.25)
    for (const value of heights) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(minElev - 1);
      expect(value).toBeLessThanOrEqual(maxElev + 1);
    }
  });

  it('clamps fully-outside tiles to the nearest edge value (finite, constant)', () => {
    // Default (global) scheme; tile (1, 1, 1) = lon -90..0, lat -90..0 lies
    // entirely SW of the RAMP bbox → every sample clamps to the SW corner.
    const callback = createHeightmapCallback(RAMP);
    const heights = callback(1, 1, 1);
    const corner = elevationAt(RAMP, RAMP.west, RAMP.south);
    for (const value of heights) {
      expect(value).toBe(corner);
    }
  });

  it('honours the north-up row order (first row tracks the tile north edge)', () => {
    // Tile (1, 0, 0) of the fitted scheme: lon 2.5..5 (east half). Its north
    // edge (lat 4, rows 0) vs south edge (lat 2, rows h-1): a row flip would
    // swap the two sample vectors.
    const w = 5;
    const h = 3;
    const scheme = fittedScheme();
    const heights = createHeightmapCallback(RAMP, { width: w, height: h, tilingScheme: scheme })(1, 0, 0);
    const rect = scheme.tileXYToRectangle(1, 0, 0);
    const west = Cesium.Math.toDegrees(rect.west);
    const east = Cesium.Math.toDegrees(rect.east);
    const north = Cesium.Math.toDegrees(rect.north);
    const south = Cesium.Math.toDegrees(rect.south);
    expect(heights[0]).toBeCloseTo(elevationAt(RAMP, west, north), 5);
    expect(heights[(h - 1) * w]).toBeCloseTo(elevationAt(RAMP, west, south), 5);
    // and the two must genuinely differ on this ramp (flip-detection power)
    expect(heights[0]).not.toBeCloseTo(heights[(h - 1) * w], 5);
  });
});

// ---------------------------------------------------------------------------
// createTerrainProvider — CustomHeightmapTerrainProvider wiring (node bonus).
// ---------------------------------------------------------------------------
describe('createTerrainProvider', () => {
  it('builds a CustomHeightmapTerrainProvider on a GeographicTilingScheme', () => {
    const provider = createTerrainProvider(RAMP);
    expect(provider).toBeInstanceOf(Cesium.CustomHeightmapTerrainProvider);
    expect(provider.tilingScheme).toBeInstanceOf(Cesium.GeographicTilingScheme);
    expect(Number(provider.width)).toBe(HEIGHTMAP_TILE_SIZE);
    expect(Number(provider.height)).toBe(HEIGHTMAP_TILE_SIZE);
  });

  it('feeds the callback through the real requestTileGeometry path', async () => {
    const provider = createTerrainProvider(RAMP);
    const terrain = provider.requestTileGeometry(1, 0, 1);
    expect(terrain).toBeInstanceOf(Promise);
    const data = await terrain;
    expect(data).toBeInstanceOf(Cesium.HeightmapTerrainData);
  });
});

// ---------------------------------------------------------------------------
// Esri World Imagery — verbatim URL/credit/maxLevel per global constraints.
// ---------------------------------------------------------------------------
describe('esri imagery', () => {
  it('exports the verbatim URL template and credit string', () => {
    expect(ESRI_WORLD_IMAGERY_URL).toBe(
      'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    );
    expect(ESRI_CREDIT).toBe('Esri, Maxar, Earthstar Geographics, and the GIS User Community');
  });

  it('builds a WebMercator provider capped at level 18 with the credit attached', () => {
    const provider = createEsriImageryProvider();
    expect(provider.maximumLevel).toBe(18);
    expect(provider.tilingScheme).toBeInstanceOf(Cesium.WebMercatorTilingScheme);
    expect(provider.credit.html).toBe(ESRI_CREDIT);
  });
});
