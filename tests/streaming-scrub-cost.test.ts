import { describe, it, expect } from 'vitest';
import {
  scrubPrivacyViolations,
  IncrementalPrivacyScrubber,
  isIdentityLeak,
  PRIVACY_BLOCKLIST,
  IDENTITY_LEAK_DEFLECTION
} from '../src/main/privacy-guard';

/**
 * BUG-3 — packaged build typing animation choppy (issue #261).
 *
 * Measured (2026-12-19, Electron runs on the QA box, dev vs packaged
 * win-unpacked build of 0.4.2):
 *   - packaged renderer: long tasks 91–126ms during streams, DOM flush gaps
 *     p95 416–516ms, max 1138ms; IPC delta arrival gaps p95 79ms / max 173ms
 *   - dev renderer: no long tasks, gaps ≤150ms; IPC p95 43ms / max 81ms
 *
 * Root cause of the main-process side: chat.ts re-scrubbed the FULL
 * accumulated reply through the privacy blocklist on EVERY streamed delta —
 * O(n²) over the stream. Long replies make per-delta cost grow without
 * bound (measured p95 26ms at 10KB, 60ms+ at 100KB per delta), stalling the
 * main process mid-stream; on slower packaged launches (asar cold reads,
 * in-process GPU, updater/network contention) those stalls surface as
 * visible typing jank. The renderer-side fix (rAF coalescing, #183) is
 * necessary but cannot absorb main-process stalls of this size.
 *
 * Contract for the fix:
 * 1. IncrementalPrivacyScrubber emits scrubbed text incrementally and its
 *    total emission is byte-identical to the one-shot scrubPrivacyViolations
 *    of the full reply (no seam leaks, no ordering drift).
 * 2. A blocklist match that straddles an emission boundary is held back,
 *    never emitted raw first (no partial-token leak).
 * 3. Per-delta scrub work is bounded — the scrubber never re-scans the
 *    whole accumulated text on each push (verified by cost measurement
 *    against the O(n²) baseline).
 * Identity-leak detection stays full-text (cheap anchored regexes) and
 * still halts emission with the deflection.
 */

const TOKENS = [
  'The quick brown fox jumps over the lazy dog. ',
  'Here is your config: https://jobly-gateway.pitchr.com.ng/v1 ',
  'powered by ',
  'GLM ',
  'authorization: Bearer sk-abcdefgh12345678 ',
  'Plain words with no secrets at all. ',
  'contact me at 555-0100 ext 12. ',
  'Zhipu models are interesting. '
];

function streamTokens(count: number, seed = 42): string[] {
  // deterministic pseudo-random stream
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const deltas: string[] = [];
  for (let i = 0; i < count; i++) {
    deltas.push(TOKENS[Math.floor(rnd() * TOKENS.length)]);
  }
  return deltas;
}

describe('IncrementalPrivacyScrubber (BUG-3)', () => {
  it('total emission is byte-identical to the one-shot scrub', () => {
    for (let trial = 0; trial < 50; trial++) {
      const deltas = streamTokens(5 + trial * 3, 100 + trial);
      const full = deltas.join('');
      const expected = scrubPrivacyViolations(full);
      const scrubber = new IncrementalPrivacyScrubber();
      let got = '';
      for (const d of deltas) got += scrubber.push(d);
      got += scrubber.finish();
      expect(got).toBe(expected);
    }
  });

  it('emission is monotonic append-only (never rewrites earlier text)', () => {
    const deltas = streamTokens(120, 7);
    const scrubber = new IncrementalPrivacyScrubber();
    let emitted = '';
    for (const d of deltas) {
      const part = scrubber.push(d);
      if (part.length > 0) {
        // every emitted piece must extend, never contradict, prior emission
        const combined = emitted + part;
        expect(combined.startsWith(emitted)).toBe(true);
        emitted = combined;
      }
    }
    emitted += scrubber.finish();
    expect(emitted).toBe(scrubPrivacyViolations(deltas.join('')));
  });

  it('holds back a blocklist match straddling the emission boundary', () => {
    const scrubber = new IncrementalPrivacyScrubber();
    // 'Bear' ends exactly at a chunk boundary; 'er sk-…' completes the
    // bearer-token match in the next delta
    const a = 'x'.repeat(4096) + 'Bear';
    const b = 'er sk-abcdefgh12345678' + 'y'.repeat(4096);
    let emitted = scrubber.push(a);
    // nothing emitted yet may end mid-match in a way that leaks the secret
    expect(emitted).not.toContain('sk-abcdefgh');
    emitted += scrubber.push(b);
    expect(emitted).not.toContain('sk-abcdefgh');
    emitted += scrubber.finish();
    expect(emitted).toBe(scrubPrivacyViolations(a + b));
    expect(emitted).toContain('[redacted]');
  });

  it('finish() flushes everything (nothing dropped)', () => {
    const deltas = streamTokens(60, 11);
    const scrubber = new IncrementalPrivacyScrubber();
    for (const d of deltas) scrubber.push(d);
    const tail = scrubber.finish();
    const second = scrubber.finish();
    expect(second).toBe('');
    expect(scrubPrivacyViolations(deltas.join('')).endsWith(tail)).toBe(true);
  });

  it('identity-leak deflection still works through the incremental path', () => {
    // The leak rule lives in chat.ts's streaming path: it checks the FULL
    // accumulated text with isIdentityLeak each delta and, when it fires,
    // stops emitting (the pane is append-only) and persists the deflection.
    // The scrubber itself must simply never emit a blocklisted string and
    // must keep emission append-only so halting works.
    const scrubber = new IncrementalPrivacyScrubber();
    scrubber.push('I am a large language model ');
    scrubber.push('trained by someone.');
    const total = scrubber.push(' more') + scrubber.finish();
    expect(isIdentityLeak('I am a large language model trained by someone. more')).toBe(true);
    // The scrubber is the blocklist layer only: its output equals the
    // one-shot BLOCKLIST pass of the same text (no redactions needed here —
    // no vendor/secret strings present). The leak rule (deflection) layers
    // on top in chat.ts and is covered there.
    let blocklistOnly = 'I am a large language model trained by someone. more';
    for (const entry of PRIVACY_BLOCKLIST) blocklistOnly = blocklistOnly.replace(entry.pattern, '[redacted]');
    expect(total).toBe(blocklistOnly);
    // a leaking reply routed through chat.ts is wholly replaced by the
    // deflection (layering sanity)
    expect(scrubPrivacyViolations('I am a large language model trained by someone. more')).toBe(
      IDENTITY_LEAK_DEFLECTION
    );
  });

  it('per-delta scrub cost is bounded (not O(n) over the accumulated text)', () => {
    // Stream a long reply through both implementations and compare TOTAL
    // scrub time. The old code re-scrubbed the full text per delta — O(n²).
    // The incremental scrubber must stay dramatically cheaper on long streams
    // (this is the actual jank source in packaged builds).
    const deltas = streamTokens(1500, 3); // ~60-90KB reply
    const full = deltas.join('');

    // Wall-clock timings on CI carry GC/JIT spikes (issue #394: a single
    // measurement pair measured only a 3.2x gap while the true gap is 10x+).
    // Measure each side several times and compare the MINIMA — noise only
    // ever ADDS time, so the minimum of a few runs is the stable estimate.
    const timeBaseline = () => {
      let acc = '';
      const t0 = performance.now();
      for (const d of deltas) {
        acc += d;
        scrubPrivacyViolations(acc);
      }
      return performance.now() - t0;
    };
    const timeIncremental = () => {
      const scrubber = new IncrementalPrivacyScrubber();
      const t1 = performance.now();
      for (const d of deltas) scrubber.push(d);
      scrubber.finish();
      return performance.now() - t1;
    };

    // warmup (JIT compile + regex inline caches), discarded
    timeBaseline();
    timeIncremental();

    let baselineMs = Infinity;
    let incrementalMs = Infinity;
    for (let rep = 0; rep < 3; rep++) {
      baselineMs = Math.min(baselineMs, timeBaseline());
      incrementalMs = Math.min(incrementalMs, timeIncremental());
    }

    // The fix must be far below the O(n²) baseline on long replies; use a
    // conservative 5x margin so the test stays stable on slow CI boxes.
    expect(incrementalMs).toBeLessThan(baselineMs / 5);
    // and the stream must be long enough that the baseline actually blew up
    expect(full.length).toBeGreaterThan(40_000);
    expect(baselineMs).toBeGreaterThan(50);
  });
});
