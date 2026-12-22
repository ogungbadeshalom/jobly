import { describe, it, expect, vi } from 'vitest';
import { CoalescedDeltaBuffer } from '../src/renderer/coalesced-delta-buffer';

/**
 * Issue #355 — the reveal budget.
 *
 * QA round 2: word-boundary reveal is correct, but MutationObserver sampling
 * during a real stream recorded essentially ONE big jump in text length. The
 * 3-words-per-frame cap drains ~900 words in ~5s — the "typing" feel is
 * unobservable. (And the main-process scrubber delivered ~2KB blobs; fixed
 * separately — with it fixed the renderer still needs a steady pace so a
 * near-stream-end backlog never dumps.)
 *
 * Contract:
 * - Steady pace: with a small backlog the reveal advances ~1 word per frame.
 * - Burst catch-up: only when the backlog exceeds BURST threshold words does
 *   the drain speed up, so long waits never accumulate.
 * - Word-boundary reveal, partial-word holdback, reduced-motion: untouched.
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

const words900 = Array.from({ length: 900 }, (_, i) => `w${i} `).join('');

describe('reveal-rate budget (issue #355)', () => {
  it('a single 900-word blob reveals over an observable window, not one frame', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    buf.push(words900);

    tick();
    // First frame: a bounded reveal — NOT hundreds of words.
    const firstWords = seen[0].trim().split(' ').length;
    expect(firstWords).toBeLessThanOrEqual(5);

    // Drain by ticking; count frames to finish. At ~1 word/frame steady
    // (burst 3/frame past 60 backlog) 900 words take hundreds of frames.
    let ticks = 1;
    while (seen[seen.length - 1] !== words900 && ticks < 5000) {
      tick();
      ticks++;
    }
    expect(seen[seen.length - 1]).toBe(words900);
    expect(ticks).toBeGreaterThan(100);

    // every flush strictly grows (monotonic, same guarantee as before)
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i].startsWith(seen[i - 1])).toBe(true);
    }
    vi.unstubAllGlobals();
  });

  it('a genuine token stream keeps pace: one word per frame is revealed', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; });
    // gateway reality (measured): ~1 token delta every ~40ms ≈ every other
    // frame. Each frame reveals what arrived — never falls behind.
    for (let i = 0; i < 100; i++) {
      buf.push(`tok${i} `);
      tick();
      const revealed = current.trim().split(' ').length;
      expect(revealed, `frame ${i}`).toBe(i + 1);
    }
    buf.dispose();
    expect(current).toBe(Array.from({ length: 100 }, (_, i) => `tok${i} `).join(''));
    vi.unstubAllGlobals();
  });

  it('burst catch-up only kicks in past the backlog threshold (long waits never accumulate)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    const seen: string[] = [];
    const buf = new CoalescedDeltaBuffer((content) => seen.push(content));
    // 30-word backlog (< 60): steady pace, 1 word on the first frame
    for (let i = 0; i < 30; i++) buf.push(`a${i} `);
    tick();
    expect(seen[0].trim().split(' ').length).toBe(1);

    // 200-word backlog (> 60): burst drain — more words per frame
    const buf2seen: string[] = [];
    const buf2 = new CoalescedDeltaBuffer((content) => buf2seen.push(content));
    for (let i = 0; i < 200; i++) buf2.push(`b${i} `);
    buf2seen.length = 0;
    tick();
    const burstWords = buf2seen.length ? buf2seen[0].trim().split(' ').length : 0;
    expect(burstWords).toBeGreaterThan(1);
    // and it finishes in well under the steady-pace frame count (200 words:
    // burst 3/frame to the 60-word threshold, then 1/frame → ≈107 ticks vs
    // 200 at steady pace)
    let ticks = 1;
    const full = Array.from({ length: 200 }, (_, i) => `b${i} `).join('');
    while (buf2seen[buf2seen.length - 1] !== full && ticks < 5000) {
      tick();
      ticks++;
    }
    expect(buf2seen[buf2seen.length - 1]).toBe(full);
    expect(ticks).toBeLessThanOrEqual(120);
    vi.unstubAllGlobals();
  });

  it('dispose still delivers the tail whole (stream-end guarantee kept)', () => {
    const { raf, tick } = makeRaf();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    let current = '';
    const buf = new CoalescedDeltaBuffer((content) => { current = content; });
    buf.push('partial wor');
    tick();
    expect(current).toBe('partial ');
    buf.dispose();
    expect(current).toBe('partial wor');
    vi.unstubAllGlobals();
  });
});
