import { describe, it, expect } from 'vitest';
import { summarizeAppState } from '../src/main/app-state';

/**
 * Issue #427 (LOW): after a stop, the chat narration said "2 jobs are
 * queued, with 1 failed" while the Jobs panel said "0 queued" for the same
 * moment. Root cause: the LLM state grounder counted every ledger row by
 * state only, but EXCLUDED rows keep state='queued'
 * (src/main/apply-queue.ts — "A boolean flag, NOT a queue state — excluded
 * rows keep their state"), and the panel's Issue #313 rule says a
 * stopped/excluded row is NOT queued work
 * (src/renderer/JobsModal.tsx:74-78 — counts state==='queued' && !excluded).
 *
 * Fix: the grounder mirrors #313 — excluded rows never count toward
 * queueCounts.queued; they are reported by the existing excludedCount
 * instead. Every other status bucket (failed/submitted/…) is history and
 * keeps counting as before.
 */

describe('summarizeAppState — #427 excluded rows are not queued work', () => {
  it('stop mid-run repro: 2 excluded queued rows + 1 failed row → queued count is gone (was 2), failed=1, excludedCount reports the 3', () => {
    const rows = [
      { state: 'queued', excluded: 1 },
      { state: 'queued', excluded: 1 },
      { state: 'failed', excluded: 1 }
    ];
    const snap = summarizeAppState(rows, null);
    expect(snap.queueCounts['queued']).toBeUndefined();
    expect(snap.queueCounts['failed']).toBe(1);
    expect(snap.excludedCount).toBe(3);
  });

  it('fresh queue: 3 queued non-excluded rows → queued=3, excludedCount=0 (#406 grounding unchanged)', () => {
    const rows = [
      { state: 'queued', excluded: 0 },
      { state: 'queued', excluded: 0 },
      { state: 'queued', excluded: 0 }
    ];
    const snap = summarizeAppState(rows, null);
    expect(snap.queueCounts['queued']).toBe(3);
    expect(snap.excludedCount).toBe(0);
  });

  it('live run: 1 filling + 2 queued non-excluded → runActive stays true, queued=2', () => {
    const rows = [
      { state: 'filling', excluded: 0 },
      { state: 'queued', excluded: 0 },
      { state: 'queued', excluded: 0 }
    ];
    const snap = summarizeAppState(rows, null);
    expect(snap.runActive).toBe(true);
    expect(snap.queueCounts['queued']).toBe(2);
  });

  it('excluded SUBMITTED rows still count as history — only the queued bucket is filtered', () => {
    const rows = [
      { state: 'submitted', excluded: 1 },
      { state: 'queued', excluded: 1 }
    ];
    const snap = summarizeAppState(rows, null);
    expect(snap.queueCounts['submitted']).toBe(1);
    expect(snap.queueCounts['queued']).toBeUndefined();
    expect(snap.excludedCount).toBe(2);
  });

  it('last-search derivation (#406 contract) unchanged', () => {
    expect(summarizeAppState([], { jobs: [1, 2, 3] }).lastSearch).toEqual({ resultCount: 3 });
    expect(summarizeAppState([], { error: 'boom' }).lastSearch).toEqual({ error: 'boom' });
    expect(summarizeAppState([], null).lastSearch).toBeNull();
  });
});
