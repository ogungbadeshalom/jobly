import React from 'react';
import { useDialogA11y } from './dialog-a11y';
import type { RunView, RunItemView } from '../main/apply-run';

/**
 * Issue #102: run progress modal. During an application run the per-step
 * narration lives here — NOT in chat. Follows the JobsModal design language
 * (jobs-overlay / jobs-modal tokens: near-black canvas, purple accent,
 * JetBrains Mono numbers).
 *
 * Issue #172: minimize (hide the modal, run continues, floating indicator
 * re-opens it) + global stop ("Stop entire run" — confirm, then cancel the
 * current and every queued job, modal flips to the "Run stopped" end state).
 */

interface Props {
  run: RunView | null;
  /** User cancels the currently-filling application. */
  onCancel?: (jobId: string) => void;
  /** Dismiss the modal (allowed only when the run is complete). */
  onDismiss?: () => void;
  /** Global stop ("Stop entire run") — cancels current + all queued jobs. */
  onStopAll?: () => void;
  /** True once a global stop happened — the end state says "Run stopped". */
  stopped?: boolean;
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

/** Issue #172: minimized-run floating indicator — click re-opens the modal. */
function RunDock({ run, onRestore }: { run: RunView; onRestore: () => void }): React.ReactElement {
  const cur = run.current;
  const done = run.items.filter((i) => i.state !== 'queued' && i.state !== 'filling' && i.state !== 'awaiting-review').length;
  return (
    <button
      className="run-dock"
      data-testid="run-dock"
      onClick={onRestore}
      aria-label="Application run running — reopen progress"
    >
      <span className="run-dock-title">Applying to jobs</span>
      {cur ? (
        <span className="run-dock-detail">
          <span className="run-progress-count">
            {cur.position} of {cur.total}
          </span>
          <span className="run-dock-company">{cur.company}</span>
        </span>
      ) : (
        <span className="run-dock-detail">
          {done} of {run.items.length} done
        </span>
      )}
    </button>
  );
}

export function RunProgressModal({
  run,
  onCancel,
  onDismiss,
  onStopAll,
  stopped = false
}: Props): React.ReactElement | null {
  const [minimized, setMinimized] = React.useState(false);
  const [confirmStop, setConfirmStop] = React.useState(false);

  // A new run (idle -> live) resets the minimized UI, and landing on the end
  // state drops the confirm step. #172: minimized state persists across
  // queue broadcasts while the run stays live.
  React.useEffect(() => {
    if (!run || run.phase === 'idle') {
      setMinimized(false);
      setConfirmStop(false);
    } else if (run.phase === 'complete') {
      setConfirmStop(false);
    }
  }, [run?.phase]);

  const open = !!run && run.phase !== 'idle';
  const complete = run?.phase === 'complete';
  const dialogRef = useDialogA11y(open && !minimized, complete ? onDismiss : undefined);

  if (!run || run.phase === 'idle') return null;
  if (minimized && !complete) return <RunDock run={run} onRestore={() => setMinimized(false)} />;

  const cur = run.current;

  return (
    <div
      className={`jobs-overlay run-overlay ${open && !minimized ? '' : 'run-overlay-hidden'}`}
      role="dialog"
      aria-modal="true"
      aria-label={complete ? (stopped ? 'Run stopped' : 'Application run complete') : 'Applying to jobs'}
      ref={dialogRef}
    >
      <div className="jobs-modal run-modal">
        <header className="jobs-header">
          <h2>{complete ? (stopped ? 'Run stopped' : 'Applications complete') : 'Applying to jobs'}</h2>
          <span className="run-header-actions">
            {!complete && (
              <button
                className="jobs-close"
                onClick={() => {
                  setConfirmStop(false);
                  setMinimized(true);
                }}
                aria-label="Minimize"
                title="Minimize — the run keeps going in the background"
              >
                —
              </button>
            )}
            {complete && (
              <button className="jobs-close" onClick={onDismiss} aria-label="Close">
                ✕
              </button>
            )}
          </span>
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
              <div className="run-current-actions">
                {cur.stage === 'review' ? null : (
                  <button
                    className="run-cancel"
                    onClick={() => onCancel?.(cur.jobId)}
                  >
                    Stop applying to this job
                  </button>
                )}
                <button
                  className="run-stop-all"
                  onClick={() => setConfirmStop(true)}
                  disabled={confirmStop}
                >
                  {confirmStop ? `Stop all ${run.items.length} jobs?` : 'Stop entire run'}
                </button>
                {confirmStop && (
                  <span className="run-stop-confirm">
                    <button className="run-stop-all" onClick={() => onStopAll?.()}>
                      Confirm stop
                    </button>
                    <button className="run-cancel" onClick={() => setConfirmStop(false)}>
                      Keep applying
                    </button>
                  </span>
                )}
              </div>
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
