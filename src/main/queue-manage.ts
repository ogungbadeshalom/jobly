/**
 * Issue #265: queue-management pipeline — the handler behind the new
 * queue-management intents ("wipe the queues", "stop the run", "remove the
 * failed jobs", "re-include the excluded ones").
 *
 * Contract (UX-brief §1.3 `queue-manage` + the act-or-ask rule):
 * - Acts on the EXISTING queue actions (the same ones the panel buttons call)
 *   — never fetches jobs, never starts a run.
 * - Destructive intents (wipe/clear) are TWO-STEP (issue #189's arm-confirm
 *   pattern): the first ask arms the action and asks; a follow-up that
 *   matches the confirmation phrases executes. Nothing destructive ever runs
 *   on a single ambiguous message.
 * - Every reply reports what actually happened (act-or-ask).
 */

export interface QueueRowLike {
  job_id: string;
  title: string;
  company: string;
  state: string;
  excluded: number | boolean;
}

export interface QueueManageResult {
  ok: boolean;
  /** Narration for the chat turn (act-or-ask compliant). */
  message: string;
  /**
   * 'armed' = a destructive action waits for explicit confirmation; the
   * renderer stores nothing — the main process owns the armed state.
   */
  armed?: boolean;
}

export interface QueueManagerDeps {
  rows: () => QueueRowLike[];
  /**
   * Global stop (apply:cancel-all mechanics): cancel live rows, skip queued.
   * Issue #283 D5: the two actions are reported separately — the merged
   * `cancelled` count read as "36 rows cancelled or skipped" when 1 row was
   * cancelled and 35 were merely skipped (still queued, just excluded).
   */
  stopAll: () => { ok: boolean; cancelled?: number; skipped?: number; error?: string };
  /** Remove one terminal row (apply:remove-row mechanics, issue #188). */
  removeRow: (jobId: string) => { ok: boolean; error?: string };
  /** Set the exclusion flag (apply:toggle-excluded mechanics). */
  setExcluded: (jobId: string, excluded: boolean) => { ok: boolean; error?: string };
}

const TERMINAL_REMOVABLE = new Set(['failed', 'cancelled']);

/**
 * Destructive wipe: excludes every queued row (the agent skips them and they
 * leave the run view) and removes failed/cancelled rows. History is never
 * fabricated — submitted/interview rows stay, matching the state machine.
 * Called ONLY after explicit confirmation.
 */
export function wipeQueue(deps: QueueManagerDeps): { skipped: number; removed: number } {
  let skipped = 0;
  let removed = 0;
  for (const row of deps.rows()) {
    if (row.state === 'queued') {
      if (!row.excluded) {
        deps.setExcluded(row.job_id, true);
        skipped++;
      }
    } else if (TERMINAL_REMOVABLE.has(row.state)) {
      deps.removeRow(row.job_id);
      removed++;
    }
  }
  return { skipped, removed };
}

export class QueueManager {
  private armed = false;

  constructor(private deps: QueueManagerDeps) {}

  /** A destructive ask is pending — the next confirm phrase executes it. */
  isArmed(): boolean {
    return this.armed;
  }

  disarm(): void {
    this.armed = false;
  }

  /** "stop the run" — global stop via the panel's own stop mechanics. */
  stop(): QueueManageResult {
    this.armed = false;
    const r = this.deps.stopAll();
    if (!r.ok) {
      return { ok: false, message: `I couldn't stop the run: ${r.error ?? 'unknown error'}. Try the Stop button in the run progress modal.` };
    }
    // Issue #283 D5: report what ACTUALLY happened — cancelled rows were live
    // (filling/awaiting-review); skipped rows were queued and are now excluded.
    const cancelled = r.cancelled ?? 0;
    const skipped = r.skipped ?? 0;
    if (cancelled === 0 && skipped === 0) {
      return {
        ok: true,
        message: 'Nothing was running — the queue is already idle.'
      };
    }
    const parts: string[] = [];
    if (cancelled > 0) parts.push(`${cancelled} cancelled`);
    if (skipped > 0) parts.push(`${skipped} skipped`);
    return {
      ok: true,
      message: `Stopped. ${parts.join(', ')}; the run progress shows the end state.`
    };
  }

  /** First step of the destructive two-step: arm + ask. Never wipes. */
  armWipe(): QueueManageResult {
    const rows = this.deps.rows();
    const queued = rows.filter((r) => r.state === 'queued' && !r.excluded).length;
    const removable = rows.filter((r) => TERMINAL_REMOVABLE.has(r.state)).length;
    if (queued === 0 && removable === 0) {
      this.armed = false;
      return {
        ok: true,
        message:
          'The queues are already empty — nothing queued and no failed or cancelled rows to clear.'
      };
    }
    this.armed = true;
    const parts: string[] = [];
    if (queued > 0) parts.push(`${queued} queued job${queued === 1 ? '' : 's'} will be excluded`);
    if (removable > 0) parts.push(`${removable} failed/cancelled row${removable === 1 ? '' : 's'} will be removed`);
    return {
      ok: true,
      armed: true,
      message: `That clears the apply queue — ${parts.join(' and ')} (submitted applications stay as history). Reply "confirm" to go ahead, or tell me to leave things as they are.`
    };
  }

  /** Second step: execute the armed wipe. */
  confirmWipe(): QueueManageResult {
    if (!this.armed) {
      return {
        ok: true,
        message: 'Nothing is waiting to be cleared. Say "wipe the queue" first and I\'ll ask before touching anything.'
      };
    }
    this.armed = false;
    const { skipped, removed } = wipeQueue(this.deps);
    const parts: string[] = [];
    if (skipped > 0) parts.push(`${skipped} queued job${skipped === 1 ? '' : 's'} excluded`);
    if (removed > 0) parts.push(`${removed} failed/cancelled row${removed === 1 ? '' : 's'} removed`);
    return {
      ok: true,
      message:
        parts.length === 0
          ? 'Done — nothing was left to clear; the queues were already empty.'
          : `Done — the queue is cleared: ${parts.join(', ')}. Submitted applications stay as history.`
    };
  }

  /** "remove the failed jobs" — dead-row cleanup (issue #188 mechanics). */
  removeFailed(): QueueManageResult {
    this.armed = false;
    const rows = this.deps.rows().filter((r) => TERMINAL_REMOVABLE.has(r.state));
    let n = 0;
    for (const row of rows) {
      const r = this.deps.removeRow(row.job_id);
      if (r.ok) n++;
    }
    return {
      ok: true,
      message:
        n === 0
          ? 'There are no failed or cancelled rows to remove — the queue is clean.'
          : `Removed ${n} failed/cancelled row${n === 1 ? '' : 's'} from the queue.`
    };
  }

  /** "re-include the excluded jobs" — returns them to the working queue. */
  includeAll(): QueueManageResult {
    this.armed = false;
    const rows = this.deps.rows().filter((r) => !!r.excluded && r.state === 'queued');
    let n = 0;
    for (const row of rows) {
      const r = this.deps.setExcluded(row.job_id, false);
      if (r.ok) n++;
    }
    return {
      ok: true,
      message:
        n === 0
          ? 'No excluded jobs to re-include — everything in the queue is already active.'
          : `Re-included ${n} job${n === 1 ? '' : 's'} — they're back in the working queue (best-fit first).`
    };
  }
}
