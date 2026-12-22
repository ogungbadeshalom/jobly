import { describe, it, expect, vi } from 'vitest';
import { CoalescedDeltaBuffer } from '../src/renderer/coalesced-delta-buffer';

/**
 * Issue #363 — a reply that arrives as one large delta (or whose stream ends
 * before the reveal drains) used to DUMP: dispose()'s final flush delivered
 * this.accumulated whole, and App.tsx swapped the persisted final message
 * into the row the instant sendMessage resolved. QA measured 1 → 1070 words
 * in a single 250ms step.
 *
 * Contract:
 * - finish() (stream end) hands the remaining text to the SAME paced reveal —
 *   never a dump — and only calls onComplete once the reveal has drained.
 * - A blob pushed with no drain time still reveals over many frames.
 * - Reduced motion still delivers everything instantly.
 * - A late push during finishing is revealed too (nothing eaten).
 * - dispose() (unmount) stays an instant dump — pacing is pointless when the
 *   component is going away.
 */

function makeRaf(): { raf: (cb: () => void) => number; tick: () => void } {
  let cbs: Array<() => void> = [];
  const raf = (cb: () => void): number => {
    cbs.push(cb);
    return cbs.length;
  };
  const tick = () => {
    const run = cbs;
    cbs = [];
    for (const cb of run) cb();
  };
  return { raf, tick };
}

const words1000 = Array.from({ length: 1000 }, (_, i) => `w${i} `).join('');

describe('issue #363 — paced reveal at stream end', () => {
  it('one 1000-word blob delta reveals over many rAF ticks, not one', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    buf.push(words1000);

    tick();
    const firstWords = seen[0].trim().split(' ').length;
    expect(firstWords).toBeLessThanOrEqual(5);

    let ticks = 1;
    while (seen[seen.length - 1] !== words1000 && ticks < 5000) {
      tick();
      ticks++;
    }
    expect(seen[seen.length - 1]).toBe(words1000);
    expect(ticks).toBeGreaterThan(100);
    vi.unstubAllGlobals();
  });

  it('finish() right after a blob keeps the paced reveal — no dump, onComplete only when drained', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const seen: string[] = [];
    let completed = false;
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    buf.push(words1000);
    // stream ends before any frame drained the backlog
    buf.finish(() => {
      completed = true;
    });

    expect(completed).toBe(false);
    expect(seen.length).toBe(0); // nothing dumped by finish itself

    tick();
    const firstWords = (seen[0] ?? '').trim().split(' ').length;
    expect(firstWords).toBeLessThanOrEqual(5);
    expect(completed).toBe(false);

    let ticks = 1;
    while (!completed && ticks < 5000) {
      tick();
      ticks++;
    }
    expect(completed).toBe(true);
    expect(seen[seen.length - 1]).toBe(words1000);
    expect(ticks).toBeGreaterThan(100);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].startsWith(seen[i - 1])).toBe(true);
    }
    vi.unstubAllGlobals();
  });

  it('finish() reveals the held-back partial word at the paced tail, then completes', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let current = '';
    let completed = false;
    const buf = new CoalescedDeltaBuffer((content) => {
      current = content;
    });
    buf.push('partial wor');
    tick();
    expect(current).toBe('partial ');
    buf.finish(() => {
      completed = true;
    });
    expect(completed).toBe(false);
    expect(current).toBe('partial '); // not dumped by finish
    tick();
    expect(current).toBe('partial wor');
    expect(completed).toBe(true);
    vi.unstubAllGlobals();
  });

  it('a push during finishing is still revealed (nothing eaten)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let current = '';
    let completed = false;
    const buf = new CoalescedDeltaBuffer((content) => {
      current = content;
    });
    buf.push('hello ');
    tick();
    buf.finish(() => {
      completed = true;
    });
    buf.push('world '); // late delta after stream end
    tick();
    expect(current).toBe('hello world ');
    expect(completed).toBe(true);
    vi.unstubAllGlobals();
  });

  it('finish() with nothing pending completes immediately', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let completed = false;
    const buf = new CoalescedDeltaBuffer(() => {});
    buf.finish(() => {
      completed = true;
    });
    expect(completed).toBe(true);
    tick();
    vi.unstubAllGlobals();
  });

  it('reduced motion: finish() delivers everything instantly and completes', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    let completed = false;
    const buf = new CoalescedDeltaBuffer(
      (content) => {
        current = content;
      },
      undefined,
      undefined,
      { reducedMotion: true }
    );
    buf.push(words1000);
    buf.finish(() => {
      completed = true;
    });
    expect(current).toBe(words1000);
    expect(completed).toBe(true);
    vi.unstubAllGlobals();
  });

  it('dispose() (unmount) still dumps instantly — pacing is pointless on teardown', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => {
      current = content;
    });
    buf.push(words1000);
    buf.dispose();
    expect(current).toBe(words1000);
    tick();
    vi.unstubAllGlobals();
  });

  it('reset() during finishing fires the pending onComplete before clearing (plan card never lost)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let completed = false;
    const buf = new CoalescedDeltaBuffer(() => {});
    buf.push('some text ');
    tick();
    buf.finish(() => {
      completed = true;
    });
    buf.reset(); // next turn starts before the reveal drained
    expect(completed).toBe(true);
    vi.unstubAllGlobals();
  });
});
