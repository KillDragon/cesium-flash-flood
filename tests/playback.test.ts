// tests/playback.test.ts — playback clock (Task 14).
//
// Contract (plan Task 14 + binding global constraints):
//   - Playback is a pure clock driven by injected ticks (the app's rAF loop
//     calls tick(dt); no timers inside), so it is fully testable in node.
//   - tick(dt) advances time by dt * speed while playing; paused ticks are
//     no-ops (time frozen, onTime not called).
//   - seek(t) clamps into [0, duration] and fires onTime immediately, without
//     changing the playing state.
//   - Arriving at the duration (via ticks) fires onEnd once, sets
//     playing=false and freezes time at the duration; later ticks neither
//     advance nor re-fire onEnd. Each completed run fires onEnd again, so
//     seek(0) + play() replays from the start.
//   - setSpeed(x) applies to subsequent ticks only.
//   - play() at the end of the timeline does nothing — replay requires an
//     explicit seek back (the app layer owns that UX decision).
//
// Timeline / StatsPanel / createToolbar are DOM widgets judged in the Task 15
// smoke pass; no jsdom is configured in this repo, so they stay untested here.
import { describe, expect, it, vi } from 'vitest';
import { Playback } from '../src/ui/playback';

const DURATION = 300;

function makeClock(onTime = vi.fn(), onEnd?: () => void): Playback {
  return new Playback({ durationSeconds: DURATION, onTime, onEnd });
}

describe('Playback (tick injection)', () => {
  it('advances by dt * speed: play + tick(10) x6 at 10x reaches 600', () => {
    const onTime = vi.fn();
    const clock = new Playback({ durationSeconds: 1000, onTime });
    clock.play();
    clock.setSpeed(10);
    for (let i = 0; i < 6; i += 1) clock.tick(10);
    expect(clock.time).toBe(600);
    expect(clock.playing).toBe(true);
    expect(onTime.mock.calls.map(([t]) => t)).toEqual([100, 200, 300, 400, 500, 600]);
  });

  it('paused ticks do not advance time or fire onTime', () => {
    const onTime = vi.fn();
    const clock = makeClock(onTime);
    clock.play();
    clock.tick(10); // default speed 4 -> 40
    clock.pause();
    onTime.mockClear();
    clock.tick(10);
    clock.tick(50);
    expect(clock.time).toBe(40);
    expect(clock.playing).toBe(false);
    expect(onTime).not.toHaveBeenCalled();
  });

  it('does not fire onTime on construction', () => {
    const onTime = vi.fn();
    makeClock(onTime);
    expect(onTime).not.toHaveBeenCalled();
  });
});

describe('Playback.seek', () => {
  it('fires onTime(30) immediately and moves the clock', () => {
    const onTime = vi.fn();
    const clock = makeClock(onTime);
    clock.seek(30);
    expect(clock.time).toBe(30);
    expect(onTime).toHaveBeenCalledExactlyOnceWith(30);
  });

  it('clamps out-of-range seeks into [0, duration]', () => {
    const onTime = vi.fn();
    const clock = makeClock(onTime);
    clock.seek(-100);
    expect(clock.time).toBe(0);
    expect(onTime).toHaveBeenLastCalledWith(0);
    clock.seek(1e9);
    expect(clock.time).toBe(DURATION);
    expect(onTime).toHaveBeenLastCalledWith(DURATION);
  });

  it('keeps playing across a seek (ticks continue from the new time)', () => {
    const clock = makeClock();
    clock.play();
    clock.seek(30);
    expect(clock.playing).toBe(true);
    clock.tick(10); // default speed 4 -> 30 + 40
    expect(clock.time).toBe(70);
  });
});

describe('Playback (end of timeline)', () => {
  it('fires onEnd once on arrival, freezes time and stops playing', () => {
    const onTime = vi.fn();
    const onEnd = vi.fn();
    const clock = new Playback({ durationSeconds: 100, onTime, onEnd });
    clock.play();
    clock.tick(10); // default speed 4 -> 40
    expect(onEnd).not.toHaveBeenCalled();
    clock.tick(20); // 40 + 80 = 120 >= 100 -> clamped arrival
    expect(clock.time).toBe(100);
    expect(clock.playing).toBe(false);
    expect(onTime).toHaveBeenLastCalledWith(100);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('later ticks after the end neither advance nor re-fire onEnd', () => {
    const onEnd = vi.fn();
    const clock = new Playback({ durationSeconds: 100, onTime: vi.fn(), onEnd });
    clock.play();
    clock.tick(100);
    clock.tick(10);
    clock.tick(10);
    expect(clock.time).toBe(100);
    expect(clock.playing).toBe(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('replays after seek(0) + play(), firing onEnd again on the second run', () => {
    const onEnd = vi.fn();
    const clock = new Playback({ durationSeconds: 50, onTime: vi.fn(), onEnd });
    clock.play();
    clock.tick(50);
    expect(onEnd).toHaveBeenCalledTimes(1);
    clock.seek(0);
    expect(clock.time).toBe(0);
    clock.play();
    expect(clock.playing).toBe(true);
    clock.tick(5); // default speed 4 -> 20, mid-run
    expect(clock.time).toBe(20);
    clock.tick(10); // 20 + 40 = 60 >= 50 -> second arrival
    expect(onEnd).toHaveBeenCalledTimes(2);
  });

  it('play() at the end is a no-op until an explicit seek back', () => {
    const clock = new Playback({ durationSeconds: 40, onTime: vi.fn(), onEnd: vi.fn() });
    clock.play();
    clock.tick(40);
    clock.play();
    expect(clock.playing).toBe(false);
    clock.tick(10);
    expect(clock.time).toBe(40);
  });
});

describe('Playback.setSpeed', () => {
  it('applies to subsequent ticks only', () => {
    const clock = makeClock();
    clock.play();
    clock.tick(10); // default speed 4
    clock.setSpeed(10);
    clock.tick(10); // 40 + 100
    expect(clock.time).toBe(140);
  });

  it('accepts 4, 10 and 20 and scales ticks accordingly', () => {
    const clock = makeClock();
    clock.play();
    clock.setSpeed(4);
    clock.tick(5);
    expect(clock.time).toBe(20);
    clock.setSpeed(10);
    clock.tick(5);
    expect(clock.time).toBe(70);
    clock.setSpeed(20);
    clock.tick(5);
    expect(clock.time).toBe(170);
  });
});
