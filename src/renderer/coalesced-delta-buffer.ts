// Issue #183 — rAF-coalesced streaming delta buffer.
//
// Chat deltas used to trigger a synchronous setMessages per delta; fast
// streams fired many deltas per animation frame, re-rendering the whole
// message list (and re-running markdown parsing per row) far more often
// than the display could show — the visible jank.
//
// This buffer appends deltas into a pending string and flushes at most once
// per animation frame via requestAnimationFrame. dispose() guarantees a
// final flush when the stream ends (nothing is dropped). Content is strictly
// monotonic — it only ever grows.

export class CoalescedDeltaBuffer {
  private pending = '';
  private accumulated = '';
  private frame: number | null = null;
  private readonly flush: (content: string) => void;
  private readonly raf: (cb: () => void) => number;
  private readonly cancel: (id: number) => void;
  private disposed = false;

  constructor(
    onFlush: (content: string) => void,
    rafImpl: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
    cancelImpl: (id: number) => void = (id) => cancelAnimationFrame(id)
  ) {
    this.flush = onFlush;
    this.raf = rafImpl;
    this.cancel = cancelImpl;
  }

  /** Append a delta; schedules (or waits for) the next frame flush. */
  push(delta: string): void {
    if (this.disposed) return;
    this.pending += delta;
    this.accumulated += delta;
    if (this.frame === null) {
      this.frame = this.raf(() => {
        this.frame = null;
        this.flushPending();
      });
    }
  }

  /** Flush now and stop. Safe to call twice; later pushes are ignored. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame !== null) {
      this.cancel(this.frame);
      this.frame = null;
    }
    this.flushPending();
  }

  /**
   * Issue #283 D3: start a NEW turn's stream — clear the pending and
   * accumulated text so the next flush delivers only the new turn's deltas.
   * Without this, turn 2's flushes carry turn 1's accumulated text too, and
   * the live view merges consecutive replies into one bubble. Any rAF-scheduled
   * flush of the old turn is cancelled; flushed content is strictly monotonic
   * WITHIN a turn.
   */
  reset(): void {
    this.pending = '';
    this.accumulated = '';
    if (this.frame !== null) {
      this.cancel(this.frame);
      this.frame = null;
    }
  }

  private flushPending(): void {
    if (this.pending.length === 0) return;
    this.pending = '';
    // Deliver the FULL accumulated content — the consumer replaces the row's
    // content wholesale (never backwards, never missing a delta).
    this.flush(this.accumulated);
  }
}
