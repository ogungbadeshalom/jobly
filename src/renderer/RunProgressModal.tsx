import React from 'react';
import { useDialogA11y } from './dialog-a11y';
import type { RunView, RunItemView } from '../main/apply-run';

/**
 * Issue #102: run progress modal. During an application run the per-step
 * narration lives here — NOT in chat. Follows the JobsModal design language
 * (jobs-overlay / jobs-modal tokens: near-black canvas, purple accent,
 * JetBrains Mono numbers).
 */

interface Props {
  run: RunView | null;
  /** User cancels the currently-filling application. */
  onCancel?: (jobId: string) => void;
  /** Dismiss the modal (allowed only when the run is complete). */
  onDismiss?: () => void;
}

const ITEM_LABEL: Record<string, string> = {
  queued: 'Queued',
  filling: 'Running',
  'awaiting-review': 'Review',
  submitted: 'Submitted',
  failed: 'Failed',
  cancelled: "Don't apply"
};

const STAGE_LABEL: Record<string, string> = {
  opening: 'Opening application page…',
  filling: 'Filling in your details…',
  review: 'Paused for your review'
};

const STAGE_STEP: Record<string, number> = { opening: 1, filling: 2, review: 3 };

export function RunProgressModal({ run, onCancel, onDismiss }: Props): React.ReactElement | null {
  const open = !!run && run.phase !== 'idle';
  const dialogRef = useDialogA11y(open, run?.phase === 'complete' ? onDismiss : undefined);

  if (!run || run.phase === 'idle') return null;

  const complete = run.phase === 'complete';
  const cur = run.current;

  return (
    <div
      className={`jobs-overlay run-overlay ${open ? '' : 'run-overlay-hidden'}`}
      role="dialog"
      aria-modal="true"
      aria-label={complete ? 'Application run complete' : 'Applying to jobs'}
      ref={dialogRef}
    >
      <div className="jobs-modal run-modal">
        <header className="jobs-header">
          <h2>{complete ? 'Applications complete' : 'Applying to jobs'}</h2>
          {complete && (
            <button className="jobs-close" onClick={onDismiss} aria-label="Close">
              ✕
            </button>
          )}
        </header>
        <div className="jobs-list run-body">
          {complete && run.summary && (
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
                  <span className="run-item-error">{item.error}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

export default RunProgressModal;
