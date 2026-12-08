// src/app-queue.ts — FIFO bookkeeping for in-flight analysis requests.
//
// Contract (final-review finding 1, the response-mismatch race):
//   - The app posts analysis requests to ONE worker whose replies carry no
//     intrinsic identity, so every request carries a strictly increasing
//     generation number that the worker echoes back (AnalyzeRequest.gen in
//     src/engine/analysis-service.ts). This queue is the main thread's only
//     bookkeeping for those in-flight generations; it touches no Cesium/DOM
//     and is unit-tested in node (tests/app-queue.test.ts).
//   - push(): record a freshly posted request. `settle` releases that
//     request's analyze() promise; the queue calls it exactly once per entry,
//     on whichever path removes the entry (consumed, superseded, purged).
//   - accept(replyGen): a worker reply claiming generation `replyGen`.
//       * Heads with gen < replyGen are superseded garbage — a newer request
//         has already completed, which can only mean the head's request lost
//         the user-intent race (the worker may also deliver replies out of
//         order when analyses interleave inside it). They are evicted and
//         settled silently.
//       * A head with gen === replyGen is the request this reply answers:
//         consumed, settled, reply accepted (true).
//       * Anything else — an empty queue, or a head NEWER than the reply — is
//         a stale reply from a superseded or torn-down request: rejected
//         (false), queue untouched, so the fresh head stays in place for its
//         own true reply. The monotonicity guard is what makes this safe:
//         a stale reply can never evict a fresher head, while a fresh reply
//         cleans older heads in passing.
//   - purge(): teardown (clearSimulation / switchScene / worker error) drops
//     and settles everything; any late reply for a purged generation is
//     rejected on arrival.
//   - Together: a reply is applied only when it answers the queue's own head
//     request, so a superseded polygon's result can never render as a newer
//     request's — the reviewed race is structurally impossible.

/** One posted-but-unanswered analysis request. */
export interface PendingAnalysis {
  /** App-wide strictly increasing generation, assigned at post time. */
  readonly gen: number;
  /** Releases the analyze() promise of this request. */
  readonly settle: () => void;
}

export class PendingAnalysisQueue {
  private readonly entries: PendingAnalysis[] = [];

  /** Requests currently believed to be in flight. */
  get size(): number {
    return this.entries.length;
  }

  /** Record a posted request. Callers push with strictly increasing gens. */
  push(entry: PendingAnalysis): void {
    this.entries.push(entry);
  }

  /**
   * Gate one worker reply against the queue. True iff the reply answers the
   * head request (which is consumed and settled); superseded older heads are
   * evicted and settled along the way. A stale reply — empty queue, or only
   * newer heads in flight — is rejected and changes nothing.
   */
  accept(replyGen: number): boolean {
    while (this.entries.length > 0 && this.entries[0].gen < replyGen) {
      this.entries.shift()?.settle();
    }
    const head = this.entries[0];
    if (!head || head.gen !== replyGen) return false;
    this.entries.shift();
    head.settle();
    return true;
  }

  /** Drop and settle every in-flight request (teardown / worker death). */
  purge(): void {
    while (this.entries.length > 0) {
      this.entries.shift()?.settle();
    }
  }
}
