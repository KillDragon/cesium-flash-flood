// src/render/ramp.ts — water-depth color ramp for the flood overlay and the
// legend (Task 10).
//
// Contract (owner visual ruling 2026-12-08, superseding the plan Task 10
// linear-alpha anchors; hue anchors unchanged):
//   - DEPTH_RAMP_MAX_M = 8 m: the depth at (and beyond) which the ramp
//     saturates.
//   - Hue: RGB linearly interpolated between the two anchors
//       0 m -> (120, 200, 255)  pale blue
//       8 m -> (10, 40, 120)    deep navy
//     R strictly decreases and blue strictly darkens along the ramp, so the
//     hue still reads monotonically as "deeper = darker".
//   - Alpha: fast-rise power curve, dry cells invisible:
//       alpha(d) = 0                         for d <= 0
//       alpha(d) = round(230 * (d/8)^0.26)   for 0 < d <= 8
//     WHY the re-rule: with linear alpha the owner could not read the flood
//     against the terrain — the 0 m anchor painted a ~47%-opacity pale-blue
//     film over every dry cell from t=0, while typical propagating depths
//     (0.3-1 m) stayed nearly transparent. The power curve reaches 112 at
//     0.5 m and 134 at 1 m yet still saturates at 230, so shallow water
//     reads clearly against the loess/gorge imagery, and dry cells vanish
//     entirely (the film disappears with no render-code change). Depth < 0
//     clamps to 0 m; depth above DEPTH_RAMP_MAX_M clamps to
//     DEPTH_RAMP_MAX_M.
//   - Channels are rounded to integers; the hue anchors are integers, so
//     the hue endpoints round-trip exactly and intermediate hues sit within
//     +-1 of exact linear interpolation. Alpha is exact at the pinned
//     depths by construction (round of the closed-form value).
//
// Pure function, no dependencies. Consumers: the terrain renderer (per-cell
// overlay colors) and ui/legend.ts (CSS gradient stops) — both derive from
// this single source so map and legend can never drift apart. The legend's
// bottom edge becoming transparent is semantically correct: no water, no
// color.
//
// Performance: allocation is one 4-tuple per call; one Math.pow rides along
// with it. Both are negligible next to the per-cell attribute write the
// callers perform; no caching needed at demo scale.

/** Depth at which the ramp saturates, in meters. */
export const DEPTH_RAMP_MAX_M = 8;

/** Anchor hue at 0 m: pale blue. */
const HUE_SHALLOW: readonly [number, number, number] = [120, 200, 255];

/** Anchor hue at DEPTH_RAMP_MAX_M: deep navy. */
const HUE_DEEP: readonly [number, number, number] = [10, 40, 120];

/** Alpha at (and beyond) DEPTH_RAMP_MAX_M. */
const ALPHA_DEEP = 230;

/** Exponent of the fast-rise alpha power curve (0 < p < 1 rises fast). */
const ALPHA_EXPONENT = 0.26;

/**
 * Maps a water depth in meters to an RGBA color on the depth ramp.
 *
 * The depth is clamped to [0, DEPTH_RAMP_MAX_M]; RGB is linearly
 * interpolated between the hue anchors, and alpha follows the fast-rise
 * power curve above (0 when dry). Both are rounded. Total over all real
 * inputs; a NaN depth propagates to NaN channels rather than clamping
 * (callers feed finite depths from the engine).
 */
export function depthColor(depthM: number): [number, number, number, number] {
  const t = Math.min(Math.max(depthM, 0), DEPTH_RAMP_MAX_M) / DEPTH_RAMP_MAX_M;
  const color: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 3; c += 1) {
    color[c] = Math.round(HUE_SHALLOW[c] + (HUE_DEEP[c] - HUE_SHALLOW[c]) * t);
  }
  // `depthM <= 0` (not a `t` test) so a NaN depth falls through to the
  // formula and propagates as a NaN alpha, matching the RGB channels.
  color[3] = depthM <= 0 ? 0 : Math.round(ALPHA_DEEP * Math.pow(t, ALPHA_EXPONENT));
  return color;
}
