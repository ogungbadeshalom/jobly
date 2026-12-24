import type { ApplicationRow } from './apply-queue';

/**
 * Issue #418: the Retry flow for ONE failed ledger row, extracted from the
 * shell's 'apply:retry' IPC handler so the scoping discipline is testable.
 *
 * The old handler set the row to queued and called agent.processJob(jobId)
 * with the run scope untouched (null = whole queue): the shell's chain advance
 * (onStateChange → processNextQueued) then freely picked every other queued
 * row once the retried job reached a stop state — a single-row Retry resumed
 * the ENTIRE queue ("16 of 20", all other rows queued-to-follow).
 *
 * Retry's intent is ONE job. This flow installs a SINGLE-JOB run scope
 * (Set([jobId])) BEFORE processing, so processNextQueued — chain advance,
 * deferred advances, scheduler re-polls — can only ever pick the retried row.
 * The scope is NOT restored afterwards: it drains through the normal
 * onScopeDrained path (→ empty set = nothing auto-starts until an explicit
 * new run re-opens it, issue #239 semantics). Restoring a prior queue-wide
 * scope would re-arm exactly the chain this fix removes.
 */

export interface RetryDeps {
  /** Lift the run-stop latch (an explicit user action, issue #260). */
  resumeRun: () => void;
  /** Re-arm the runtime gate (PR-A). */
  enableAutopilot: () => void;
  /** failed -> queued (the legal retry path). */
  queueRow: (jobId: string) => ApplicationRow;
  /** Process the retried job (agent.processJob). */
  processJob: (jobId: string) => Promise<void>;
  /** Current run scope (the shell's plannedJobIds). */
  getScope: () => Set<string> | null;
  /** Install a run scope (the shell's plannedJobIds setter). */
  setScope: (scope: Set<string> | null) => void;
  /** Annotate a row with a note. */
  setNote: (jobId: string, note: string) => void;
  /** Issue #295: busy-in-flight refusal detection. */
  isBusyInFlightError: (message: string) => boolean;
}

export type RetryResult =
  | { ok: true; row: ApplicationRow }
  | { ok: false; busy?: boolean; error: string };

export async function retryFailedJob(jobId: string, deps: RetryDeps): Promise<RetryResult> {
  let priorScope: Set<string> | null = null;
  try {
    deps.resumeRun();
    deps.enableAutopilot();
    // Issue #418: single-job run scope, installed BEFORE the row is queued so
    // no chain advance can ever see a whole-queue scope during the retry.
    priorScope = deps.getScope();
    deps.setScope(new Set([jobId]));
    const row = deps.queueRow(jobId);
    await deps.processJob(jobId);
    return { ok: true, row };
  } catch (err) {
    const message = String((err as Error).message ?? err);
    if (deps.isBusyInFlightError(message)) {
      // Surface the busy state on the row itself: the singleFlight guard
      // is held by the in-flight op — this retry did nothing yet. Restore the
      // prior scope: the in-flight op must keep whatever scope it ran with.
      deps.setScope(priorScope);
      try {
        deps.setNote(jobId, 'Another application is being processed — this one will follow.');
      } catch { /* row vanished — nothing to annotate */ }
      return { ok: false, busy: true, error: message };
    }
    return { ok: false, error: message };
  }
}
