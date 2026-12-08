// src/ui/stats-panel.ts — flood statistics curves panel (Task 14).
//
// Contract (plan Task 14 + binding global constraints):
//   - StatsPanel(container) appends a 260–420 px wide panel holding a legend
//     row and ONE canvas hand-drawn with 2D context (no new deps):
//       面积 (km²), 水量 (万m³), 最大水深 (m)
//     Each series is max-normalized to its own peak (the units differ, so a
//     shared axis would be meaningless — normalized curves are the honest
//     encoding), plotted over time 0..durationSeconds.
//   - setSeries(stats, durationSeconds) adopts a FloodStats timeline and
//     redraws; setCursor(t) moves a vertical cursor line (with per-series
//     dots at the cursor's interpolated values) and redraws. Every redraw
//     re-measures the CSS box, so a resized panel self-corrects on the next
//     update.
//   - The canvas is devicePixelRatio-aware: the bitmap is dpr× the CSS size
//     and the context is scaled so drawing code works in CSS pixels.
//   - Series colors are the dataviz reference palette's dark-mode categorical
//     slots 1–3 in fixed order, validated against this panel's dark slate
//     surface (#0f172a) — CVD ΔE 9.4, normal-vision ΔE 26.5, contrast ≥ 3:1.
//     Legend text wears ink tokens, never the series colors.
//   - Passive widget: pointer-events none (like the depth legend), the cursor
//     is driven by playback via setCursor.

import type { FloodStats } from '../engine/flood-engine';

/** Plot area height in CSS pixels (panel width is fluid, 260–420 px in CSS). */
const PLOT_HEIGHT_PX = 150;

/** Inner padding around the plot, in CSS pixels. */
const PLOT_PADDING_PX = 8;

/** Hairline horizontal guides at these normalized heights (recessive grid). */
const GRID_FRACTIONS: readonly number[] = [0.25, 0.5, 0.75];

/** One legend/curve definition: label, unit conversion, color, source array. */
interface SeriesSpec {
  /** Legend label, verbatim Chinese + unit (binding global constraint). */
  readonly label: string;
  /** Raw per-step values from FloodStats. */
  readonly values: (stats: FloodStats) => Float32Array;
  /** Line color (dataviz dark categorical slot 1–3, fixed order). */
  readonly color: string;
}

const SERIES: readonly SeriesSpec[] = [
  { label: '面积 (km²)', values: (s) => s.areaM2, color: '#3987e5' },
  { label: '水量 (万m³)', values: (s) => s.volumeM3, color: '#d95926' },
  { label: '最大水深 (m)', values: (s) => s.maxDepthM, color: '#199e70' },
];

/** Panel chrome colors, kept in lockstep with src/ui/styles.css. */
const INK_GUIDE = 'rgba(255, 255, 255, 0.08)';
const INK_BASELINE = 'rgba(255, 255, 255, 0.18)';
const INK_CURSOR = 'rgba(255, 255, 255, 0.75)';
const SURFACE = '#0f172a'; // dot rings so cursor dots read on crossing lines

/** Flood statistics curves panel (see header). */
export class StatsPanel {
  private readonly canvas: HTMLCanvasElement;
  /** Normalized (0..1) series sampled on their own timeline, or null. */
  private curves: readonly { normalized: Float32Array; times: Float32Array }[] | null = null;
  private durationSeconds = 0;
  private cursorSeconds: number | null = null;

  constructor(container: HTMLElement) {
    const root = document.createElement('div');
    root.className = 'stats-panel';

    const legend = document.createElement('div');
    legend.className = 'stats-panel__legend';
    for (const series of SERIES) {
      const item = document.createElement('span');
      item.className = 'stats-panel__legend-item';

      const swatch = document.createElement('span');
      swatch.className = 'stats-panel__legend-swatch';
      swatch.style.background = series.color; // identity mark; text stays ink

      const label = document.createElement('span');
      label.textContent = series.label;

      item.append(swatch, label);
      legend.appendChild(item);
    }
    root.appendChild(legend);

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'stats-panel__canvas';
    root.appendChild(this.canvas);

    container.appendChild(root);
  }

  /** Adopts a stats timeline (own time base) and redraws everything. */
  setSeries(stats: FloodStats, durationSeconds: number): void {
    this.durationSeconds = Math.max(0, durationSeconds);
    this.curves = SERIES.map(({ values }) => {
      const raw = values(stats);
      let max = 0;
      for (let i = 0; i < raw.length; i += 1) max = Math.max(max, raw[i]);
      const normalized = new Float32Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) {
        normalized[i] = max > 0 ? raw[i] / max : 0; // flat 0 when all-zero
      }
      return { normalized, times: stats.timeSeconds };
    });
    this.redraw();
  }

  /** Moves the cursor line to time `t` seconds (clamped) and redraws. */
  setCursor(t: number): void {
    this.cursorSeconds = t;
    this.redraw();
  }

  /** Full redraw: grid, curves, cursor. Bitmap tracks devicePixelRatio. */
  private redraw(): void {
    const cssWidth = this.canvas.clientWidth || 320;
    const cssHeight = PLOT_HEIGHT_PX;
    const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
    const bitmapWidth = Math.max(1, Math.round(cssWidth * dpr));
    const bitmapHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (this.canvas.width !== bitmapWidth) this.canvas.width = bitmapWidth;
    if (this.canvas.height !== bitmapHeight) this.canvas.height = bitmapHeight;

    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); // draw in CSS pixels
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    const left = PLOT_PADDING_PX;
    const right = cssWidth - PLOT_PADDING_PX;
    const top = PLOT_PADDING_PX;
    const bottom = cssHeight - PLOT_PADDING_PX;
    const plotW = right - left;
    const plotH = bottom - top;
    if (plotW <= 0 || plotH <= 0) return;

    // Recessive hairline guides + baseline.
    ctx.lineWidth = 1;
    ctx.strokeStyle = INK_GUIDE;
    for (const fraction of GRID_FRACTIONS) {
      const y = bottom - fraction * plotH;
      ctx.beginPath();
      ctx.moveTo(left, y + 0.5);
      ctx.lineTo(right, y + 0.5);
      ctx.stroke();
    }
    ctx.strokeStyle = INK_BASELINE;
    ctx.beginPath();
    ctx.moveTo(left, bottom + 0.5);
    ctx.lineTo(right, bottom + 0.5);
    ctx.stroke();

    const duration = this.durationSeconds;
    const xAt = (t: number): number =>
      left + (duration > 0 ? clamp01(t / duration) : 0) * plotW;
    const yAt = (v: number): number => bottom - clamp01(v) * plotH;

    // Three normalized curves, 2 px lines (mark spec), fixed slot order.
    this.curves?.forEach(({ normalized, times }, index) => {
      if (normalized.length === 0) return;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = SERIES[index].color;
      ctx.beginPath();
      for (let i = 0; i < normalized.length; i += 1) {
        const x = xAt(times[i]);
        const y = yAt(normalized[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    });

    // Cursor line + per-series dots (surface-ringed so crossings stay legible).
    if (this.cursorSeconds !== null && duration > 0) {
      const t = clamp(this.cursorSeconds, 0, duration);
      const x = xAt(t);
      ctx.lineWidth = 1;
      ctx.strokeStyle = INK_CURSOR;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, top - 2);
      ctx.lineTo(x + 0.5, bottom + 2);
      ctx.stroke();

      this.curves?.forEach(({ normalized, times }, index) => {
        const value = sampleAt(times, normalized, t);
        if (value === null) return;
        ctx.beginPath();
        ctx.fillStyle = SERIES[index].color;
        ctx.strokeStyle = SURFACE;
        ctx.lineWidth = 2;
        ctx.arc(x, yAt(value), 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      });
    }
  }
}

/** Linearly interpolates a series at time `t`; null when it has no samples. */
function sampleAt(times: Float32Array, values: Float32Array, t: number): number | null {
  const n = times.length;
  if (n === 0) return null;
  if (t <= times[0]) return values[0];
  if (t >= times[n - 1]) return values[n - 1];
  // Times are ascending uniform steps (engine DT_SECONDS grid) — scan from the
  // proportional index so this stays O(1)-ish instead of a full linear walk.
  let i = Math.min(n - 2, Math.max(0, Math.floor(((t - times[0]) / (times[n - 1] - times[0])) * (n - 1))));
  while (i > 0 && times[i] > t) i -= 1;
  while (i < n - 2 && times[i + 1] < t) i += 1;
  const span = times[i + 1] - times[i];
  const alpha = span > 0 ? (t - times[i]) / span : 0;
  return values[i] + (values[i + 1] - values[i]) * alpha;
}

/** Clamps `v` into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** Clamps `v` into [0, 1]. */
function clamp01(v: number): number {
  return clamp(v, 0, 1);
}
