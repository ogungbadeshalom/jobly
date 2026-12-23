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
//
// SmoothStream reveal (issue #261-adjacent): instead of dumping every
// accumulated character the moment its frame fires (the old char-by-char
// feel), each flush reveals up to a bounded number of whole WORDS per frame —
// the AI SDK smoothStream pattern. The last partial word is held back until
// it completes (or the stream ends), so text never appears mid-word. A
// backlog built while the window was hidden drains over several frames
// instead of dumping at once. Reduced motion bypasses the reveal entirely:
// every flush delivers everything immediately.

/** Words revealed per animation frame at steady pace (backlog ≤ threshold). */
export const WORDS_PER_FRAME = 1;

/**
 * Issue #355: burst catch-up threshold. A backlog above this many pending
 * whole words drains at WORDS_PER_FRAME × BURST_MULTIPLIER per frame instead,
 * so a long wait (hidden window, main-process stall) never accumulates
 * unboundedly — but a normal stream (a word or two in flight) reveals at the
 * steady 1-word/frame ≈ 60 wps pace, which is where the "typing" feel lives.
 */
export const BURST_BACKLOG_THRESHOLD = 60;
export const BURST_MULTIPLIER = 3;

export class CoalescedDeltaBuffer {
  private pending = '';
  private accumulated = '';
  // Delivered prefix under the word-boundary reveal — grows monotonically,
  // lags `accumulated` by the held-back partial word until the stream ends.
  private delivered = '';
  private frame: number | null = null;
  private readonly flush: (content: string) => void;
  private readonly raf: (cb: () => void) => number;
  private readonly cancel: (id: number) => void;
  private readonly reducedMotion: boolean | (() => boolean);
  private disposed = false;
  // Issue #363: stream ended — keep pacing the reveal until it drains, then
  // fire onComplete. Pushes during finishing are still revealed.
  private finishing = false;
  private onComplete: (() => void) | null = null;

  constructor(
    onFlush: (content: string) => void,
    rafImpl: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
    cancelImpl: (id: number) => void = (id) => cancelAnimationFrame(id),
    opts?: { reducedMotion?: boolean | (() => boolean) }
  ) {
    this.flush = onFlush;
    this.raf = rafImpl;
    this.cancel = cancelImpl;
    this.reducedMotion = opts?.reducedMotion ?? false;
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

  /**
   * Issue #363 — stream ended. Hand the remaining text to the SAME paced
   * reveal instead of dumping: flushes keep revealing whole words per frame
   * (burst cap still applies, partial word included at the tail), and only
   * when the reveal has drained does `onComplete` fire — the consumer then
   * swaps in the persisted final message. A push during finishing is still
   * revealed (nothing eaten). Reduced motion delivers everything instantly.
   * dispose() (unmount) remains the instant dump — pacing is pointless when
   * the component is going away.
   */
  finish(onComplete?: () => void): void {
    if (this.disposed) {
      onComplete?.();
      return;
    }
    this.finishing = true;
    this.onComplete = onComplete ?? null;
    const reduced =
      typeof this.reducedMotion === 'function' ? this.reducedMotion() : this.reducedMotion;
    if (reduced) {
      this.pending = '';
      this.delivered = this.accumulated;
      this.flush(this.accumulated);
      this.complete();
      return;
    }
    if (this.pending.length === 0) {
      // already drained (delivered lags accumulated only by what's pending)
      this.complete();
      return;
    }
    if (this.frame === null) {
      this.frame = this.raf(() => {
        this.frame = null;
        this.flushPending();
      });
    }
  }

  private complete(): void {
    this.finishing = false;
    const cb = this.onComplete;
    this.onComplete = null;
    cb?.();
  }

  /** Flush now and stop. Safe to call twice; later pushes are ignored. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame !== null) {
      this.cancel(this.frame);
      this.frame = null;
    }
    this.flushPending(true);
    // an in-flight finishing onComplete must still fire (nothing lost)
    if (this.finishing) this.complete();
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
    // Issue #363: if a finishing reveal hasn't drained and the next turn
    // starts, fire the pending onComplete first so the previous turn's
    // finalization (persisted message + plan card) is never lost.
    if (this.finishing) this.complete();
    this.pending = '';
    this.accumulated = '';
    this.delivered = '';
    if (this.frame !== null) {
      this.cancel(this.frame);
      this.frame = null;
    }
  }

  private flushPending(final = false): void {
    if (this.pending.length === 0) return;
    const reduced =
      typeof this.reducedMotion === 'function' ? this.reducedMotion() : this.reducedMotion;
    if (reduced || final) {
      // Reduced motion: no streaming reveal — everything appears at once.
      // Stream end: the tail (including a partial word) is delivered whole.
      this.pending = '';
      this.delivered = this.accumulated;
      this.flush(this.accumulated);
      return;
    }
    // SmoothStream word-boundary reveal: reveal at most `budget` whole words
    // of the pending tail; a trailing partial word stays pending until
    // it completes (dispose flushes it whole — stream end never eats text).
    // Issue #355 rate budget: the budget is 1 word/frame while the backlog is
    // small (steady reading pace), scaling up ×BURST_MULTIPLIER only once the
    // backlog exceeds BURST_BACKLOG_THRESHOLD so long waits catch up fast.
    // Issue #365: split at the LAST whitespace character (any kind — the old
    // /^(.*?)(\S*)$/ regex failed to match strings containing '\n' because
    // '.' excludes line terminators and '$' is end-of-input only, so exec()
    // returned null and `m[1]` threw per frame once a newline entered the
    // pending tail). complete = everything up to the last whitespace, incl.
    // it; partial = trailing partial word (held back while streaming).
    let lastWs = -1;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (/\s/.test(this.pending[i])) {
        lastWs = i;
        break;
      }
    }
    const complete = lastWs === -1 ? '' : this.pending.slice(0, lastWs + 1);
    const partial = lastWs === -1 ? this.pending : this.pending.slice(lastWs + 1);
    // Issue #363: once the stream has ended (finishing), the partial word can
    // no longer grow — fold it into the paced word list so the tail reveals
    // at the same budget instead of being dumped by the final flush.
    const words = (this.finishing ? complete + partial : complete).match(/\S+\s*/g) ?? [];
    const budget =
      words.length > BURST_BACKLOG_THRESHOLD
        ? WORDS_PER_FRAME * BURST_MULTIPLIER
        : WORDS_PER_FRAME;
    let revealed: string;
    if (this.finishing) {
      if (words.length > budget) {
        revealed = words.slice(0, budget).join('');
        this.pending = (complete + partial).slice(revealed.length);
      } else {
        revealed = complete + partial;
        this.pending = '';
      }
    } else if (words.length > budget) {
      revealed = words.slice(0, budget).join('');
      this.pending = complete.slice(revealed.length) + partial;
    } else {
      // fewer than the per-frame budget of COMPLETE words: reveal them, keep
      // the partial word pending (it may still grow)
      revealed = complete;
      this.pending = partial;
    }
    if (revealed.length === 0) {
      if (this.finishing) {
        // finishing with no complete words left: pending is whitespace-only —
        // deliver it whole rather than rescheduling forever
        this.delivered += this.pending;
        this.pending = '';
        this.flush(this.delivered);
        this.complete();
        return;
      }
      // nothing complete to show yet — keep waiting for the next frame
      if (this.frame === null && (!this.disposed || this.finishing)) {
        this.frame = this.raf(() => {
          this.frame = null;
          this.flushPending();
        });
      }
      return;
    }
    // The consumer replaces the row's content wholesale, so track the
    // delivered prefix separately and grow IT monotonically.
    this.delivered += revealed;
    this.flush(this.delivered);
    if (this.finishing && this.pending.length === 0) {
      this.complete();
      return;
    }
    if (this.pending.length > 0 && this.frame === null && (!this.disposed || this.finishing)) {
      this.frame = this.raf(() => {
        this.frame = null;
        this.flushPending();
      });
    }
  }
}
