// src/render/flow-particles.ts — flow-direction particles along d8 flow paths
// (Task 12).
//
// Contract (plan Task 12 + binding global constraints):
//   - Input: `FloodResult.flowPaths` — Float32Arrays of [lon, lat, lon, lat,
//     ...] cell centers ordered upstream -> downstream (flood-engine.ts).
//   - Meters-per-degree approximation (same fixed choice as the engine):
//     longitude 111320 * cos(latitude), latitude 110540; the cosine factor is
//     evaluated at each segment's midpoint latitude.
//   - `resamplePath` re-emits a polyline at (approximately) equal meter
//     spacing. The first and last output points are the input endpoints
//     unchanged; interior spacings are the requested spacing up to floating
//     rounding; the final segment may be a short "runt" so the exact endpoint
//     survives. Total polyline length is preserved (samples interpolate the
//     input segments).
//   - `stepProgress(progress, dt, speed, len)` = ((progress * len) +
//     speed * dt) / len, wrapping mod 1 once it reaches 1 — a particle just
//     before the end (0.99 + a small step) restarts just past 0, never sits
//     at 1.x. A non-positive length has no distance scale and yields 0.
//   - `FlowParticles` (browser-only) owns one PointPrimitiveCollection and
//     one PointPrimitive per particle. `setPaths` distributes <= maxParticles
//     particles over the resampled paths, allocated proportionally to path
//     length (longest paths first when truncating) with staggered progress;
//     `update(dt)` advances every particle via stepProgress and rewrites its
//     position; `destroy()` removes and destroys the collection.
//
// Performance: `update` performs no per-frame allocations — positions are
// computed into a single scratch Cartesian3 (Cartesian3.fromDegrees with a
// `result` argument) and a reused [lon, lat] pair; Cesium's position setter
// clones the scratch into the point's internal storage. Resampling and point
// creation happen only in `setPaths`.
import * as Cesium from 'cesium';

/** Meters per degree of latitude (fixed approximation, same as the engine). */
const METERS_PER_DEG_LAT = 110540;

/** Meters per degree of longitude at the equator (scaled by cos(latitude)). */
const METERS_PER_DEG_LON = 111320;

/**
 * Segment length in meters between two [lon, lat] points, using the engine's
 * fixed approximation: dx * 111320 * cos(midpoint latitude), dy * 110540.
 */
function segmentMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const midLatRad = ((lat1 + lat2) / 2) * (Math.PI / 180);
  const dx = (lon2 - lon1) * METERS_PER_DEG_LON * Math.cos(midLatRad);
  const dy = (lat2 - lat1) * METERS_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

/** Vertex coincidence threshold in degrees (~0.1 mm) for endpoint snapping. */
const ENDPOINT_EPS_DEG = 1e-9;

/**
 * Re-emit a [lon, lat, ...] polyline at (approximately) equal meter spacing.
 *
 * Walks the polyline and emits a sample every `spacingMeters` of along-path
 * distance; the output always starts and ends at the exact input endpoints
 * (the last interior sample is snapped to the endpoint when they coincide,
 * so no duplicate vertex is emitted). A path with fewer than 2 points is
 * returned unchanged (copied). Throws RangeError for a non-positive spacing
 * or an odd-length (malformed) array.
 */
export function resamplePath(pts: Float32Array, spacingMeters: number): Float32Array {
  if (!(spacingMeters > 0)) {
    throw new RangeError(`resamplePath: spacingMeters must be positive, got ${spacingMeters}`);
  }
  if (pts.length % 2 !== 0) {
    throw new RangeError(`resamplePath: expected [lon, lat, ...] pairs, got odd length ${pts.length}`);
  }
  if (pts.length <= 2) return pts.slice();

  const out: number[] = [pts[0], pts[1]];
  let need = spacingMeters; // distance to walk before the next sample
  let cx = pts[0];
  let cy = pts[1];
  for (let i = 2; i < pts.length; i += 2) {
    const nx = pts[i];
    const ny = pts[i + 1];
    let seg = segmentMeters(cx, cy, nx, ny);
    while (seg >= need) {
      const t = need / seg;
      if (t >= 1) {
        cx = nx; // consuming the segment exactly: land on the vertex, no fp drift
        cy = ny;
      } else {
        cx += (nx - cx) * t;
        cy += (ny - cy) * t;
      }
      out.push(cx, cy);
      seg -= need;
      need = spacingMeters;
    }
    need -= seg;
    cx = nx;
    cy = ny;
  }

  // Finish at the exact endpoint: snap a coincident tail or append the runt.
  const lastLon = pts[pts.length - 2];
  const lastLat = pts[pts.length - 1];
  if (Math.abs(out[out.length - 2] - lastLon) <= ENDPOINT_EPS_DEG
    && Math.abs(out[out.length - 1] - lastLat) <= ENDPOINT_EPS_DEG) {
    out[out.length - 2] = lastLon;
    out[out.length - 1] = lastLat;
  } else {
    out.push(lastLon, lastLat);
  }
  return Float32Array.from(out);
}

/**
 * Advance a particle's progress along a path of `pathLengthMeters` meters:
 * ((progress * len) + speedMps * dtSeconds) / len, wrapped mod 1 once it
 * reaches 1 (0.99 + a small step lands just past 0, not at 1.x). A
 * non-positive path length has no distance scale and returns 0.
 */
export function stepProgress(
  progress: number,
  dtSeconds: number,
  speedMps: number,
  pathLengthMeters: number,
): number {
  if (!(pathLengthMeters > 0)) return 0;
  const next = (progress * pathLengthMeters + speedMps * dtSeconds) / pathLengthMeters;
  return next >= 1 ? next % 1 : next;
}

/**
 * Resample spacing along flow paths, in meters: comfortably below a DEM cell
 * so the particle motion reads as continuous flow, not cell-to-cell hops.
 */
const RESAMPLE_SPACING_M = 25;

// Particle visual speed: 3 x the engine's frontSpeedMps default (4 m/s) = 12
// m/s. Hardcoded rather than imported so the renderer's visual pacing is a
// deliberate presentation choice that survives retuning the engine default.
const PARTICLE_SPEED_MPS = 12;

/** One particle's track: a resampled path plus its walk state. */
interface ParticleTrack {
  /** Resampled [lon, lat, ...] samples (>= 2 points). */
  pts: Float32Array;
  /** Cumulative along-path meters at each sample; cum[0] === 0. */
  cum: Float32Array;
  /** Total path length in meters (cum[last]). */
  lengthM: number;
  /** Position along the path, 0 <= progress < 1. */
  progress: number;
}

/** Cumulative along-path meters at every vertex of a [lon, lat, ...] array. */
function cumulativeMeters(pts: Float32Array): Float32Array {
  const cum = new Float32Array(pts.length / 2);
  for (let i = 1; i < cum.length; i += 1) {
    cum[i] = cum[i - 1] + segmentMeters(pts[2 * i - 2], pts[2 * i - 1], pts[2 * i], pts[2 * i + 1]);
  }
  return cum;
}

/**
 * Animated white translucent points that trace the d8 flow paths downstream,
 * showing flow direction on top of the flood overlay.
 *
 * Browser-only (needs a live Cesium Viewer/scene); covered by typecheck +
 * build evidence and the Task 15 smoke pass. The visual constants (white
 * translucent, NearFarScalar(1.5e2, 2.0, 8.0e3, 0.6) scaling, depth test
 * disabled so ellipsoid-height points are not buried by terrain) are
 * presentation choices to be judged there.
 */
export class FlowParticles {
  private readonly viewer: Cesium.Viewer;
  private readonly maxParticles: number;
  private readonly collection: Cesium.PointPrimitiveCollection;
  /** PointPrimitive i renders ParticleTrack i (parallel arrays). */
  private readonly points: Cesium.PointPrimitive[] = [];
  private tracks: ParticleTrack[] = [];
  /** Scratch buffers reused by update() — no per-frame allocation. */
  private readonly scratch = new Cesium.Cartesian3();
  private readonly sampleOut: [number, number] = [0, 0];

  constructor(viewer: Cesium.Viewer, maxParticles = 600) {
    this.viewer = viewer;
    this.maxParticles = Math.max(0, Math.floor(maxParticles));
    this.collection = this.viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
  }

  /**
   * Replace the flow paths and redistribute the particles. Particles are
   * allocated proportionally to path length (uniform spatial density); when
   * the paths warrant more than maxParticles, shorter paths are truncated
   * first. Each path keeps at least one particle while slots last. Calling
   * with an empty list (or no usable paths) clears everything.
   */
  setPaths(paths: Float32Array[]): void {
    const built: Array<Omit<ParticleTrack, 'progress'>> = [];
    for (const p of paths) {
      if (p.length < 4) continue;
      const pts = resamplePath(p, RESAMPLE_SPACING_M);
      const cum = cumulativeMeters(pts);
      const lengthM = cum[cum.length - 1];
      if (lengthM > 0) built.push({ pts, cum, lengthM });
    }

    const totalLen = built.reduce((s, b) => s + b.lengthM, 0);
    const tracks: ParticleTrack[] = [];
    if (built.length > 0 && this.maxParticles > 0 && totalLen > 0) {
      // Count per path: >= 1 for every path while slots last (longest first),
      // then top up by largest deficit against the length-proportional share.
      const counts = new Array<number>(built.length).fill(0);
      const byLength = built
        .map((b, i) => ({ i, lengthM: b.lengthM }))
        .sort((a, b) => b.lengthM - a.lengthM);
      let slots = this.maxParticles;
      for (const { i } of byLength) {
        if (slots <= 0) break;
        counts[i] = 1;
        slots -= 1;
      }
      while (slots > 0) {
        let best = -1;
        let bestDeficit = 0;
        for (let i = 0; i < built.length; i += 1) {
          const deficit = (built[i].lengthM / totalLen) * this.maxParticles - counts[i];
          if (deficit > bestDeficit) {
            bestDeficit = deficit;
            best = i;
          }
        }
        if (best < 0) break; // every path already meets its share
        counts[best] += 1;
        slots -= 1;
      }
      for (let i = 0; i < built.length; i += 1) {
        // Stagger by half a slot so no particle sits exactly on the shared
        // path start; (j + 0.5) / count spreads the rest uniformly.
        for (let j = 0; j < counts[i]; j += 1) {
          tracks.push({ ...built[i], progress: (j + 0.5) / counts[i] });
        }
      }
    }
    this.tracks = tracks;

    // Sync the point primitives to the new track count.
    while (this.points.length > this.tracks.length) {
      this.collection.remove(this.points.pop()!);
    }
    while (this.points.length < this.tracks.length) {
      this.points.push(
        this.collection.add({
          position: new Cesium.Cartesian3(0, 0, 0), // replaced by update(0) below
          color: Cesium.Color.WHITE.withAlpha(0.65),
          pixelSize: 3,
          scaleByDistance: new Cesium.NearFarScalar(1.5e2, 2.0, 8.0e3, 0.6),
          // flowPaths carry no elevation, so points sit at ellipsoid height 0;
          // disabling the depth test keeps them visible over terrain.
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        }),
      );
    }
    this.update(0); // place every particle at its staggered start position
  }

  /**
   * Advance every particle by `dtSeconds` at the fixed visual speed and
   * rewrite its position. Allocation-free: positions go through the shared
   * scratch Cartesian3 and Cesium's position setter clones it internally.
   */
  update(dtSeconds: number): void {
    for (let i = 0; i < this.tracks.length; i += 1) {
      const track = this.tracks[i];
      track.progress = stepProgress(track.progress, dtSeconds, PARTICLE_SPEED_MPS, track.lengthM);
      this.sampleLonLat(track, track.progress, this.sampleOut);
      Cesium.Cartesian3.fromDegrees(this.sampleOut[0], this.sampleOut[1], 0, undefined, this.scratch);
      this.points[i].position = this.scratch;
    }
  }

  /** Remove and destroy the point collection; safe to call twice. */
  destroy(): void {
    if (this.collection.isDestroyed()) return;
    this.viewer.scene.primitives.remove(this.collection); // destroys it
    this.tracks = [];
    this.points.length = 0;
  }

  /**
   * Interpolate the [lon, lat] at `progress` along `track` into `out`
   * (binary search over the cumulative distances; segment lengths are equal
   * post-resample, so any search strategy is cheap — this one is exact for
   * the final runt segment too).
   */
  private sampleLonLat(track: ParticleTrack, progress: number, out: [number, number]): void {
    const { pts, cum, lengthM } = track;
    const d = Math.min(Math.max(progress, 0), 1) * lengthM;
    let lo = 0;
    let hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const segLen = cum[hi] - cum[lo];
    const f = segLen > 0 ? (d - cum[lo]) / segLen : 0;
    out[0] = pts[2 * lo] + (pts[2 * lo + 2] - pts[2 * lo]) * f;
    out[1] = pts[2 * lo + 1] + (pts[2 * lo + 3] - pts[2 * lo + 1]) * f;
  }
}
