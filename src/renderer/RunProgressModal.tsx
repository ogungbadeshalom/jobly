import React, { useState } from 'react';
import { useDialogA11y } from './dialog-a11y';
import type { RunView, RunItemView } from '../main/apply-run';
import { classifyFailure, FAILURE_LABELS, type RunReport } from '../main/run-report';

/**
 * Issue #102: run progress modal. During an application run the per-step
 * narration lives here — NOT in chat. Follows the JobsModal design language
 * (jobs-overlay / jobs-modal tokens: near-black canvas, purple accent,
 * JetBrains Mono numbers).
 *
 * Issue #172: minimize (hide the modal, run continues — a floating
 * indicator shows live progress and re-opens on click) and a global
 * "Stop entire run" with a confirm step (destructive action).
 */

interface Props {
  run: RunView | null;
  /** Actify replication #3: terminal run-report card (final reason + taxonomy). */
  report?: RunReport | null;
  /** User cancels the currently-filling application. */
  onCancel?: (jobId: string) => void;
  /** Dismiss the modal (allowed only when the run is complete). */
  onDismiss?: () => void;
  /** Issue #172: hide the modal while the run continues in the background. */
  onMinimize?: () => void;
  /** Issue #172: global stop — cancel the current job AND all queued jobs
   * (after the modal's confirm step). */
  onStopAll?: () => void;
}

const ITEM_LABEL: Record<string, string> = {
  queued: 'Queued',
  filling: 'Running',
  'awaiting-review': 'Review',
  submitted: 'Submitted',
  interview: 'Interview 🎯',
  failed: 'Failed',
  cancelled: "Don't apply"
};

const STAGE_LABEL: Record<string, string> = {
  opening: 'Opening application page…',
  filling: 'Filling in your details…',
  review: 'Paused for your review'
};

const STAGE_STEP: Record<string, number> = { opening: 1, filling: 2, review: 3 };

export function RunProgressModal({
  run,
  report,
  onCancel,
  onDismiss,
  onMinimize,
  onStopAll
}: Props): React.ReactElement | null {
  const [confirmingStop, setConfirmingStop] = useState(false);
  const open = !!run && run.phase !== 'idle';
  const dialogRef = useDialogA11y(open, run?.phase === 'complete' ? onDismiss : undefined);

  if (!run || run.phase === 'idle') return null;

  const complete = run.phase === 'complete';
  // Issue #172: a run whose every applicable row was cancelled by the user is
  // a "run stopped" end state, not a natural completion. Cancelled rows are
  // hidden from run.items, so derive from the summary counts.
  const allCancelled =
    complete &&
    !!run.summary &&
    run.summary.cancelled > 0 &&
    run.summary.submitted === 0 &&
    run.summary.failed === 0;
  const title = complete ? (allCancelled ? 'Run stopped' : 'Application run complete') : 'Applying to jobs';
  const cur = run.current;

  // Issue #354: no aria-modal — the run overlay is a passive status readout,
  // not a blocking dialog. Keep the sidebar/other surfaces reachable while it
  // is open (aria-modal made screen readers treat the rest of the app as inert).
  return (
    <div
      className={`jobs-overlay run-overlay ${open ? '' : 'run-overlay-hidden'}`}
      role="dialog"
      aria-label={title}
      ref={dialogRef}
    >
      <div className="jobs-modal run-modal">
        <header className="jobs-header">
          <h2>{title}</h2>
          <div className="run-head-actions">
            {/* Issue #172: minimize while the run continues in the background. */}
            {!complete && onMinimize && (
              <button
                className="run-minimize"
                onClick={onMinimize}
                aria-label="Minimize"
                title="Hide this window — the run continues; a floating indicator keeps you posted"
              >
                ▾
              </button>
            )}
            {complete && (
              <button className="jobs-close" onClick={onDismiss} aria-label="Close">
                ✕
              </button>
            )}
          </div>
        </header>
        <div className="jobs-list run-body">
          {complete && report && (
            <div className="run-summary run-report" role="status">
              <div className="run-report-line">
                <span className="run-summary-ok">{report.counts.submitted} submitted</span>
                <span className="run-summary-fail">{report.counts.failed} failed</span>
                <span className="run-summary-cancel">{report.counts.skipped} cancelled</span>
                <span className="run-report-duration">{report.durationLabel}</span>
              </div>
              {report.failureReasons.length > 0 && (
                <div className="run-report-failures">
                  <div className="run-report-failures-title">Top failure reasons</div>
                  <ul>
                    {report.failureReasons.slice(0, 3).map((f) => (
                      <li key={f.kind}>
                        {FAILURE_LABELS[f.kind]} ×{f.count}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {/* Sub-state refines the title ("Run stopped") — it never repeats it. */}
              {report.subState && (
                <div className="run-report-final">
                  {report.subState === 'crashed' ? 'Browser crashed' : 'It stopped responding'}
                </div>
              )}
            </div>
          )}
          {complete && !report && run.summary && (
            <div className="run-summary" role="status">
              {run.summary.submitted > 0 && (
                <span className="run-summary-ok">{run.summary.submitted} submitted</span>
              )}
              {run.summary.failed > 0 && (
                <span className="run-summary-fail">{run.summary.failed} failed</span>
              )}
              {run.summary.cancelled > 0 && (
                <span className="run-summary-cancel">{run.summary.cancelled} cancelled</span>
              )}
              {run.summary.submitted === 0 && run.summary.failed === 0 && run.summary.cancelled === 0 && (
                <span className="run-summary-fail">Nothing was applied</span>
              )}
            </div>
          )}
          {!complete && cur && (
            <div className="run-current" data-testid="run-current">
              <div className="run-current-head">
                <span className="run-progress-count">
                  {cur.position} of {cur.total}
                </span>
                <span className="run-current-company">
                  {cur.company} — {cur.title}
                </span>
              </div>
              <div className="run-stages" role="status">
                {(['opening', 'filling', 'review'] as const).map((stage) => (
                  <span
                    key={stage}
                    className={`run-stage ${
                      cur.stage === stage ? 'run-stage-active' : STAGE_STEP[stage] < STAGE_STEP[cur.stage] ? 'run-stage-done' : ''
                    }`}
                  >
                    {stage}
                  </span>
                ))}
              </div>
              <div className="run-stage-detail">{STAGE_LABEL[cur.stage]}</div>
              {/* Issue #187: at review, enumerate the required fields the
                  agent couldn't answer so the user approves knowing exactly
                  what stays empty. */}
              {cur.stage === 'review' && cur.unansweredRequiredLine && (
                <div className="run-stage-detail run-unanswered" role="status">
                  {cur.unansweredRequiredLine}
                </div>
              )}
              {cur.stage === 'review' ? null : (
                <button
                  className="run-cancel"
                  onClick={() => onCancel?.(cur.jobId)}
                >
                  Stop applying to this job
                </button>
              )}
            </div>
          )}
          <ul className="run-items">
            {run.items.map((item: RunItemView) => (
              <li
                key={item.jobId}
                className={`run-item run-item-${item.state} ${
                  cur?.jobId === item.jobId ? 'run-item-current' : ''
                }`}
              >
                <span className="run-item-company">{item.company}</span>
                <span className="run-item-title">{item.title}</span>
                <span className={`run-item-state run-state-${item.state}`}>
                  {ITEM_LABEL[item.state] ?? item.state}
                </span>
                {item.state === 'failed' && item.error && (
                  <span className="run-item-error">{FAILURE_LABELS[classifyFailure(item.error)]}</span>
                )}
              </li>
            ))}
          </ul>
          {/* Issue #172: global stop — confirm step guards the destructive action. */}
          {!complete && onStopAll && (
            <div className="run-stop-all-row">
              {confirmingStop ? (
                <>
                  <span className="run-stop-confirm-label">Cancel the current job and all queued jobs?</span>
                  <button
                    className="run-stop-all"
                    onClick={() => {
                      setConfirmingStop(false);
                      onStopAll();
                    }}
                    aria-label="Confirm: stop everything"
                  >
                    Yes, stop everything
                  </button>
                  <button
                    className="run-stop-keep"
                    onClick={() => setConfirmingStop(false)}
                    aria-label="Keep running"
                  >
                    Keep running
                  </button>
                </>
              ) : (
                <button
                  className="run-stop-all"
                  onClick={() => setConfirmingStop(true)}
                  aria-label="Stop entire run"
                >
                  Stop entire run
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Issue #172: floating indicator shown while the modal is minimized and the
 * run is live. Shows the same live progress the modal would; clicking it
 * re-opens the modal. Rendered by App next to the modal.
 */
export function RunIndicator({
  run,
  onExpand
}: {
  run: RunView | null;
  onExpand: () => void;
}): React.ReactElement | null {
  if (!run || run.phase !== 'running') return null;
  const cur = run.current;
  return (
    <button
      className="run-indicator"
      data-testid="run-indicator"
      onClick={onExpand}
      title="Application run in progress — click to open"
    >
      <span className="run-indicator-dot" aria-hidden="true" />
      {cur ? `${cur.company} — ${cur.position} of ${cur.total}` : 'Applying…'}
    </button>
  );
}

export default RunProgressModal;
