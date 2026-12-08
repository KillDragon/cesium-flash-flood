// tests/scenes.test.ts — src/scenes.ts (Task 15).
//
// Lightweight data-contract coverage per the plan: SCENES.length === 2, each
// demUrl points at an existing committed public file (existsSync), and each
// examplePolygon has >= 3 vertices strictly inside the scene camera bbox with
// a margin. Bonus assertions (cheap, strengthen the contract): the scene set
// and camera boxes agree with tools/scenes.config.json, and each example
// polygon spans ~2 x 2 km so the demo scenario is visible at demo scale.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SCENES } from '../src/scenes';
import type { LonLat } from '../src/engine/rasterize';

/** Minimum inset of every example-polygon vertex from the camera bbox (deg). */
const BBOX_MARGIN_DEG = 5e-4; // ~50 m — windows are derived >= 2 cells inset

/** Fixed meters-per-degree approximation used repo-wide. */
const METERS_PER_DEG_LAT = 110540;
const METERS_PER_DEG_LON_AT_EQUATOR = 111320;

interface SceneConfigEntry {
  id: string;
  name: string;
  bbox: { west: number; east: number; south: number; north: number };
}

const config: SceneConfigEntry[] = JSON.parse(
  readFileSync('tools/scenes.config.json', 'utf8'),
) as SceneConfigEntry[];

/** Shoelace area of a lon/lat ring in km^2 (small-extent planar approximation). */
function ringAreaKm2(ring: LonLat[], centerLat: number): number {
  const mPerLon = METERS_PER_DEG_LON_AT_EQUATOR * Math.cos((centerLat * Math.PI) / 180);
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += (x1 * mPerLon) * (y2 * METERS_PER_DEG_LAT) - (x2 * mPerLon) * (y1 * METERS_PER_DEG_LAT);
  }
  return Math.abs(sum) / 2 / 1e6;
}

describe('SCENES', () => {
  it('defines exactly the two configured scenes with matching ids and cameras', () => {
    expect(SCENES).toHaveLength(2);
    expect(SCENES.map((s) => s.id).sort()).toEqual(config.map((s) => s.id).sort());
    for (const scene of SCENES) {
      const entry = config.find((c) => c.id === scene.id);
      expect(entry).toBeDefined();
      expect(scene.name).toBe(entry!.name);
      expect(scene.camera).toEqual(entry!.bbox);
    }
  });

  it('points every demUrl at an existing committed public file', () => {
    for (const scene of SCENES) {
      expect(scene.demUrl.startsWith('assets/dem/')).toBe(true);
      const path = join('public', scene.demUrl);
      expect(existsSync(path)).toBe(true);
    }
  });

  it('gives every scene an examplePolygon of >= 3 vertices inside the bbox with margin', () => {
    for (const scene of SCENES) {
      const { west, south, east, north } = scene.camera;
      expect(scene.examplePolygon.length).toBeGreaterThanOrEqual(3);
      for (const [lon, lat] of scene.examplePolygon) {
        expect(lon).toBeGreaterThan(west + BBOX_MARGIN_DEG);
        expect(lon).toBeLessThan(east - BBOX_MARGIN_DEG);
        expect(lat).toBeGreaterThan(south + BBOX_MARGIN_DEG);
        expect(lat).toBeLessThan(north - BBOX_MARGIN_DEG);
      }
    }
  });

  it('spans every examplePolygon at ~2 x 2 km (the visible demo scale)', () => {
    for (const scene of SCENES) {
      const centerLat = (scene.camera.south + scene.camera.north) / 2;
      const areaKm2 = ringAreaKm2(scene.examplePolygon, centerLat);
      expect(areaKm2).toBeGreaterThan(3.2);
      expect(areaKm2).toBeLessThan(4.8);
    }
  });
});
