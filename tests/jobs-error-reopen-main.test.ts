import { describe, it, expect } from 'vitest';

/**
 * Issue #234 — main-process contract: the failed-search snapshot that
 * 'jobs:latest' serves must carry the error + the kept keywords, so the
 * renderer's reopen path (openJobsPanel) can render the error state with the
 * Try again button the chat copy promises. Today main nulls the whole
 * snapshot on failure, so a reopen shows "No jobs yet" instead.
 */
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  failedSearchSnapshot,
  clearSearchError,
  persistSearchError,
  clearPersistedSearchError,
  loadPersistedSearchError
} from '../src/main/search-error-state';

describe('issue #234: failed-search snapshot contract (jobs:latest)', () => {
  it('a failed search yields an error snapshot with the kept keywords and empty jobs', () => {
    const snapshot = failedSearchSnapshot('JobPond request timed out — retryable', [
      'data engineer',
      'california'
    ]);
    expect(snapshot).toEqual({
      error: 'JobPond request timed out — retryable',
      keywords: ['data engineer', 'california'],
      jobs: []
    });
  });

  it('success replaces the snapshot with a jobs-only payload (no stale error)', () => {
    const cleared = clearSearchError([{ id: 'j1' }, { id: 'j2' }]);
    expect(cleared).toEqual({ jobs: [{ id: 'j1' }, { id: 'j2' }] });
    expect((cleared as { error?: string }).error).toBeUndefined();
  });
});

describe('issue #234: failed-search snapshot survives an app restart', () => {
  let dir: string;
  try {
    dir = mkdtempSync(join(tmpdir(), 'jobly-234-'));
  } catch {
    dir = '';
  }

  it('persist → "restart" (fresh load over the same userData) → error + keywords recovered', () => {
    const snapshot = failedSearchSnapshot('JobPond request timed out — retryable', [
      'data engineer',
      'california'
    ]);
    persistSearchError(dir, snapshot);
    // "restart": a fresh load from the same userData dir
    const recovered = loadPersistedSearchError(dir);
    expect(recovered).toEqual(snapshot);
  });

  it('a successful search clears the persisted error (no stale state after restart)', () => {
    persistSearchError(dir, failedSearchSnapshot('boom', ['x']));
    clearPersistedSearchError(dir);
    expect(loadPersistedSearchError(dir)).toBeNull();
  });

  it('missing or corrupt file means no error state (never throws)', () => {
    expect(loadPersistedSearchError(join(dir, 'nonexistent-subdir'))).toBeNull();
  });
});
