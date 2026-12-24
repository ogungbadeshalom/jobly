/**
 * Grounded-state snapshot for LLM chat turns (Issue #406): the app's REAL
 * state (queue counts per status, last search result count, run status) so
 * the model's state claims are grounded in the ledger — it can say
 * "3 jobs are queued" when 3 are queued, and can never honestly claim
 * "0 queued / no search ran" against the ledger.
 *
 * Extracted verbatim from src/main/index.ts into a pure, unit-testable
 * function (Issues #427 tests live against this module).
 */

export interface AppStateRow {
  state?: string;
  excluded?: number | boolean;
}

export interface LastJobsSnapshot {
  jobs?: unknown[];
  error?: string;
}

export interface AppStateSnapshot {
  queueCounts: Record<string, number>;
  excludedCount: number;
  lastSearch: { error: string } | { resultCount: number | undefined } | null;
  runActive: boolean;
}

/**
 * Summarize the apply-ledger rows + last search snapshot into the APP STATE
 * block the chat LLM receives every turn.
 */
export function summarizeAppState(
  rows: AppStateRow[],
  lastJobs: LastJobsSnapshot | null
): AppStateSnapshot {
  const queueCounts: Record<string, number> = {};
  for (const r of rows) {
    const s = r.state ?? 'unknown';
    // Issue #427: an excluded row is NOT queued work (Issue #313 rule,
    // mirrored from src/renderer/JobsModal.tsx:74-78). Excluded rows keep
    // state='queued' (see apply-queue.ts), so counting by state alone made
    // the chat claim "2 jobs are queued" while the panel said "0 queued".
    // The excludedCount field reports them instead.
    if (r.excluded && s === 'queued') continue;
    queueCounts[s] = (queueCounts[s] ?? 0) + 1;
  }
  const excludedCount = rows.filter((r) => r.excluded).length;
  const snap = lastJobs as LastJobsSnapshot | null;
  const lastSearch = snap
    ? snap.error
      ? { error: String(snap.error) }
      : { resultCount: Array.isArray(snap.jobs) ? snap.jobs.length : undefined }
    : null;
  const runActive = rows.some(
    (r) => r.state === 'filling' || r.state === 'awaiting-review'
  );
  return { queueCounts, excludedCount, lastSearch, runActive };
}
