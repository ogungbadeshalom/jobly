/**
 * JobPond base-URL resolution — the single source of truth for where job
 * search / pool-mark traffic goes.
 *
 * Precedence:
 *   1. JOBLY_JOBPOND_MOCK === '1'  → the local loopback mock server
 *   2. JOBLY_JOBPOND_URL set       → that URL (explicit override)
 *   3. neither                     → the production JobPond VPS default
 *
 * Pure + exported so it is unit-testable.
 */

export const JOBPOND_VPS_DEFAULT = 'http://167.233.41.251:3120';

export interface JobPondEnv {
  JOBLY_JOBPOND_MOCK?: string;
  JOBLY_JOBPOND_URL?: string;
}

export function resolveJobPondUrl(env: JobPondEnv): string {
  if (env.JOBLY_JOBPOND_MOCK === '1') return 'http://127.0.0.1:8787';
  if (env.JOBLY_JOBPOND_URL) return env.JOBLY_JOBPOND_URL;
  return JOBPOND_VPS_DEFAULT;
}
