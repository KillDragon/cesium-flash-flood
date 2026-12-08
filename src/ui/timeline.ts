// src/ui/timeline.ts — playback transport bar (Task 14).
//
// Contract (plan Task 14 + binding global constraints):
//   - Timeline(container, { onSeek, onPlayPause, onSpeed }) builds a horizontal
//     transport bar: play/pause button (播放 / 暂停), a seek slider (input
//     range 0..1000 mapped onto the duration), speed toggle buttons 4x / 10x /
//     20x with 4x active by default (owner ruling R16, 2026-12-08) and a time
//     readout of the form 「时长 mm:ss」.
//   - setTime(t, playing) is the app->widget update path: it re-positions the
//     slider and refreshes the readout and the play/pause label WITHOUT
//     triggering onSeek. Programmatic value writes never dispatch DOM events,
//     and an echo guard flag backs that up, so the callback loop stays clean.
//     The app should call setTime after handling onPlayPause too (pausing
//     produces no clock ticks); the button also flips its own label
//     optimistically so it stays correct either way.
//   - setDuration(d) re-bases the slider mapping; the slider position is kept
//     as a fraction, so the visual cursor survives duration changes.
//   - Speed buttons manage their own active state and fire onSpeed on click.
//   - All visuals live in src/ui/styles.css under `timeline*` class names.

import type { PlaybackSpeed } from './playback';

/** Slider resolution: the range input spans 0..1000 regardless of duration. */
const SLIDER_STEPS = 1000;

/** Options accepted by the Timeline constructor. */
export interface TimelineOptions {
  /** User dragged the slider (or keyboard-stepped it) to time `t` seconds. */
  onSeek: (t: number) => void;
  /** User clicked play/pause; the app toggles its Playback and calls setTime. */
  onPlayPause: () => void;
  /** User picked a playback speed. */
  onSpeed: (x: PlaybackSpeed) => void;
}

/** Speed toggle buttons in display order (owner ruling R16, 2026-12-08). */
const SPEEDS: readonly PlaybackSpeed[] = [4, 10, 20];

/** Formats seconds as zero-padded mm:ss. */
function formatTime(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const minutes = Math.floor(clamped / 60);
  const seconds = Math.floor(clamped % 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Playback transport bar: play/pause, seek slider, speed toggles, readout. */
export class Timeline {
  private readonly opts: TimelineOptions;
  private readonly playButton: HTMLButtonElement;
  private readonly slider: HTMLInputElement;
  private readonly speedButtons = new Map<PlaybackSpeed, HTMLButtonElement>();
  private readonly readout: HTMLSpanElement;
  /** Echo guard: true while setTime writes widget state (skips onSeek). */
  private updating = false;
  private durationSeconds = 0;

  constructor(container: HTMLElement, opts: TimelineOptions) {
    this.opts = opts;

    const root = document.createElement('div');
    root.className = 'timeline';

    this.playButton = document.createElement('button');
    this.playButton.type = 'button';
    this.playButton.className = 'timeline__play';
    this.playButton.textContent = '播放';
    this.playButton.title = '播放 / 暂停';
    this.playButton.addEventListener('click', () => {
      this.setPlayingVisual(!this.playButton.classList.contains('is-playing'));
      this.opts.onPlayPause();
    });
    root.appendChild(this.playButton);

    this.slider = document.createElement('input');
    this.slider.type = 'range';
    this.slider.className = 'timeline__slider';
    this.slider.min = '0';
    this.slider.max = String(SLIDER_STEPS);
    this.slider.step = '1';
    this.slider.value = '0';
    this.slider.setAttribute('aria-label', '时间轴');
    this.slider.addEventListener('input', () => {
      if (this.updating) return; // echo guard (see header)
      this.opts.onSeek(this.sliderToTime());
    });
    root.appendChild(this.slider);

    const speeds = document.createElement('div');
    speeds.className = 'timeline__speeds';
    for (const x of SPEEDS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'timeline__speed';
      btn.textContent = `${x}x`;
      btn.title = `${x} 倍速`;
      if (x === 4) btn.classList.add('is-active'); // 4x default (R16, 2026-12-08)
      btn.addEventListener('click', () => {
        for (const other of this.speedButtons.values()) other.classList.remove('is-active');
        btn.classList.add('is-active');
        this.opts.onSpeed(x);
      });
      this.speedButtons.set(x, btn);
      speeds.appendChild(btn);
    }
    root.appendChild(speeds);

    this.readout = document.createElement('span');
    this.readout.className = 'timeline__time';
    this.readout.textContent = '时长 00:00';
    root.appendChild(this.readout);

    container.appendChild(root);
  }

  /** App->widget state push; never triggers onSeek (echo-guarded). */
  setTime(t: number, playing: boolean): void {
    this.updating = true;
    try {
      const fraction =
        this.durationSeconds > 0 ? clamp01(t / this.durationSeconds) : 0;
      this.slider.value = String(Math.round(fraction * SLIDER_STEPS));
      this.readout.textContent = `时长 ${formatTime(t)}`;
    } finally {
      this.updating = false;
    }
    this.setPlayingVisual(playing);
  }

  /** Re-bases the slider mapping; keeps the slider's fractional position. */
  setDuration(d: number): void {
    const fraction =
      this.durationSeconds > 0 ? Number(this.slider.value) / SLIDER_STEPS : 0;
    this.durationSeconds = Math.max(0, d);
    this.setTime(fraction * this.durationSeconds, this.playButton.classList.contains('is-playing'));
  }

  /** Flips the play/pause button between 播放 and 暂停. */
  private setPlayingVisual(playing: boolean): void {
    this.playButton.classList.toggle('is-playing', playing);
    this.playButton.textContent = playing ? '暂停' : '播放';
  }

  /** Maps the raw slider value (0..1000) onto the current duration. */
  private sliderToTime(): number {
    if (this.durationSeconds <= 0) return 0;
    return (Number(this.slider.value) / SLIDER_STEPS) * this.durationSeconds;
  }
}

/** Clamps `v` into [0, 1]. */
function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
