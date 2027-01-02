/**
 * JobPond base-URL resolution — the single source of truth for where job
 * search / pool-mark traffic goes.
 *
 * Precedence:
 *   1. JOBLY_JOBPOND_MOCK === '1'
 *        → JOBLY_JOBPOND_URL when main has already started the mock (the
 *          actually-bound ephemeral port — issue #282 D1: the old hardcoded
 *          127.0.0.1:8787 is where nothing listens, so every mock search
 *          failed "Job service unreachable"),
 *        → else the legacy fixed loopback port (mock not up yet).
 *   2. JOBLY_JOBPOND_URL set       → that URL (explicit override)
 *   3. neither                     → the production JobPond VPS default
 *
 * Pure + exported so it is unit-testable.
 */

// Issue #309: HTTPS migration — Cloudflare tunnel, valid cert, HTTP→HTTPS 301.
// Issue #558 slice 1: the pond moved to the jobly-dedicated host. HTTPS only —
// the client never falls back to the old plaintext :3120 endpoint (no such
// fallback path exists; the old host references are gone from the client too).
export const JOBPOND_VPS_DEFAULT = 'https://jobpond-jobly.pitchr.com.ng';

/** Legacy fixed mock port — only used before startMockJobPond binds. */
export const JOBPOND_MOCK_FALLBACK = 'http://127.0.0.1:8787';

export interface JobPondEnv {
  JOBLY_JOBPOND_MOCK?: string;
  JOBLY_JOBPOND_URL?: string;
}

export function resolveJobPondUrl(env: JobPondEnv): string {
  if (env.JOBLY_JOBPOND_MOCK === '1') {
    return env.JOBLY_JOBPOND_URL ?? JOBPOND_MOCK_FALLBACK;
  }
  if (env.JOBLY_JOBPOND_URL) return env.JOBLY_JOBPOND_URL;
  return JOBPOND_VPS_DEFAULT;
}
