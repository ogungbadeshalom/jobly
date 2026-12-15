/**
 * Issue #102: run-level progress view for the apply progress modal.
 * Pure derivation from an ApplicationRow[] snapshot — no Electron, no db,
 * fully unit-testable. The renderer calls this on every `apply:queue`
 * broadcast to decide whether the modal is open and what it shows.
 */
import type { ApplicationRow, QueueState } from './apply-queue';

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
export function deriveRunView(rows: ApplicationRow[]): RunView {
  const items = rows
    .filter((r) => !r.excluded && r.state !== 'cancelled')
    .map((r) => ({
      jobId: r.job_id,
      title: r.title,
      company: r.company,
      state: r.state as QueueState,
      error: r.error
    }));
  const applicable = rows.filter((r) => !r.excluded);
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
    current = {
      jobId: currentRow.job_id,
      title: currentRow.title,
      company: currentRow.company,
      stage: STAGE_FOR_STATE[currentRow.state] ?? 'opening',
      position,
      total: items.length
    };
  }

  return { phase, current, items, summary: phase === 'complete' ? summary : summary };
}
