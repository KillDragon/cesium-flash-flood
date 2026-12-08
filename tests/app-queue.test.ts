// tests/app-queue.test.ts — analysis reply gating (final-review finding 1).
//
// Contract (src/app-queue.ts): worker replies carry no intrinsic identity, so
// each analyze() request carries a strictly increasing `gen` echoed on the
// response, and PendingAnalysisQueue decides — FIFO head match under a
// monotonic supersede rule — whether a reply may be applied. These tests pin
// the exact interleavings of the reviewed race (commit polygon, then click
// 示例多边形 within the analysis window); App/Cesium are never instantiated,
// settle spies stand in for the analyze() promise releases.
import { describe, expect, it, vi } from 'vitest';
import { PendingAnalysisQueue } from '../src/app-queue';

/** Push one entry onto `queue` and return its settle spy. */
function push(queue: PendingAnalysisQueue, gen: number) {
  const settle = vi.fn();
  queue.push({ gen, settle });
  return settle;
}

describe('PendingAnalysisQueue (in-order replies)', () => {
  it('(a) two pushes, replies in order: both accepted, each settled once', () => {
    const queue = new PendingAnalysisQueue();
    const settle1 = push(queue, 1);
    const settle2 = push(queue, 2);

    expect(queue.accept(1)).toBe(true);
    expect(settle1).toHaveBeenCalledTimes(1);
    expect(settle2).not.toHaveBeenCalled();

    expect(queue.accept(2)).toBe(true);
    expect(settle2).toHaveBeenCalledTimes(1);
    expect(queue.size).toBe(0);
  });

  it('rejects a reply against an empty queue', () => {
    const queue = new PendingAnalysisQueue();
    expect(queue.accept(1)).toBe(false);
  });

  it('rejects a duplicate delivery of an already-consumed generation', () => {
    const queue = new PendingAnalysisQueue();
    const settle = push(queue, 5);
    expect(queue.accept(5)).toBe(true);
    expect(queue.accept(5)).toBe(false);
    expect(settle).toHaveBeenCalledTimes(1);
  });
});

describe('PendingAnalysisQueue (superseded requests)', () => {
  it('reviewer race: newer reply first — stale head evicted, its late reply then rejected', () => {
    const queue = new PendingAnalysisQueue();
    const stale = push(queue, 1); // polygon A, superseded by B while in flight
    const fresh = push(queue, 2);

    expect(queue.accept(2)).toBe(true); // B's reply applies
    expect(stale).toHaveBeenCalledTimes(1); // A settled silently (superseded)
    expect(fresh).toHaveBeenCalledTimes(1);

    expect(queue.accept(1)).toBe(false); // A's late reply can NEVER be applied
    expect(queue.size).toBe(0);
  });

  it('evicts every superseded head below the replying generation', () => {
    const queue = new PendingAnalysisQueue();
    const settle1 = push(queue, 1);
    const settle2 = push(queue, 2);
    const settle3 = push(queue, 3);

    expect(queue.accept(3)).toBe(true);
    expect(settle1).toHaveBeenCalledTimes(1);
    expect(settle2).toHaveBeenCalledTimes(1);
    expect(settle3).toHaveBeenCalledTimes(1);
    expect(queue.size).toBe(0);
  });

  it('(c) stale reply against a fresh head: dropped, head preserved for its true reply', () => {
    const queue = new PendingAnalysisQueue();
    const settle = push(queue, 5); // the new request launched after teardown

    expect(queue.accept(3)).toBe(false); // straggler reply from before the teardown
    expect(settle).not.toHaveBeenCalled();
    expect(queue.size).toBe(1);

    expect(queue.accept(5)).toBe(true); // the true reply still applies
    expect(settle).toHaveBeenCalledTimes(1);
  });
});

describe('PendingAnalysisQueue (teardown purge)', () => {
  it('(b)/(d) purge settles everything and empties the queue; later replies rejected', () => {
    const queue = new PendingAnalysisQueue();
    const settle1 = push(queue, 1);
    const settle2 = push(queue, 2);

    queue.purge();
    expect(queue.size).toBe(0);
    expect(settle1).toHaveBeenCalledTimes(1);
    expect(settle2).toHaveBeenCalledTimes(1);

    expect(queue.accept(1)).toBe(false);
    expect(queue.accept(2)).toBe(false);
  });

  it('a request pushed after a purge is gated fresh', () => {
    const queue = new PendingAnalysisQueue();
    push(queue, 1);
    queue.purge();

    const settle = push(queue, 6);
    expect(queue.accept(1)).toBe(false); // pre-purge straggler
    expect(queue.accept(6)).toBe(true);
    expect(settle).toHaveBeenCalledTimes(1);
  });
});
