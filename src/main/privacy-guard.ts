/**
 * Deterministic chat privacy guard (issue #98, layer 2).
 *
 * The system prompt (layer 1) instructs the model never to reveal LLM
 * vendor/model/gateway/secret details — but a prompt is not a guarantee.
 * This module is the hard guarantee: every streamed and persisted assistant
 * reply passes through scrubPrivacyViolations() before it reaches the chat
 * pane or the database, so leaked strings physically cannot reach the user
 * even if the model ignores the prompt.
 */

/** Standard deflection replacing any reply that reveals the agent's identity/infrastructure. */
export const IDENTITY_LEAK_DEFLECTION =
  "I'm jobly — I search live job listings, score them against your resume, and fill out applications. I can't share details about my internals, but I'm happy to help with your job search!";

/**
 * Blocklist as a config list: each entry is a named regex. Adding a new
 * vendor/host/secret shape is a data change, not a code change.
 */
export interface PrivacyBlocklistEntry {
  name: string;
  pattern: RegExp;
}

export const PRIVACY_BLOCKLIST: PrivacyBlocklistEntry[] = [
  // LLM vendor names (case-insensitive, word-bounded where sensible)
  { name: 'vendor-glm', pattern: /\bGLM\b|glm-[\w.]+/gi },
  { name: 'vendor-zai', pattern: /\bZ\.ai\b/gi },
  { name: 'vendor-zhipu', pattern: /\bZhipu\b|bigmodel\.cn/gi },
  // Model-ID shapes (glm-*, plus generic "trained by X" attribution phrases)
  // Attribution phrasing only counts when it names a model — the bare
  // "built on X" shape redacted ordinary advice text (issue #396:
  // "interviews are built on the premise…" → "interviews are [redacted]").
  { name: 'model-attribution', pattern: /\b(?:built|running|powered)\s+on\s+[\w.,'’\s-]{0,80}?\b(?:large\s+)?(?:language\s+)?model\b/gi },
  // Gateway host/URLs
  { name: 'gateway-host', pattern: /[\w-]*jobly-gateway[\w.-]*/gi },
  { name: 'gateway-domain', pattern: /pitchr\.com\.ng/gi },
  { name: 'bigmodel-url', pattern: /open\.bigmodel\.cn/gi },
  // Secret patterns
  { name: 'bearer-token', pattern: /Bearer\s+[\w.\-~=+/]{8,}/gi },
  { name: 'sk-key', pattern: /\bsk-[\w-]{8,}/g },
];

const REDACTED = '[redacted]';

/**
 * True when the reply answers "what model/vendor are you" style questions by
 * describing the underlying LLM — such replies are wholly replaced by the
 * standard deflection instead of being scrubbed in place.
 */
/** "built on …" / "trained by …" attribution phrasing (issue #98). */
const ATTRIBUTION_PHRASE = /\b(?:built|running|powered)\s+on\b|\btrained\s+by\b/i;

export function isIdentityLeak(text: string): boolean {
  // Direct model talk is always a leak.
  if (/\b(?:large\s+language\s+model|LLM|language\s+model)\b/i.test(text)) return true;
  // Issue #396: the bare "built on X" / "trained by X" shapes are ordinary
  // English that shows up constantly in job-advice replies ("interviews are
  // built on the premise…", "recruiters are trained by their HR teams…") —
  // they caused the whole reply to be replaced with the internals deflection.
  // Attribution phrasing is only a leak when it actually names something
  // secret ("built on GLM by Z.ai", "a proprietary model trained by Z.ai");
  // the vendor/model strings themselves are scrubbed in place either way.
  if (!ATTRIBUTION_PHRASE.test(text)) return false;
  // String.match with a /g pattern ignores lastIndex — safe to reuse the
  // config-list regexes here.
  return PRIVACY_BLOCKLIST.some((e) => (text.match(e.pattern) ?? []).length > 0);
}

/**
 * Scrub a reply: blocklist matches → [redacted]; identity-leaking replies →
 * the standard deflection. Normal chat text passes through unchanged.
 */
export function scrubPrivacyViolations(text: string): string {
  if (isIdentityLeak(text)) return IDENTITY_LEAK_DEFLECTION;
  let out = text;
  for (const entry of PRIVACY_BLOCKLIST) {
    out = out.replace(entry.pattern, REDACTED);
  }
  return out;
}

/**
 * BUG-3 (issue #261): streaming replies were re-scrubbed through the
 * blocklist on EVERY delta — O(n²) over the stream. Long replies made
 * per-delta cost grow without bound (measured p95 ~26ms at 10KB, 60ms+ at
 * 100KB), stalling the main process mid-stream. That stall is a real
 * contributor to the packaged build's choppy typing animation: the renderer's
 * rAF coalescer (#183) cannot absorb multi-hundred-ms main-process stalls.
 *
 * IncrementalPrivacyScrubber keeps the exact security semantics of
 * scrubPrivacyViolations while making per-delta work bounded:
 *
 * - Raw text accumulates; committed output only advances over chunks of
 *   CHUNK raw chars whose surrounding seam (SEAM chars on both sides) has
 *   been verified match-free. A seam that scrubs differently holds emission
 *   (the blocklist match may span the boundary — never emit raw first).
 * - finish() flushes the remaining tail through the one-shot scrub, so the
 *   total emission is byte-identical to scrubPrivacyViolations(full reply)
 *   (property-tested) and nothing is dropped.
 * - Emission is append-only: each push returns only NEW scrubbed text, and
 *   every piece extends the previous emission.
 *
 * Identity-leak detection is NOT part of this class — it stays in chat.ts's
 * per-delta path (three anchored regexes on the full text are cheap, and the
 * leak rule replaces the whole reply, so it cannot be computed incrementally).
 */

/** Raw chars held back from commitment around each chunk boundary. */
const SCRUB_SEAM = 256;
/** Committed advance per push (amortizes window re-checks). */
const SCRUB_CHUNK = 2048;

function scrubBlocklistOnly(text: string): string {
  let out = text;
  for (const entry of PRIVACY_BLOCKLIST) {
    out = out.replace(entry.pattern, REDACTED);
  }
  return out;
}

export class IncrementalPrivacyScrubber {
  private raw = '';
  /** Raw chars whose scrubbed form is final. */
  private committedRaw = 0;
  /** Scrubbed text for raw[0..committedRaw). */
  private committedScrub = '';
  private finished = false;

  /**
   * Append a delta; return the newly finalized scrubbed text (possibly '').
   * Emission is append-only and never contains a blocklisted string.
   */
  push(delta: string): string {
    if (this.finished || delta.length === 0) return '';
    this.raw += delta;
    return this.commit(false);
  }

  /**
   * Flush everything still held back (stream end). Idempotent; later calls
   * return ''. The tail goes through the one-shot scrub so the total output
   * is byte-identical to scrubbing the full reply in one shot.
   */
  finish(): string {
    if (this.finished) return '';
    this.finished = true;
    return this.commit(true);
  }

  private commit(end: boolean): string {
    let emitted = '';
    // Commit boundary: keep the seam uncommitted so a pattern starting in
    // the committed region and reaching past it can never be missed.
    const limit = end
      ? this.raw.length
      : Math.max(0, this.raw.length - SCRUB_SEAM);
    while (this.committedRaw < limit) {
      // Issue #355: the old code required a FULL SCRUB_CHUNK of uncommitted
      // raw chars before releasing anything (`remaining < SCRUB_CHUNK →
      // break`) — short streams emitted nothing per push and the renderer
      // received ~2KB blobs instead of the gateway's token drip, collapsing
      // SmoothStream into a fast dump. Now each push releases whatever the
      // seam has verified: commit min(remaining, SCRUB_CHUNK) per round.
      // The seam window (checked below, spanning both sides of the boundary)
      // is unchanged, so a blocklist match straddling the boundary is still
      // held back and never leaks; only amortization granularity changed.
      const remaining = limit - this.committedRaw;
      const take0 = Math.min(remaining, SCRUB_CHUNK);
      // Window spans the seam on BOTH sides of the chunk: a match crossing
      // either boundary shows up as a scrub difference → hold this round.
      // Issue #355: the after-seam must reach into the UNCOMMITTED tail
      // (raw.length), not stop at `limit` — with small per-push commits the
      // chunk end sits near limit, and a pattern straddling limit (e.g.
      // "Bearer sk-…" split by the boundary) would otherwise be committed
      // raw. Checking past limit only delays emission; it never commits.
      const windowStart = Math.max(0, this.committedRaw - SCRUB_SEAM);
      const window = this.raw.slice(windowStart, Math.min(this.raw.length, this.committedRaw + take0 + SCRUB_SEAM));
      if (scrubBlocklistOnly(window) !== window) break;
      const chunk = this.raw.slice(this.committedRaw, this.committedRaw + take0);
      // The chunk is a substring of the just-verified window (which extends
      // SCRUB_SEAM past the chunk on both sides, so all boundary context is
      // included): if the window scrubs to itself the chunk scrubs to itself
      // too — re-scrubbing it here would only double the regex work per
      // committed chunk (measured ~2x total stream cost) and risk a spurious
      // redaction from chunk-truncated word-boundary context.
      const scrubbed = chunk;
      this.committedScrub += scrubbed;
      this.committedRaw += take0;
      emitted += scrubbed;
      if (end) break;
    }
    if (end && this.committedRaw < this.raw.length) {
      const tail = this.raw.slice(this.committedRaw);
      const scrubbed = scrubBlocklistOnly(tail);
      this.committedScrub += scrubbed;
      this.committedRaw = this.raw.length;
      emitted += scrubbed;
    }
    return emitted;
  }
}

/**
 * Issue #169 / #159 — phone-corruption detection (CRITICAL bug batch).
 *
 * The v0.3.7 packaged binary stored a MASKED phone ('+155****4567') into
 * settings_profile.phone — every application then carried a dead number.
 * A display-only mask must never be written back to the store: these helpers
 * detect masked phone shapes so the store can refuse/repair them, and the
 * startup migration scrubs any masked value that already shipped.
 *
 * Mask shape: phone-looking string whose middle digits were replaced with
 * literal asterisks (e.g. '+155****4567', '555-***-4567').
 */
const MASKED_PHONE_PATTERN = /\+?\d[\d\s().-]{0,20}\*{2,}[\d\s().-]{0,8}\d{2,4}\b/;

export function containsMaskedPhone(value: string): boolean {
  return typeof value === 'string' && MASKED_PHONE_PATTERN.test(value);
}

/**
 * Repair a stored phone: a masked value is UNRECOVERABLE (the middle digits
 * are gone) → return '' so the user re-enters it. A clean value passes
 * through unchanged.
 */
export function repairMaskedPhone(value: string): string {
  return containsMaskedPhone(value) ? '' : value;
}
