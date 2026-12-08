// src/scenes.ts — demo scene registry (Task 15).
//
// Contract (plan Task 15):
//   - SCENES lists the two demo scenes; ids/names/camera boxes mirror
//     tools/scenes.config.json (the camera is the scene bbox, flown to via
//     viewer.camera.flyTo(Rectangle.fromDegrees(...))).
//   - demUrl is the repo-relative public path ('assets/dem/<id>.tif'); the app
//     layer resolves it against document.baseURI before fetching so the same
//     string works for the main thread AND inside the worker (a worker's
//     location is its module URL, so a bare relative path would miss).
//   - examplePolygon is a hardcoded ~2x2 km LonLat ring over a clear channel,
//     derived WITHOUT eyeballs (numbers + method in the task-15 report): every
//     ~2x2 km window inset in the DEM was scored, the low-mean (valley-floor)
//     band kept, each candidate run through the real runAnalysis pipeline, and
//     the window with the longest total d8 flow-path meters won — i.e. the
//     clearest channel network the engine can flood and animate.
import type { LonLat } from './engine/rasterize';

/** One demo scene: DEM source, framing rectangle and built-in example ring. */
export interface SceneDef {
  id: string;
  name: string;
  /** Repo-relative public path of the scene DEM GeoTIFF. */
  demUrl: string;
  /** Camera framing rectangle (the scene bbox), in degrees. */
  camera: { west: number; south: number; east: number; north: number };
  /** ~2x2 km ring over a clear channel, [lonDeg, latDeg] (closure implicit). */
  examplePolygon: LonLat[];
}

/** The two demo scenes (see header). */
export const SCENES: SceneDef[] = [
  {
    id: 'loess-yanan',
    name: '陕北黄土梁峁沟壑',
    demUrl: 'assets/dem/loess-yanan.tif',
    camera: { west: 109.35, south: 36.55, east: 109.42, north: 36.61 },
    // Window cells r0=110 c0=110 (64x52 cells, 4.04 km2): valley floor at
    // mean 1107.7 m (min 1019 m, relief 216 m); auto-analysis yields 16 flow
    // paths totalling 28.7 km, 3328 masked cells, peak 0.31 km2 wet.
    examplePolygon: [
      [109.3885, 36.571404],
      [109.4109, 36.571404],
      [109.4109, 36.553158],
      [109.3885, 36.553158],
    ],
  },
  {
    id: 'gorge-daduhe',
    name: '大渡河高山峡谷',
    demUrl: 'assets/dem/gorge-daduhe.tif',
    camera: { west: 102.12, south: 29.85, east: 102.19, north: 29.91 },
    // Window cells r0=98 c0=130 (59x52 cells, 4.02 km2): gorge floor at mean
    // 1778.9 m (min 1512 m, relief 711 m); auto-analysis yields 14 flow paths
    // totalling 25.7 km, 3068 masked cells, peak 0.50 km2 wet.
    examplePolygon: [
      [102.1655, 29.875614],
      [102.18615, 29.875614],
      [102.18615, 29.857368],
      [102.1655, 29.857368],
    ],
  },
];
