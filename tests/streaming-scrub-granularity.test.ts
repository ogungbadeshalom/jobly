import { describe, it, expect } from 'vitest';
import { IncrementalPrivacyScrubber } from '../src/main/privacy-guard';

/**
 * Issue #355 — SmoothStream reveal is effectively a fast dump.
 *
 * Root cause (main-process side): IncrementalPrivacyScrubber.commit() only
 * released scrubbed text in SCRUB_CHUNK (2048 raw char) chunks — everything
 * short of ~2KB was held back per push, so the renderer received one big
 * blob (or a few) instead of the token drip the gateway actually sends
 * (verified: gateway emits ~1 delta / 40ms). The renderer's reveal budget
 * cannot manufacture typing feel out of a blob.
 *
 * Contract: on a plain (blocklist-free) token stream, each push must emit the
 * scrubbed text for the tokens received so far — emission granularity tracks
 * the stream, not the chunk size. Only the seam hold-back (pattern possibly
 * spanning the boundary) may retain a bounded suffix.
 */

describe('IncrementalPrivacyScrubber emission granularity (issue #355)', () => {
  it('emits each plain token as it arrives once past the seam holdback', () => {
    // The bounded SCRUB_SEAM (256 chars) tail is legitimately held back (a
    // blocklist match may span the boundary). The OLD SCRUB_CHUNK gate held
    // back 2048 chars on TOP of that. Past the seam, every push must emit
    // exactly its own token — no 2KB pileup.
    const scrubber = new IncrementalPrivacyScrubber();
    // 80 tokens × 6 chars = 480 raw chars > seam + a few tokens
    const tokens = Array.from({ length: 80 }, (_, i) => `t${i}ok `);
    const emittedPerToken: number[] = [];
    let total = '';
    for (const t of tokens) {
      const diff = scrubber.push(t);
      emittedPerToken.push(diff.length);
      total += diff;
    }
    total += scrubber.finish();
    // once raw length passes the seam AND the first catch-up push has
    // amortized, each push emits exactly its token
    const seamHoldTokens = Math.ceil(256 / 6) + 2;
    for (let i = seamHoldTokens; i < tokens.length; i++) {
      expect(
        emittedPerToken[i],
        `token ${i} ("${tokens[i]}") emitted ${emittedPerToken[i]} chars`
      ).toBe(tokens[i].length);
    }
    expect(total).toBe(tokens.join(''));
  });

  it('a 900-word plain reply streams out across many emissions, not one blob', () => {
    // Simulate the QA scenario: ~900 words arriving as small deltas. The
    // number of separate emissions must be proportional to the delta count
    // (well above 1), and no single mid-stream emission may exceed a small
    // multiple of the delta that triggered it.
    const words = Array.from({ length: 900 }, (_, i) => `word${i}`);
    const scrubber = new IncrementalPrivacyScrubber();
    let emissions = 0;
    let biggestEmission = 0;
    let total = '';
    // ~5 chars per token ("wordNNN "), 900 words → 1800 token deltas
    for (let i = 0; i < words.length; i++) {
      const delta = ` ${words[i]}`;
      const diff = scrubber.push(delta);
      if (diff.length > 0) {
        emissions++;
        biggestEmission = Math.max(biggestEmission, diff.length);
      }
      total += diff;
    }
    total += scrubber.finish();
    expect(total).not.toContain('[redacted]');
    // each delta was " wordNNN" — emission must be byte-identical to the input
    expect(total).toBe(words.map((w) => ` ${w}`).join(''));
    // OLD behavior: pushes emitted nothing until 2048 raw chars (~340 words)
    // accumulated → far fewer than 900 emissions, then a big jump.
    expect(emissions).toBeGreaterThan(600);
    // no single mid-stream emission dumps a giant blob (the final finish()
    // emission is bounded by the seam, ~SCRUB_SEAM chars, and is excluded
    // because biggestEmission only counts push() emissions)
    expect(biggestEmission).toBeLessThanOrEqual(64);
  });

  it('still holds back text when a blocklist match could span the boundary', () => {
    // security semantics unchanged: 'Bearer sk-…' split across pushes must
    // never leak the key — emission may lag the stream when the seam is dirty.
    const scrubber = new IncrementalPrivacyScrubber();
    let emitted = '';
    emitted += scrubber.push('authorization: Bear');
    emitted += scrubber.push('er sk-secretkey123456 ');
    emitted += scrubber.finish();
    expect(emitted).not.toContain('sk-secretkey123456');
    expect(emitted).toContain('[redacted]');
  });
});
