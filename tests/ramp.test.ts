// tests/ramp.test.ts — depth color ramp (Task 10; alpha re-ruled 2026-12-08).
//
// Contract (owner visual ruling 2026-12-08 + binding global constraints):
//   - DEPTH_RAMP_MAX_M = 8.
//   - depthColor maps 0 m -> (120, 200, 255, 0) and 8 m -> (10, 40, 120,
//     230). RGB is piecewise-linear between the anchors; depth < 0 clamps
//     to 0 m and depth > DEPTH_RAMP_MAX_M clamps to DEPTH_RAMP_MAX_M, so
//     the ramp is total over all real depths.
//   - Alpha is a fast-rise power curve so shallow water reads against the
//     terrain and dry cells are invisible: alpha(d) = 0 for d <= 0, else
//     round(230 * (d/8)^0.26). Exact pinned integers: 0.5 m -> 112,
//     1 m -> 134, 2.5 m -> 170, 8 m -> 230.
//   - Sampled at 0, 2, 4, 6, 8 m: R strictly decreases, B (blue) strictly
//     darkens, alpha strictly increases, and RGB tracks exact linear
//     interpolation to within +-1 (integer rounding of the anchors is
//     exact, so endpoint asserts use equality).
//
// createLegend is a static DOM widget whose look is judged in the Task 15
// smoke pass; these unit tests cover depthColor only (per the brief).
import { describe, expect, it } from 'vitest';
import { DEPTH_RAMP_MAX_M, depthColor } from '../src/render/ramp';

// Ramp hue anchors, [r, g, b] with 0-255 channels.
const SHALLOW = [120, 200, 255] as const; // 0 m
const DEEP = [10, 40, 120] as const; // 8 m
const ALPHA_DEEP = 230; // alpha at 8 m
const ALPHA_EXPONENT = 0.26; // fast-rise power-curve exponent

/** The contract's closed-form alpha, so the sweep asserts the math itself. */
function expectedAlpha(depthM: number): number {
  return depthM <= 0 ? 0 : Math.round(ALPHA_DEEP * Math.pow(depthM / DEPTH_RAMP_MAX_M, ALPHA_EXPONENT));
}

describe('DEPTH_RAMP_MAX_M', () => {
  it('is 8 (binding global constraint)', () => {
    expect(DEPTH_RAMP_MAX_M).toBe(8);
  });
});

describe('depthColor (endpoints)', () => {
  it('maps 0 m to the shallow hue with zero alpha (dry = invisible)', () => {
    expect(depthColor(0)).toEqual([120, 200, 255, 0]);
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

describe('depthColor (alpha fast-rise power curve)', () => {
  it('pins the exact integers at the ruling depths (0.5, 1, 2.5, 8 m)', () => {
    expect(depthColor(0.5)[3]).toBe(112);
    expect(depthColor(1)[3]).toBe(134);
    expect(depthColor(2.5)[3]).toBe(170);
    expect(depthColor(8)[3]).toBe(230);
  });

  it('matches the closed form round(230 * (d/8)^0.26) on a 0.1 m sweep to saturation', () => {
    for (let dm = 0; dm <= 80; dm += 1) {
      expect(depthColor(dm / 10)[3]).toBe(expectedAlpha(dm / 10));
    }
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

  it('tracks exact linear interpolation on the RGB channels within +-1 rounding', () => {
    for (let k = 0; k < depths.length; k += 1) {
      const t = depths[k] / DEPTH_RAMP_MAX_M;
      for (let c = 0; c < 3; c += 1) {
        const expected = SHALLOW[c] + (DEEP[c] - SHALLOW[c]) * t;
        expect(Math.abs(colors[k][c] - expected)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('hits the hue midpoint at 4 m within +-1; alpha at 4 m follows the power curve, not the midpoint', () => {
    const mid = depthColor(4);
    for (let c = 0; c < 3; c += 1) {
      expect(Math.abs(mid[c] - (SHALLOW[c] + DEEP[c]) / 2)).toBeLessThanOrEqual(1);
    }
    expect(mid[3]).toBe(expectedAlpha(4)); // 192, not the linear 175
  });
});
