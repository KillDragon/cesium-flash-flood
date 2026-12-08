// src/ui/playback.ts — simulation playback clock (Task 14).
//
// Contract (plan Task 14 + binding global constraints):
//   - Playback is a pure clock with NO timers of its own: the app's rAF loop
//     calls tick(dtSeconds) once per frame, which keeps the class deterministic
//     and unit-testable by tick injection.
//   - tick(dt) while playing advances time by dt * speed and fires
//     onTime(newTime) per tick. Paused (or finished) ticks are no-ops.
//   - seek(t) clamps into [0, durationSeconds], fires onTime immediately and
//     leaves the playing state untouched.
//   - Arriving at the duration via ticks clamps time to the duration, fires
//     onTime(duration) then onEnd once, and clears playing. Ticks after the
//     end neither advance nor re-fire onEnd; a fresh seek(0) + play() replays
//     and fires onEnd again on the second completed run.
//   - play() at the end of the timeline is a no-op — replaying is an explicit
//     seek back (the app layer owns that UX, e.g. via the timeline slider).
//   - setSpeed(x) scales subsequent ticks only; 4 | 10 | 20 are the demo
//     speeds (owner ruling R16, 2026-12-08: retuned from 1 | 2 | 4 because the
//     66-102 min simulated duration read too slow for client demos; the pinned
//     engine parameters stay untouched).

/** Demo playback speeds exposed by the timeline (owner ruling R16, 2026-12-08). */
export type PlaybackSpeed = 4 | 10 | 20;

/** Options accepted by the Playback constructor. */
export interface PlaybackOptions {
  /** Total simulated duration in seconds; time is clamped to [0, this]. */
  durationSeconds: number;
  /** Fires with the new time on every advance and on every seek. */
  onTime: (t: number) => void;
  /** Fires once per completed run when playback reaches the duration. */
  onEnd?: () => void;
}

/** Deterministic playback clock driven by injected ticks (see header). */
export class Playback {
  private readonly durationSeconds: number;
  private readonly onTime: (t: number) => void;
  private readonly onEnd?: () => void;
  private speed: PlaybackSpeed = 4;
  private currentTime = 0;
  private isPlaying = false;

  constructor(opts: PlaybackOptions) {
    this.durationSeconds = opts.durationSeconds;
    this.onTime = opts.onTime;
    this.onEnd = opts.onEnd;
  }

  /** Starts advancing on tick; no-op when the clock already sits at the end. */
  play(): void {
    if (this.currentTime >= this.durationSeconds) return;
    this.isPlaying = true;
  }

  /** Stops advancing on tick; time stays where it is. */
  pause(): void {
    this.isPlaying = false;
  }

  /** Sets the multiplier applied to subsequent ticks. */
  setSpeed(x: PlaybackSpeed): void {
    this.speed = x;
  }

  /**
   * Jumps to `t` clamped into [0, duration], firing onTime immediately. Does
   * not change the playing state, so a mid-run seek keeps the clock running.
   */
  seek(t: number): void {
    this.currentTime = clamp(t, 0, this.durationSeconds);
    this.onTime(this.currentTime);
  }

  /**
   * Advances one frame by `dtSeconds * speed` while playing. A tick that
   * reaches the duration clamps there, fires onTime(duration) + onEnd once
   * and stops the clock; paused or finished ticks do nothing.
   */
  tick(dtSeconds: number): void {
    if (!this.isPlaying) return;
    const next = this.currentTime + dtSeconds * this.speed;
    if (next >= this.durationSeconds) {
      this.currentTime = this.durationSeconds;
      this.isPlaying = false;
      this.onTime(this.currentTime);
      this.onEnd?.();
      return;
    }
    this.currentTime = next;
    this.onTime(this.currentTime);
  }

  /** Current time in seconds, within [0, durationSeconds]. */
  get time(): number {
    return this.currentTime;
  }

  /** Whether tick() currently advances the clock. */
  get playing(): boolean {
    return this.isPlaying;
  }
}

/** Clamps `v` into [lo, hi]. */
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
