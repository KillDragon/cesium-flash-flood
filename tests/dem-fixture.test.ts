// tests/dem-fixture.test.ts — asserts against the COMMITTED scene DEM tifs
// produced by tools/prepare-dem.mjs (data-quality contract; the loader
// behavior tests live with engine/dem-grid.ts per plan ruling R4).
//
// Raw geotiff.js reads on purpose: no dependency on the app's loader here.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fromArrayBuffer } from 'geotiff';

interface SceneBbox {
  west: number;
  east: number;
  south: number;
  north: number;
}

interface SceneDef {
  id: string;
  name: string;
  bbox: SceneBbox;
}

/** Repo-wide nodata sentinel (int16 GeoTIFF nodata tag). */
const NODATA = -32768;
/** Per-scene minimum relief (m) — loess needs >250, gorge >400. */
const MIN_RELIEF: Record<string, number> = {
  'loess-yanan': 250,
  'gorge-daduhe': 400,
};
const BBOX_TOLERANCE_DEG = 0.001;

const scenes: SceneDef[] = JSON.parse(
  readFileSync('tools/scenes.config.json', 'utf8'),
) as SceneDef[];

function openDem(id: string) {
  const buffer = readFileSync(`public/assets/dem/${id}.tif`);
  const arrayBuffer = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
  return fromArrayBuffer(arrayBuffer);
}

for (const scene of scenes) {
  describe(`scene DEM fixture ${scene.id}`, () => {
    it('is an int16 EPSG:4326 GeoTIFF whose bbox matches scenes.config.json', async () => {
      const tiff = await openDem(scene.id);
      const image = await tiff.getImage();

      // Sample layout: 150..200 samples per axis.
      const width = image.getWidth();
      const height = image.getHeight();
      expect(width).toBeGreaterThanOrEqual(150);
      expect(width).toBeLessThanOrEqual(200);
      expect(height).toBeGreaterThanOrEqual(150);
      expect(height).toBeLessThanOrEqual(200);

      // int16 sample type (16 bits, signed integer format).
      expect(image.fileDirectory.getValue('BitsPerSample')[0]).toBe(16);
      expect(image.fileDirectory.getValue('SampleFormat')[0]).toBe(2);

      // EPSG:4326 geographic georeferencing.
      expect(image.getGeoKeys().GeographicTypeGeoKey).toBe(4326);

      // Nodata tag must be the repo-wide sentinel.
      expect(image.getGDALNoData()).toBe(NODATA);

      // Raster extent agrees with the configured bbox.
      const [minX, minY, maxX, maxY] = image.getBoundingBox();
      expect(minX).toBeCloseTo(scene.bbox.west, 3);
      expect(minY).toBeCloseTo(scene.bbox.south, 3);
      expect(maxX).toBeCloseTo(scene.bbox.east, 3);
      expect(maxY).toBeCloseTo(scene.bbox.north, 3);
      expect(Math.abs(minX - scene.bbox.west)).toBeLessThanOrEqual(BBOX_TOLERANCE_DEG);
      expect(Math.abs(minY - scene.bbox.south)).toBeLessThanOrEqual(BBOX_TOLERANCE_DEG);
      expect(Math.abs(maxX - scene.bbox.east)).toBeLessThanOrEqual(BBOX_TOLERANCE_DEG);
      expect(Math.abs(maxY - scene.bbox.north)).toBeLessThanOrEqual(BBOX_TOLERANCE_DEG);
    });

    it('has zero NODATA samples and enough relief for the flood demo', async () => {
      const tiff = await openDem(scene.id);
      const image = await tiff.getImage();
      const rasters = await image.readRasters();
      const data = rasters[0];
      expect(data).toBeInstanceOf(Int16Array);

      let nodataCount = 0;
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < data.length; i += 1) {
        const v = data[i] as number;
        if (v === NODATA) nodataCount += 1;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      expect(nodataCount).toBe(0);

      const relief = max - min;
      expect(relief).toBeGreaterThan(MIN_RELIEF[scene.id]);
    });
  });
}
