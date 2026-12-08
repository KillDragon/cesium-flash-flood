// tests/ramp.test.ts — depth color ramp (Task 10).
//
// Contract (plan Task 10 + binding global constraints):
//   - DEPTH_RAMP_MAX_M = 8.
//   - depthColor maps 0 m -> (120, 200, 255, 120) and 8 m -> (10, 40, 120,
//     230) with piecewise-linear RGBA in between; depth < 0 clamps to 0 m and
//     depth > DEPTH_RAMP_MAX_M clamps to DEPTH_RAMP_MAX_M, so the ramp is
//     total over all real depths.
//   - Sampled at 0, 2, 4, 6, 8 m: R strictly decreases, B (blue) strictly
//     darkens, alpha strictly increases, and every channel tracks exact
//     linear interpolation between the anchors to within +-1 (integer
//     rounding of the anchors is exact, so endpoint asserts use equality).
//
// createLegend is a static DOM widget whose look is judged in the Task 15
// smoke pass; these unit tests cover depthColor only (per the brief).
import { describe, expect, it } from 'vitest';
import { DEPTH_RAMP_MAX_M, depthColor } from '../src/render/ramp';

// Ramp anchors, [r, g, b, a] with 0-255 channels.
const SHALLOW = [120, 200, 255, 120] as const; // 0 m
const DEEP = [10, 40, 120, 230] as const; // 8 m

describe('DEPTH_RAMP_MAX_M', () => {
  it('is 8 (binding global constraint)', () => {
    expect(DEPTH_RAMP_MAX_M).toBe(8);
  });
});

describe('depthColor (endpoints)', () => {
  it('maps 0 m to the shallow anchor (120, 200, 255, 120)', () => {
    expect(depthColor(0)).toEqual([120, 200, 255, 120]);
  });

  it('maps 8 m to the deep anchor (10, 40, 120, 230)', () => {
    expect(depthColor(8)).toEqual([10, 40, 120, 230]);
  });
});

describe('depthColor (clamping)', () => {
  it('clamps negative depth to the 0 m color', () => {
    expect(depthColor(-5)).toEqual(depthColor(0));
  });

  it('clamps out-of-range depth to the 8 m color', () => {
    expect(depthColor(99)).toEqual(depthColor(8));
  });
});

describe('depthColor (midpoint monotonicity + linearity)', () => {
  const depths = [0, 2, 4, 6, 8];
  const colors = depths.map(depthColor);

  it('strictly decreases R across 0, 2, 4, 6, 8 m', () => {
    for (let k = 1; k < colors.length; k += 1) {
      expect(colors[k][0]).toBeLessThan(colors[k - 1][0]);
    }
  });

  it('strictly darkens blue (B) across 0, 2, 4, 6, 8 m', () => {
    for (let k = 1; k < colors.length; k += 1) {
      expect(colors[k][2]).toBeLessThan(colors[k - 1][2]);
    }
  });

  it('strictly increases alpha across 0, 2, 4, 6, 8 m', () => {
    for (let k = 1; k < colors.length; k += 1) {
      expect(colors[k][3]).toBeGreaterThan(colors[k - 1][3]);
    }
  });

  it('tracks exact linear interpolation on every channel within +-1 rounding', () => {
    for (let k = 0; k < depths.length; k += 1) {
      const t = depths[k] / DEPTH_RAMP_MAX_M;
      for (let c = 0; c < 4; c += 1) {
        const expected = SHALLOW[c] + (DEEP[c] - SHALLOW[c]) * t;
        expect(Math.abs(colors[k][c] - expected)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('hits the channel midpoint at 4 m within +-1 rounding', () => {
    const mid = depthColor(4);
    for (let c = 0; c < 4; c += 1) {
      expect(Math.abs(mid[c] - (SHALLOW[c] + DEEP[c]) / 2)).toBeLessThanOrEqual(1);
    }
  });
});
