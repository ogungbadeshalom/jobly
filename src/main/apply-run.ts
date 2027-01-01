/**
 * Issue #102: run-level progress view for the apply progress modal.
 * Pure derivation from an ApplicationRow[] snapshot — no Electron, no db,
 * fully unit-testable. The renderer calls this on every `apply:queue`
 * broadcast to decide whether the modal is open and what it shows.
 */
import type { ApplicationRow, QueueState } from './apply-queue';
import { formatUnansweredRequired } from './field-mapping';
import type { ApplyScheduler, ScheduledJob } from './apply-scheduler';

/** Delay cap: re-check at most hourly (window/cap waits re-poll). */
const MAX_WAIT_MS = 60 * 60_000;

/**
 * PR-J §Scheduling: the run loop's gate before starting the next job.
 * Consults the scheduler; on `ok` records the start and runs `start()`.
 * Otherwise re-polls after the required wait (gap) or, for window/cap holds,
 * after an hour — the row simply stays queued. Returns the decision so tests
 * (and the caller) can see why nothing fired.
 */
export function scheduleNextApply(
  next: (ApplicationRow & ScheduledJob) | undefined,
  deps: {
    scheduler: ApplyScheduler;
    start: () => void;
    setTimer: (fn: () => void, ms: number) => unknown;
  }
): { started: boolean; decision: ReturnType<ApplyScheduler['canStart']> } {
  if (!next) return { started: false, decision: { ok: true } };
  const decision = deps.scheduler.canStart(next);
  if (decision.ok) {
    deps.scheduler.recordStart(next, Date.now());
    deps.start();
    return { started: true, decision };
  }
  const waitMs = decision.waitMs > 0 ? Math.min(decision.waitMs, MAX_WAIT_MS) : MAX_WAIT_MS;
  deps.setTimer(() => deps.start(), waitMs);
  return { started: false, decision };
}

export type RunStage = 'opening' | 'filling' | 'review';

export interface RunItemView {
  jobId: string;
  title: string;
  company: string;
  state: QueueState;
  error: string;
}

export interface RunCurrentView {
  jobId: string;
  title: string;
  company: string;
  stage: RunStage;
  /** 1-based position in the applicable queue. */
  position: number;
  /** Total applicable items in this run. */
  total: number;
  /**
   * Issue #187: "N required fields unanswered: A, B" — the review-stage
   * detail line enumerating what the agent couldn't answer. Null when the
   * last review for this job had none (or none was seen).
   */
  unansweredRequiredLine?: string | null;
}

export interface RunSummary {
  total: number;
  submitted: number;
  failed: number;
  cancelled: number;
}

export interface RunView {
  phase: 'idle' | 'running' | 'complete';
  current: RunCurrentView | null;
  /** Per-item views in queue order (excluded rows are dropped). */
  items: RunItemView[];
  summary: RunSummary | null;
}

const ACTIVE_STATES: QueueState[] = ['filling', 'awaiting-review'];
// Issue #154: 'interview' is a positive terminal outcome (post-submit), not
// an active stage — the run is over for that row; the summary counts it
// under submitted (it was submitted, then an interview landed).
const TERMINAL_STATES: QueueState[] = ['submitted', 'interview', 'failed', 'cancelled'];

const STAGE_FOR_STATE: Record<string, RunStage> = {
  queued: 'opening',
  filling: 'filling',
  'awaiting-review': 'review'
};

/**
 * Derive the run view. Rules:
 * - excluded rows are invisible to the run (the agent skips them);
 * - "idle": nothing has started (every row queued or excluded);
 * - "running": a row is filling/awaiting-review, or work remains queued after
 *   a terminal row (the agent chains to it);
 * - "complete": every applicable row reached a terminal state — the summary
 *   carries the per-outcome counts for the modal's end state.
 */
export function deriveRunView(
  rows: ApplicationRow[],
  /** Issue #187: jobId → the review payload's unanswered-required labels. */
  unansweredByJob?: Map<string, string[]>,
  /**
   * Explicit-count plan scope (#239 follow-up): when present and non-empty,
   * the run view derives from the planned rows only — the modal's "N of M"
   * and summary count the plan, not the whole queue.
   */
  planScope?: Set<string> | null
): RunView {
  const scoped =
    planScope && planScope.size > 0 ? rows.filter((r) => planScope.has(r.job_id)) : rows;
  const items = scoped
    .filter((r) => !r.excluded && r.state !== 'cancelled')
    .map((r) => ({
      jobId: r.job_id,
      title: r.title,
      company: r.company,
      state: r.state as QueueState,
      error: r.error
    }));
  const applicable = scoped.filter((r) => !r.excluded);
  const anyActive = applicable.some((r) => ACTIVE_STATES.includes(r.state as QueueState));
  const anyTerminal = applicable.some((r) => TERMINAL_STATES.includes(r.state as QueueState));
  const anyPending = applicable.some((r) => r.state === 'queued');

  const summary = ((): RunSummary | null => {
    const done = applicable.filter((r) => TERMINAL_STATES.includes(r.state as QueueState));
    if (done.length === 0) return null;
    return {
      total: applicable.length,
      submitted: done.filter((r) => r.state === 'submitted').length,
      failed: done.filter((r) => r.state === 'failed').length,
      cancelled: done.filter((r) => r.state === 'cancelled').length
    };
  })();

  const currentRow = ((): ApplicationRow | undefined => {
    const active = applicable.find((r) => ACTIVE_STATES.includes(r.state as QueueState));
    if (active) return active;
    if (anyActive) return undefined;
    // No active row: the current item is the next queued one — but only when
    // a run is actually in flight (a terminal row exists or an active row
    // exists). A never-started all-queued queue stays idle.
    if (anyTerminal) return applicable.find((r) => r.state === 'queued');
    return undefined;
  })();

  const phase: RunView['phase'] = anyActive || (anyPending && anyTerminal)
    ? 'running'
    : anyTerminal
      ? 'complete'
      : 'idle';

  let current: RunCurrentView | null = null;
  if (phase === 'running' && currentRow) {
    const position = items.findIndex((i) => i.jobId === currentRow.job_id) + 1;
    const labels = unansweredByJob?.get(currentRow.job_id);
    current = {
      jobId: currentRow.job_id,
      title: currentRow.title,
      company: currentRow.company,
      stage: STAGE_FOR_STATE[currentRow.state] ?? 'opening',
      position,
      total: items.length,
      unansweredRequiredLine:
        currentRow.state === 'awaiting-review' && labels && labels.length > 0
          ? formatUnansweredRequired(labels)
          : null
    };
  }

  return { phase, current, items, summary: phase === 'complete' ? summary : summary };
}

/**
 * Issue #312: pick the rows an explicit run works. A STALE non-empty plan
 * scope matching no queued row (a plan stopped mid-run never drains —
 * processNextQueued returns early on runStopped before the drain check) used
 * to filter everything out and startApplyRun became a silent no-op: the row
 * sat at OPENING forever with no browser, no log, no failure. An explicit
 * user run with queued rows present must always run something → fall back to
 * the whole queue and reopen the scope.
 *
 * Issue #361 (fail-closed): excluded rows are NEVER selected — not even when
 * the plan scope names them. A scope whose rows all turned out excluded
 * selects nothing (that is not a stale scope: falling back to the whole
 * queue here would run exactly the rows the user excluded). The stale-scope
 * fallback only fires when the scope matches no row in the queue at all.
 */
export function selectRunQueue(
  allQueued: ApplicationRow[],
  scope: Set<string> | null,
  /**
   * Issue #551 (the r45/r47 queue sweep): ALL store rows. A scope whose rows
   * exist but are NOT queued — filling / awaiting-review (the review pause) /
   * terminal — is a LIVE plan, not a stale one: reopening the whole queue
   * over it is exactly how a 1-job plan swept every other queued row when a
   * second Proceed / apply-intent fired mid-run. The #312 whole-queue
   * fallback now fires ONLY when the scope's rows are gone from the store
   * entirely (a genuinely dead plan).
   */
  allRows?: ApplicationRow[]
): { queue: ApplicationRow[]; scopeReopened: boolean } {
  const pool = allQueued.filter((r) => !r.excluded);
  if (scope && scope.size > 0) {
    if (allQueued.some((r) => scope.has(r.job_id))) {
      return { queue: pool.filter((r) => scope.has(r.job_id)), scopeReopened: false };
    }
    const known = allRows ?? allQueued;
    if (known.some((r) => scope.has(r.job_id))) {
      // The planned rows exist but none is queued: the run is already working
      // them (or they finished). Never widen — start nothing, keep the scope.
      return { queue: [], scopeReopened: false };
    }
  }
  return { queue: pool, scopeReopened: scope !== null };
}

/**
 * Issue #248: identical-failure circuit breaker. 3 CONSECUTIVE identical
 * failure reasons within one run trip the breaker — the run pauses instead of
 * burning the rest of the queue on the same systematic problem. A different
 * reason resets the streak; 3 different reasons never trip it.
 */
export const BREAKER_MESSAGE = '3 attempts failed with the same reason — continue?';

export class FailureBreaker {
  private streak: string | null = null;
  private count = 0;

  /** Record one failure reason. True when the breaker just tripped. */
  record(reason: string): boolean {
    if (this.streak === reason) {
      this.count += 1;
    } else {
      this.streak = reason;
      this.count = 1;
    }
    return this.count >= 3;
  }
}
