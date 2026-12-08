// tests/flow-particles.test.ts — flow-direction particle pure functions (Task 12).
//
// Contract (plan Task 12 + binding global constraints):
//   - stepProgress(progress, dt, speed, len) = ((progress * len) + speed * dt)
//     / len, wrapping mod 1 once the result reaches 1 (0.99 + a small step
//     lands just past 0, never at 1.x). A non-positive path length has no
//     distance scale and parks the particle at 0.
//   - resamplePath(pts, spacingMeters) re-emits the polyline at (approx)
//     equal meter spacing using the same meters-per-degree approximation as
//     the engine: longitude 111320 * cos(latitude), latitude 110540, with the
//     cos factor taken at each segment's midpoint latitude. The first and
//     last points are the input endpoints unchanged, every interior spacing
//     sits within +-20% of the requested spacing, and the total polyline
//     length is preserved within +-5%.
//
// FlowParticles itself is browser-only (Cesium viewer/scene) and is covered
// by typecheck + build evidence plus the Task 15 smoke pass, per the brief.
import { describe, expect, it } from 'vitest';
import { resamplePath, stepProgress } from '../src/render/flow-particles';

/** Segment length in meters using the documented degree approximation. */
function segMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const midLatRad = ((lat1 + lat2) / 2) * (Math.PI / 180);
  const dx = (lon2 - lon1) * 111320 * Math.cos(midLatRad);
  const dy = (lat2 - lat1) * 110540;
  return Math.hypot(dx, dy);
}

/** Total polyline length in meters of a [lon, lat, lon, lat, ...] array. */
function pathLengthMeters(pts: Float32Array): number {
  let total = 0;
  for (let i = 2; i < pts.length; i += 2) {
    total += segMeters(pts[i - 2], pts[i - 1], pts[i], pts[i + 1]);
  }
  return total;
}

/** Straight east-west path along the 30th parallel: 10 x ~1928 m segments. */
function eastWestPath(): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= 10; i += 1) pts.push(i * 0.02, 30);
  return Float32Array.from(pts);
}

/** Zigzag path near latitude 30 that turns at every vertex. */
function zigzagPath(): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= 8; i += 1) pts.push(i * 0.01, 30 + (i % 2 === 0 ? 0 : 0.005));
  return Float32Array.from(pts);
}

/** Due-north path exercising the 110540 m/deg latitude factor. */
function northSouthPath(): Float32Array {
  const pts: number[] = [];
  for (let i = 0; i <= 10; i += 1) pts.push(114, i * 0.02);
  return Float32Array.from(pts);
}

describe('stepProgress', () => {
  it('advances by speed*dt over the path length: (0.5, 1, 4, 100) -> 0.54', () => {
    expect(stepProgress(0.5, 1, 4, 100)).toBeCloseTo(0.54, 10);
  });

  it('starts from zero progress exactly: (0, 1, 4, 100) -> 0.04', () => {
    expect(stepProgress(0, 1, 4, 100)).toBeCloseTo(0.04, 10);
  });

  it('wraps mod 1 just past the end: (0.99, 1, 4, 100) -> 0.03 (< 0.05)', () => {
    const next = stepProgress(0.99, 1, 4, 100);
    expect(next).toBeGreaterThanOrEqual(0);
    expect(next).toBeLessThan(0.05);
    expect(next).toBeCloseTo(0.03, 10);
  });

  it('lands exactly on 1.0 and wraps to 0, never 1.x', () => {
    expect(stepProgress(0.96, 1, 4, 100)).toBe(0);
  });

  it('wraps repeatedly for a step larger than the remaining path', () => {
    // (0.1 * 100 + 300) / 100 = 3.1 -> 0.1
    expect(stepProgress(0.1, 1, 300, 100)).toBeCloseTo(0.1, 10);
  });

  it('returns 0 for a non-positive path length (no distance scale)', () => {
    expect(stepProgress(0.7, 1, 4, 0)).toBe(0);
    expect(stepProgress(0.7, 1, 4, -10)).toBe(0);
  });
});

describe('resamplePath (invariants)', () => {
  const cases: Array<[string, Float32Array, number]> = [
    ['east-west along lat 30', eastWestPath(), 1000],
    ['zigzag with a turn at every vertex', zigzagPath(), 500],
    ['due-north (latitude meter factor)', northSouthPath(), 1000],
  ];

  for (const [name, path, spacing] of cases) {
    it(`${name}: preserves endpoints exactly`, () => {
      const out = resamplePath(path, spacing);
      expect(out.length).toBeGreaterThanOrEqual(4);
      expect(out[0]).toBe(path[0]);
      expect(out[1]).toBe(path[1]);
      expect(out[out.length - 2]).toBe(path[path.length - 2]);
      expect(out[out.length - 1]).toBe(path[path.length - 1]);
    });

    it(`${name}: interior spacings within +-20% of ${spacing} m`, () => {
      const out = resamplePath(path, spacing);
      const n = out.length / 2;
      // All segments except the final runt to the exact endpoint.
      for (let i = 1; i < n - 1; i += 1) {
        const d = segMeters(out[2 * i - 2], out[2 * i - 1], out[2 * i], out[2 * i + 1]);
        expect(d).toBeGreaterThan(0.8 * spacing);
        expect(d).toBeLessThan(1.2 * spacing);
      }
    });

    it(`${name}: final segment never exceeds the spacing`, () => {
      const out = resamplePath(path, spacing);
      const n = out.length / 2;
      const d = segMeters(out[2 * n - 4], out[2 * n - 3], out[2 * n - 2], out[2 * n - 1]);
      expect(d).toBeLessThanOrEqual(spacing * 1.000001);
    });

    it(`${name}: total length preserved within +-5%`, () => {
      const out = resamplePath(path, spacing);
      const before = pathLengthMeters(path);
      const after = pathLengthMeters(out);
      expect(after).toBeGreaterThan(0.95 * before);
      expect(after).toBeLessThan(1.05 * before);
    });
  }
});

describe('resamplePath (degenerate inputs)', () => {
  it('returns a copy for a path with fewer than 2 points', () => {
    const empty = new Float32Array(0);
    expect(resamplePath(empty, 100)).toEqual(empty);
    const single = Float32Array.from([114, 30]);
    expect(resamplePath(single, 100)).toEqual(single);
  });

  it('returns just the endpoints when the path is shorter than one spacing', () => {
    const path = Float32Array.from([0, 0, 0.001, 0]); // ~97 m at the equator
    const out = resamplePath(path, 1000);
    expect(out.length).toBe(4);
    expect(out[0]).toBe(path[0]);
    expect(out[1]).toBe(path[1]);
    expect(out[2]).toBe(path[2]);
    expect(out[3]).toBe(path[3]);
  });

  it('throws RangeError for non-positive spacing', () => {
    const path = eastWestPath();
    expect(() => resamplePath(path, 0)).toThrow(RangeError);
    expect(() => resamplePath(path, -5)).toThrow(RangeError);
  });

  it('throws RangeError for an odd-length (malformed) point array', () => {
    expect(() => resamplePath(Float32Array.from([0, 0, 1]), 100)).toThrow(RangeError);
  });
});
