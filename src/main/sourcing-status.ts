/**
 * Issue #528 — error-handling audit: the sourcing (JobPond search) status line.
 *
 * The old inline branch in index.ts surfaced ONLY "/timed out/" and "/unreachable/"
 * errors on the chat status line. Every other failure — most notably a real HTTP
 * status like a 502/429/503 ("JobPond responded with HTTP 502") — fell through to
 * NO status line at all: the user saw no live feedback (the error survived only as a
 * persisted modal snapshot). This policy turns a search-error string into a SPECIFIC
 * status line, including the HTTP-status class. Pure + unit-testable.
 */

/** Copy reused from the historical inline branch (kept verbatim). */
const TIMEOUT_LINE = "Couldn't reach the job service (it took too long) — try again in a moment.";
const UNREACHABLE_LINE = `Job feed unreachable — no jobs fetched. Fix your connection and try again.`;

/**
 * Map a search-error string to a specific user-facing status line, or null when
 * there is no failure to surface (empty input = normal zero-result path).
 */
export function sourcingStatusLine(searchErr: string): string | null {
  if (!searchErr) return null;
  const raw = String(searchErr);
  if (/timed out|took too long/i.test(raw)) return TIMEOUT_LINE;
  if (/unreachable|fetch failed|could not connect/i.test(raw)) return UNREACHABLE_LINE;

  // HTTP-status class: name WHAT failed and WHY, never a blank line.
  const status = /HTTP (\d{3})/i.exec(raw);
  if (status) {
    const code = status[1];
    if (code === '502' || code === '503') {
      return `JobPond returned HTTP ${code} — the job service is down or rate-limited. Try again shortly.`;
    }
    if (code === '429') {
      return `JobPond returned HTTP 429 — the job service is rate-limiting requests. Try again shortly.`;
    }
    return `JobPond returned HTTP ${code} — the job service errored. Check your connection and try again.`;
  }

  // Anything else: a specific, honest line rather than silence.
  return `Job search failed — ${raw}. Check your connection and try again.`;
}