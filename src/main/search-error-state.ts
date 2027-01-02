import fs from 'node:fs';
import path from 'node:path';

/**
 * Issue #234: the failed-search snapshot served by 'jobs:latest'.
 *
 * On a JobPond failure the chat narration (chat.ts jobSearchNarration) tells
 * the user to use "Try again" in the Jobs panel and that their keywords were
 * kept. The renderer's reopen path (App.tsx openJobsPanel → getLatestJobs)
 * must be able to render that state: error message + kept keywords, so the
 * Jobs panel shows the error + a Try again button instead of "No jobs yet".
 *
 * Shape: { error, keywords, jobs: [] } — 'error' matches what 'jobs:results'
 * already carries on failure; 'jobs' stays an array so the renderer's
 * existing jobs handling is untouched.
 *
 * The snapshot also persists to `apply-state/search_error.json` in userData
 * (same tmp+rename pattern as the outstanding-blocker registry) so the
 * failed-search state survives an app restart — the issue reproduces the
 * dead end after a restart too. A successful search clears it.
 */

export interface FailedSearchSnapshot {
  error: string;
  keywords: string[];
  jobs: unknown[];
}

export function failedSearchSnapshot(error: string, keywords: string[]): FailedSearchSnapshot {
  return { error, keywords: keywords ?? [], jobs: [] };
}

/** A successful search replaces the snapshot — no stale error survives. */
export function clearSearchError(
  jobs: unknown[],
  /** Issue #558: the feed's stale snapshot flag + cache age ride the snapshot
   * so a panel REOPEN keeps badging stale results (never presented as live).
   * Issue #558 §2: so does `serverScored` — a feed that returned NO server
   * scores keeps its locally-ranked/unranked notice across reopen. */
  staleExtras?: { stale?: boolean; cachedAgeS?: number | null; serverScored?: boolean }
): { jobs: unknown[]; stale?: boolean; cachedAgeS?: number | null; serverScored?: boolean } {
  return {
    jobs,
    ...(staleExtras?.stale === true ? { stale: true } : {}),
    ...(typeof staleExtras?.cachedAgeS === 'number' ? { cachedAgeS: staleExtras.cachedAgeS } : {}),
    ...(typeof staleExtras?.serverScored === 'boolean' ? { serverScored: staleExtras.serverScored } : {})
  };
}

function searchErrorFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'apply-state', 'search_error.json');
}

/** Best-effort persist; a failed write never fails the search flow. */
export function persistSearchError(userDataDir: string, snapshot: FailedSearchSnapshot): void {
  try {
    const file = searchErrorFilePath(userDataDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // persistence is best-effort; the in-memory snapshot still works
  }
}

/** Best-effort clear; a missing/corrupt file is simply no error state. */
export function clearPersistedSearchError(userDataDir: string): void {
  try {
    fs.rmSync(searchErrorFilePath(userDataDir), { force: true });
  } catch {
    // nothing to clear
  }
}

/**
 * Startup recovery: load the persisted failed-search snapshot (or null).
 * Corrupt/missing file → null — a fresh error state overwrites it anyway.
 */
export function loadPersistedSearchError(userDataDir: string): FailedSearchSnapshot | null {
  try {
    const file = searchErrorFilePath(userDataDir);
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<FailedSearchSnapshot>;
    if (parsed && typeof parsed.error === 'string') {
      return failedSearchSnapshot(parsed.error, parsed.keywords ?? []);
    }
    return null;
  } catch {
    return null;
  }
}
