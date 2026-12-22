import React, { useState } from 'react';
import AgentActivity, { type ActivityEventView } from './AgentActivity';
import type { ApplicationRowView } from './ApplyPanel';

/**
 * C-Hybrid step 3-5 (docs/design-proposals.md): one live run card per job,
 * rendered inline in the chat timeline from the apply:queue broadcast —
 * EPHEMERAL (never persisted as a message; history comes from the ledger).
 * Card states map 1:1 onto the control-plane queue states; UNKNOWN_SUBMIT is
 * never rendered as success. Needs-you moments render inside the card
 * (input + "Answer & continue" → continueJob); [Stop run] fires the existing
 * epoch transaction (apply:cancel-all).
 */

export type RunCardState =
  | 'submitted'
  | 'filling'
  | 'queued'
  | 'needs-user'
  | 'failed'
  | 'unknown-submit';

/**
 * 1:1 queue-state → card-state mapping (design doc step 3).
 * Issue #362: the card state comes from the row's ACTUAL state — only a row
 * the runner is actively working shows "Filling ●". Queued/paused rows are
 * the run's waiting pipeline and show "Queued", so a 23-job queue no longer
 * paints every card "Filling" while one job is in flight.
 */
export function cardStateFor(state: ApplicationRowView['state']): RunCardState {
  switch (state) {
    case 'submitted':
    case 'interview':
      return 'submitted';
    case 'awaiting-review':
      return 'needs-user';
    case 'unknown-submit':
      return 'unknown-submit';
    case 'failed':
    case 'cancelled':
      return 'failed';
    case 'filling':
      return 'filling';
    default:
      // queued / paused → waiting
      return 'queued';
  }
}

const STATE_LABEL: Record<RunCardState, string> = {
  submitted: 'Submitted ✓',
  filling: 'Filling ●',
  queued: 'Queued',
  'needs-user': 'Needs you ⏸',
  failed: 'Failed ✗',
  'unknown-submit': 'Unknown SUBMIT ?'
};

/**
 * Apply executions are re-keyed `apply-${runId}-${jobId}` so the chat prefix
 * filter (App.tsx chat-/search- pattern) routes apply events into the owning
 * conversation. Legacy bare-jobId executionIds (panel-started runs) stay
 * global, as before.
 */
export function applyExecutionKey(runId: string, jobId: string): string {
  return runId ? `apply-${runId}-${jobId}` : jobId;
}

export function isApplyExecution(executionId: string): boolean {
  return !/^(chat|search)-/.test(executionId);
}

/** Parse `apply-<runId>-<jobId>`; null when not run-keyed. */
export function parseApplyExecutionKey(executionId: string): { runId: string; jobId: string } | null {
  const m = /^apply-(.+)-(.+)$/.exec(executionId);
  return m ? { runId: m[1], jobId: m[2] } : null;
}

/**
 * Routing predicate shared with App's activity filter: does this activity
 * event belong to the conversation with `activeChatId`? Run-keyed apply
 * events route to the run's chat; run-less apply events are global;
 * chat-/search- events scope by conversation id (existing rule).
 */
export function applyEventBelongsTo(
  executionId: string,
  run: { runId: string; chatId: number | null } | null,
  activeChatId: number | null
): boolean {
  if (/^(chat|search)-/.test(executionId)) {
    if (activeChatId === null) return false;
    return executionId.startsWith(`chat-${activeChatId}-`) || executionId.startsWith(`search-${activeChatId}-`);
  }
  const parsed = parseApplyExecutionKey(executionId);
  if (!parsed) return true; // bare jobId — global (panel runs, unchanged)
  if (!run || run.runId !== parsed.runId) return false;
  return run.chatId === null || activeChatId === null ? false : run.chatId === activeChatId;
}

/**
 * Phase 1 final batch (step 5): live X/Y counts + paused flag derived from
 * the apply:queue broadcast. "Done" = any terminal state; paused rows
 * (pause-on-close / system sleep) flip the pill to its paused variant.
 */
export function runCounts(
  rows: Array<Pick<ApplicationRowView, 'state'>>
): { done: number; total: number; paused: boolean } {
  const terminal = ['submitted', 'interview', 'failed', 'cancelled', 'unknown-submit'];
  return {
    done: rows.filter((r) => terminal.includes(r.state)).length,
    total: rows.length,
    paused: rows.some((r) => r.state === 'paused')
  };
}

/** One-line collapsed run: "▶ Run #N running in background — X/Y · tap to re-attach". */
export function RunDetachPill({
  runId,
  done,
  total,
  paused,
  onAttach
}: {
  runId: string;
  done: number;
  total: number;
  paused: boolean;
  onAttach: () => void;
}): React.ReactElement {
  const n = runId.replace(/^run-/, '');
  return (
    <button
      type="button"
      className={`run-detach-pill${paused ? ' run-detach-pill-paused' : ''}`}
      data-testid="run-detach-pill"
      aria-label={`Re-attach to run ${runId}`}
      onClick={onAttach}
    >
      {paused ? (
        <>⏸ Run #{n} paused — {done}/{total} · tap to re-attach</>
      ) : (
        <>▶ Run #{n} running in background — {done}/{total} · tap to re-attach</>
      )}
    </button>
  );
}

export interface RunCardProps {
  row: ApplicationRowView;
  /** ONLY the active job's card is expanded (collapsed by default). */
  expanded: boolean;
  /** Live activity stream for this job (rendered inside the expanded card). */
  events?: ActivityEventView[];
  /** Needs-you blocker for this job — renders inline in the card. */
  blocker?: { jobId: string; kind?: string; message: string } | null;
  /** User answered inline — value may be '' (CAPTCHA/OTP: just continue). */
  onContinue?: (jobId: string, answer: string) => void;
  /** [Stop run] → the existing epoch transaction (apply:cancel-all). */
  onStop?: () => void;
}

export default function RunCard({
  row,
  expanded,
  events = [],
  blocker,
  onContinue,
  onStop
}: RunCardProps): React.ReactElement {
  const [open, setOpen] = useState(expanded);
  const [answer, setAnswer] = useState('');
  const cardState = cardStateFor(row.state);
  const isExpanded = expanded || open;

  return (
    <section className={`run-card run-card-${cardState}`} data-testid={`run-card-${row.job_id}`}>
      <button
        type="button"
        className="run-card-header"
        aria-expanded={isExpanded}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="run-card-state">{STATE_LABEL[cardState]}</span>
        <span className="run-card-title">
          <span className="run-card-company">{row.company}</span>
          {' — '}
          <span className="run-card-title-text">{row.title}</span>
        </span>
      </button>
      {cardState === 'failed' && row.error && (
        <p className="run-card-error">{row.error}</p>
      )}
      {isExpanded && (
        <div className="run-card-body">
          {events.length > 0 && (
            <AgentActivity events={events} running={cardState === 'filling'} defaultExpanded />
          )}
          {cardState === 'needs-user' && blocker && (
            <div className="run-card-blocker" data-testid="run-card-blocker">
              <p>{blocker.message}</p>
              <input
                data-testid="run-card-answer-input"
                value={answer}
                placeholder="Your answer…"
                onChange={(e) => setAnswer(e.target.value)}
              />
              <button
                type="button"
                className="apply-submit"
                data-testid="run-card-answer-continue"
                onClick={() => onContinue?.(row.job_id, answer)}
              >
                Answer &amp; continue
              </button>
            </div>
          )}
          {onStop && (
            <footer className="run-card-footer">
              <button type="button" className="link-btn" data-testid="run-card-stop" onClick={onStop}>
                Stop run
              </button>
            </footer>
          )}
        </div>
      )}
    </section>
  );
}
