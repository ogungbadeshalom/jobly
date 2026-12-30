/**
 * Error-handling audit — sourcing status line (#528/quality program).
 *
 * The JobPond search failure path was SILENT for HTTP-status errors: a 502/503/429
 * produced "JobPond responded with HTTP 502", which matched neither the `/timed out/`
 * nor the `/unreachable/` branch, so the chat status line never fired and the user saw
 * no live status at all (the error only survived as a persisted modal snapshot).
 *
 * This policy maps a search-error string to a SPECIFIC, human-readable status line —
 * including the HTTP-status class — or null when it's a normal "no jobs" case (the
 * caller handles zero-results separately).
 */
import { describe, it, expect } from 'vitest';
import { sourcingStatusLine } from '../src/main/sourcing-status';

describe('sourcingStatusLine — every search failure gets a specific status line', () => {
  it('maps a timeout error to the retryable line', () => {
    const line = sourcingStatusLine('JobPond request timed out — the job service took too long to answer (retryable)');
    expect(line).toBe("Couldn't reach the job service (it took too long) — try again in a moment.");
  });

  it('maps an unreachable error to the connection line', () => {
    const line = sourcingStatusLine('JobPond request failed: fetch failed — could not connect');
    expect(line).toMatch(/Job feed unreachable/);
    expect(line).toMatch(/connection/i);
  });

  it('maps an HTTP 502 explicitly (was SILENT before this fix)', () => {
    expect(sourcingStatusLine('JobPond responded with HTTP 502')).toMatch(/502/);
    expect(sourcingStatusLine('JobPond responded with HTTP 502')).toMatch(/job service/i);
  });

  it('names HTTP 503 and 429 as down/rate-limited, not a vague retry', () => {
    expect(sourcingStatusLine('JobPond responded with HTTP 503')).toMatch(/503/);
    expect(sourcingStatusLine('JobPond responded with HTTP 429')).toMatch(/429|rate limit/i);
  });

  it('returns null for an empty error (zero-result is not a failure)', () => {
    expect(sourcingStatusLine('')).toBeNull();
  });

  it('covers any other HTTP status numerically rather than a blank line', () => {
    const line = sourcingStatusLine('JobPond responded with HTTP 418');
    expect(line).toMatch(/418/);
  });
});