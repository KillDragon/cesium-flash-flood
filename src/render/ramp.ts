// src/render/ramp.ts — water-depth color ramp for the flood overlay and the
// legend (Task 10).
//
// Contract (plan Task 10 + binding global constraints):
//   - DEPTH_RAMP_MAX_M = 8 m: the depth at (and beyond) which the ramp
//     saturates.
//   - depthColor(depthM) returns [r, g, b, a] (0-255 per channel) by linear
//     interpolation between the two anchors:
//       0 m -> (120, 200, 255, 120)  pale translucent blue (shallow film)
//       8 m -> (10, 40, 120, 230)    deep opaque navy   (full depth)
//     R strictly decreases, blue strictly darkens and alpha strictly
//     increases along the ramp, so it reads monotonically as "deeper =
//     darker = more opaque". Depth < 0 clamps to 0 m; depth above
//     DEPTH_RAMP_MAX_M clamps to DEPTH_RAMP_MAX_M.
//   - Channels are rounded to integers; the anchors are integers, so the
//     endpoints round-trip exactly and intermediate values sit within +-1 of
//     exact linear interpolation.
//
// Pure function, no dependencies. Consumers: the terrain renderer (per-cell
// overlay colors) and ui/legend.ts (CSS gradient stops) — both derive from
// this single source so map and legend can never drift apart.
//
// Performance: allocation is one 4-tuple per call, which is negligible next
// to the per-cell work of the callers; no caching needed at demo scale.

/** Depth at which the ramp saturates, in meters. */
export const DEPTH_RAMP_MAX_M = 8;

/** Anchor color at 0 m: pale translucent blue. */
const COLOR_SHALLOW: readonly [number, number, number, number] = [120, 200, 255, 120];

/** Anchor color at DEPTH_RAMP_MAX_M: deep opaque navy. */
const COLOR_DEEP: readonly [number, number, number, number] = [10, 40, 120, 230];

/**
 * Maps a water depth in meters to an RGBA color on the depth ramp.
 *
 * The depth is clamped to [0, DEPTH_RAMP_MAX_M] and each channel is
 * linearly interpolated between the shallow and deep anchors, then rounded.
 * Total over all real inputs; a NaN depth propagates to NaN channels rather
 * than clamping (callers feed finite depths from the engine).
 */
export function depthColor(depthM: number): [number, number, number, number] {
  const t = Math.min(Math.max(depthM, 0), DEPTH_RAMP_MAX_M) / DEPTH_RAMP_MAX_M;
  const color: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c += 1) {
    color[c] = Math.round(COLOR_SHALLOW[c] + (COLOR_DEEP[c] - COLOR_SHALLOW[c]) * t);
  }
  return color;
}
