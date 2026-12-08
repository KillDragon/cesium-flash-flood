// src/ui/legend.ts — static depth legend widget (Task 10).
//
// Contract (plan Task 10):
//   - createLegend(container) builds the legend DOM and appends it to
//     `container`. Fire-and-forget: the widget is static — no state, no
//     updates, no pointer interactions (pointer-events: none in CSS).
//   - The color bar samples ~64 stops from the same depthColor ramp the flood
//     overlay uses and bakes them into one CSS linear-gradient, so the legend
//     always matches the map. Shallow (0 m) at the top, deep (8 m) at the
//     bottom; ticks at 0, 2, 4, 6, 8 m; title 「水深 (m)」.
//   - All visuals live in src/ui/styles.css under the `depth-legend*` class
//     names (this file only assigns classes and the gradient background).
import { DEPTH_RAMP_MAX_M, depthColor } from '../render/ramp';

/** Gradient stops sampled from depthColor for the CSS bar (smooth at ~2 px/stop). */
const GRADIENT_STOPS = 64;

/** Tick marks along the bar, in meters (top to bottom). */
const TICK_DEPTHS_M: readonly number[] = [0, 2, 4, 6, 8];

/** Formats an RGBA tuple (0-255 channels) as a CSS color string. */
function rgbaCss([r, g, b, a]: readonly [number, number, number, number]): string {
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

/** Builds the vertical CSS gradient for the 0 -> DEPTH_RAMP_MAX_M ramp. */
function depthRampCssGradient(): string {
  const stops: string[] = [];
  for (let i = 0; i < GRADIENT_STOPS; i += 1) {
    const fraction = i / (GRADIENT_STOPS - 1);
    const stop = `${rgbaCss(depthColor(fraction * DEPTH_RAMP_MAX_M))} ${(fraction * 100).toFixed(2)}%`;
    stops.push(stop);
  }
  return `linear-gradient(to bottom, ${stops.join(', ')})`;
}

/**
 * Builds the depth legend — title, 0–8 m gradient bar and tick labels — and
 * appends it to `container`. Call once; the widget never re-renders.
 */
export function createLegend(container: HTMLElement): void {
  const root = document.createElement('div');
  root.className = 'depth-legend';

  const title = document.createElement('div');
  title.className = 'depth-legend__title';
  title.textContent = '水深 (m)';
  root.appendChild(title);

  const body = document.createElement('div');
  body.className = 'depth-legend__body';

  const bar = document.createElement('div');
  bar.className = 'depth-legend__bar';
  bar.style.background = depthRampCssGradient();
  body.appendChild(bar);

  const ticks = document.createElement('div');
  ticks.className = 'depth-legend__ticks';
  for (const depth of TICK_DEPTHS_M) {
    const tick = document.createElement('div');
    tick.className = 'depth-legend__tick';
    tick.style.top = `${(depth / DEPTH_RAMP_MAX_M) * 100}%`;

    const mark = document.createElement('span');
    mark.className = 'depth-legend__tick-mark';
    const label = document.createElement('span');
    label.className = 'depth-legend__tick-label';
    label.textContent = String(depth);

    tick.append(mark, label);
    ticks.appendChild(tick);
  }
  body.appendChild(ticks);

  root.appendChild(body);
  container.appendChild(root);
}
