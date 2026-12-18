import React, { useEffect, useState } from 'react';
import { useDialogA11y } from './dialog-a11y';
import { ProfilePicker } from './ProfilePicker';

/** Feature 5 (Actify replication): one per-job log entry (read-only). */
export interface JobLogEntryView {
  ts: number;
  kind: string;
  message: string;
}

export interface ApplicationRowView {
  job_id: string;
  title: string;
  company: string;
  url: string;
  source: string;
  state: 'queued' | 'filling' | 'awaiting-review' | 'submitted' | 'interview' | 'failed' | 'cancelled';
  /** Issue #154: preview of the matched interview email (state=interview). */
  interview_preview?: string;
  error: string;
  /** Approve-inverted queue: 1 = user said "don't apply" (skipped by the agent). */
  excluded?: number;
  /** Issue #155: fit score (0-100) from the deterministic ranker; null when
   * unscored. Shown as a small fit% chip so the best-first ordering is
   * visible. */
  fitScore?: number | null;
}

export interface ReviewFieldView {
  key: string;
  label: string;
  value: string;
}

export interface ReviewPayloadView {
  jobId: string;
  fields: ReviewFieldView[];
  unmapped: { id: string; label: string }[];
  screenshot: string | null;
  /** Issue #187: required fields the agent had no answer for, as labels. */
  unansweredRequired?: string[];
  /** Issue #157: memory-derived company context, null when nothing stored. */
  companyContext?: string | null;
}

interface Props {
  queue: ApplicationRowView[];
  /** Panel visibility — collapsed by default; App auto-opens on a filling
   * transition. Optional so existing tests render the open panel directly. */
  open?: boolean;
  /** User collapses the panel; it stays collapsed until the next agent run. */
  onCollapse?: () => void;
  /** User re-opens the panel from the collapsed affordance. */
  onExpand?: () => void;
  /** v0.4.0: 'tab' renders as a full main-pane view (sidebar Applications tab),
   * with no collapse affordance and no fixed overlay. */
  variant?: 'floating' | 'tab';
  review: ReviewPayloadView | null;
  /** True while a submit IPC is in flight — disables the Submit button (issue #23, bugs-7). */
  submitting?: boolean;
  /** Set when the submit IPC failed — shown as a visible error in the dialog (issue #32, ux-3).
   * Also carries cancel errors (lens fix): a failed "don't apply" must be visible, not swallowed. */
  submitError?: string | null;
  onStart: () => void;
  /** Issue #153: the selected named Chrome profile id ('default' = legacy).
   * Unset → the picker renders nothing (tests/old callers unaffected). */
  profileId?: string;
  onProfileChange?: (id: string) => void;
  /** Submit the reviewed application. The second arg carries the answers the
   * user typed for this review's unmapped questions — they are filled into
   * the live form before clicking submit (issue #32, features-6). */
  onSubmit: (jobId: string, answers: Record<string, string>) => void;
  /** "Don't apply": cancel without submitting (issue #32, ux-1). */
  onCancel?: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  /** Issue #188: remove a failed/cancelled row from the queue entirely. */
  onRemove?: (jobId: string) => void;
  /** Approve-inverted queue: toggle the "don't apply" flag on a queue row.
   * `true` = exclude (agent skips it), `false` = re-include (back to queued). */
  onToggleExcluded?: (jobId: string, excluded: boolean) => void;
  onLearn: (question: string, answer: string) => Promise<unknown> | void;
  /** Dismiss the review dialog (Escape) without submitting (issue #34). */
  onDismissReview?: () => void;
  /** Feature 5: backfill the per-job log when the dialog opens. */
  onGetJobLog?: (jobId: string) => Promise<JobLogEntryView[]>;
  /** Feature 5: live per-job log entry while the job is active. */
  onJobLogEntry?: (cb: (payload: { jobId: string; entry: JobLogEntryView }) => void) => () => void;
  /** Issue #231: export this job's log to a user-chosen .txt file. */
  onExportJobLog?: (jobId: string, title: string) => Promise<unknown>;
}

const STATE_LABEL: Record<ApplicationRowView['state'], string> = {
  queued: 'Queued',
  filling: 'Filling…',
  'awaiting-review': 'Awaiting your review',
  submitted: 'Submitted ✓',
  interview: 'Interview 🎯',
  failed: 'Failed',
  cancelled: "Won't apply"
};

/**
 * Application progress + review-before-submit panel (slice #5, Linear-clean
 * tokens matching JobsModal: #08090a canvas, #6e79f4 accent, mono numbers).
 */
export function ApplyPanel({
  queue,
  open = true,
  onCollapse,
  onExpand,
  variant = 'floating',
  review,
  submitting,
  submitError,
  onStart,
  profileId,
  onProfileChange,
  onSubmit,
  onCancel,
  onRetry,
  onRemove,
  onToggleExcluded,
  onLearn,
  onDismissReview,
  onGetJobLog,
  onJobLogEntry,
  onExportJobLog
}: Props): React.ReactElement | null {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Issue #32 (ux-4): optimistic confirmation once a Remember save succeeds,
  // and a per-question error when it does not.
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [learnError, setLearnError] = useState<Record<string, string>>({});
  const reviewDialogRef = useDialogA11y(!!review, onDismissReview);
  // Feature 5: per-job log dialog — backfilled on open, streamed live.
  const [logJobId, setLogJobId] = useState<string | null>(null);
  const [jobLog, setJobLog] = useState<JobLogEntryView[]>([]);
  // Issue #231: text filter + export state.
  const [logQuery, setLogQuery] = useState('');
  const [logExportState, setLogExportState] = useState<string | null>(null);
  const logDialogRef = useDialogA11y(!!logJobId, () => setLogJobId(null));

  // Case-insensitive text filter (mirrors the main-process filterJobLog).
  const filteredJobLog = jobLog.filter((e) => {
    const q = logQuery.trim().toLowerCase();
    if (!q) return true;
    return e.message.toLowerCase().includes(q) || e.kind.toLowerCase().includes(q);
  });

  useEffect(() => {
    if (!logJobId || !onGetJobLog) return;
    let stale = false;
    void onGetJobLog(logJobId).then((entries) => {
      if (!stale) setJobLog(entries ?? []);
    });
    return () => {
      stale = true;
    };
  }, [logJobId, onGetJobLog]);

  useEffect(() => {
    if (!logJobId || !onJobLogEntry) return undefined;
    return onJobLogEntry((payload) => {
      if (payload?.jobId === logJobId && payload.entry) {
        setJobLog((prev) => [...prev, payload.entry]);
      }
    });
  }, [logJobId, onJobLogEntry]);

  const openJobLog = (jobId: string) => {
    setJobLog([]);
    setLogQuery('');
    setLogExportState(null);
    setLogJobId(jobId);
  };

  const exportJobLog = async () => {
    if (!logJobId || !onExportJobLog) return;
    const row = queue.find((r) => r.job_id === logJobId);
    try {
      const res = (await onExportJobLog(logJobId, row?.title ?? '')) as {
        ok?: boolean;
        path?: string;
        error?: string;
      };
      setLogExportState(
        res?.ok ? `Exported to ${res.path}` : res?.error ? `Export failed: ${res.error}` : null
      );
    } catch (err) {
      setLogExportState(`Export failed: ${(err as Error)?.message ?? 'unknown error'}`);
    }
  };

  useEffect(() => {
    if (!review) setAnswers({});
  }, [review]);

  const isTab = variant === 'tab';
  if (!open && !isTab) {
    // Collapsed: only a slim expand affordance stays visible. The panel also
    // re-opens automatically on the next filling transition (handled by App).
    return (
      <button
        className="apply-expand"
        onClick={onExpand}
        aria-label="Expand applications panel"
      >
        Applications
      </button>
    );
  }

  // Issue #148: the remembered-answers surface moved to Settings. With no
  // queue and no review there is nothing to show in the chat area.
  if (queue.length === 0 && !review && !isTab) {
    return null;
  }

  const canStart = queue.some((r) => r.state === 'queued' && !r.excluded);

  const learn = async (q: { id: string; label: string }) => {
    const answer = answers[q.id];
    if (!answer) return;
    try {
      await onLearn(q.label, answer);
      setSaved((prev) => ({ ...prev, [q.id]: true }));
      setLearnError((prev) => ({ ...prev, [q.id]: '' }));
      // Keep the answer in `answers` so Submit still carries it for this
      // application; only clear the visible input so the user sees the save
      // took effect and does not re-click.
      setAnswers((prev) => ({ ...prev, [q.id]: '' }));
    } catch (err) {
      setLearnError((prev) => ({
        ...prev,
        [q.id]: (err as Error)?.message || 'Could not save answer'
      }));
    }
  };

  // Issue #34: one-line summary of queue progress for the live region —
  // e.g. "1 of 2 submitted, 1 awaiting your review".
  const counts: Record<string, number> = {};
  for (const r of queue) counts[r.state] = (counts[r.state] ?? 0) + 1;
  const parts: string[] = [];
  if (counts['submitted']) parts.push(`${counts['submitted']} of ${queue.length} submitted`);
  if (counts['failed']) parts.push(`${counts['failed']} failed`);
  if (counts['awaiting-review']) parts.push(`${counts['awaiting-review']} awaiting your review`);
  if (counts['filling']) parts.push(`${counts['filling']} being filled`);
  if (counts['queued']) parts.push(`${counts['queued']} queued`);
  const statusAnnouncement = parts.join(', ');

  return (
    <div className={`apply-panel${isTab ? ' apply-panel-tab' : ''}`}>
      {/* Issue #34: queue progress + review requests must reach screen
          readers even though this panel sits away from the chat focus. */}
      <div className="sr-only" aria-live="polite" role="status">
        {review
          ? 'Application paused for your review — the review dialog is focused.'
          : statusAnnouncement}
      </div>
      <div aria-live="polite">
      <div className="apply-head">
        <h3>
          Applications{' '}
          {/* Issue #112 defect 2: the queue count must be visible in every
              state so the button label can never disagree with the list. */}
          <span className="apply-queue-count" data-testid="apply-queue-count">
            ({queue.length})
          </span>
        </h3>
        <div className="apply-head-actions">
          {/* Issue #153: named browser profile picker — only when wired. */}
          {onProfileChange && (
            <ProfilePicker value={profileId ?? 'default'} onChange={onProfileChange} />
          )}
          {onCollapse && !isTab && (
            <button
              className="apply-collapse"
              onClick={onCollapse}
              aria-label="Collapse applications panel"
              title="Collapse the applications panel"
            >
              ▾
            </button>
          )}
          <button className="apply-start" onClick={onStart} disabled={!canStart}>
            {/* Issue #112 defect 2: "Nothing queued" was wrong whenever rows
                existed but none were startable (all failed/awaiting-review/
                submitted). The label now reflects the actual queue. */}
            {canStart ? 'Start applying' : queue.length === 0 ? 'Nothing queued' : `${queue.length} in queue`}
          </button>
        </div>
      </div>
      <ul className="apply-queue">
        {queue.map((row) => (
          <li key={row.job_id} className={`apply-row state-${row.state}`}>
            <span className="apply-title">
              {row.title}
              {/* Issue #155: fit% chip — shows the ordering rationale (the
                  run processes best-fit first). Unscored rows show no chip. */}
              {typeof row.fitScore === 'number' && (
                <span
                  className="apply-fit-chip"
                  data-testid={`fit-chip-${row.job_id}`}
                  title="Fit score against your resume (higher = better match)"
                >
                  {Math.round(row.fitScore)}%
                </span>
              )}
            </span>
            <span className="apply-company">{row.company}</span>
            <span className={`apply-state state-${row.state}`}>
              {STATE_LABEL[row.state]}
              {row.state === 'failed' && row.error ? ` — ${row.error}` : ''}
            </span>
            {/* Feature 5 (Actify replication): read-only evidence of what the
                agent did on this job. */}
            {onGetJobLog && (
              <button
                className="apply-view-log"
                data-testid={`view-log-${row.job_id}`}
                onClick={() => openJobLog(row.job_id)}
                title="Show what the agent did on this application"
              >
                View log
              </button>
            )}
            {/* Issue #154: matched interview email preview under the badge. */}
            {row.state === 'interview' && row.interview_preview && (
              <span className="apply-interview-preview" title={row.interview_preview}>
                {row.interview_preview}
              </span>
            )}
            {/* Approve-inverted queue: every fetched job is queued by default;
                the user's only action is to EXCLUDE jobs they don't want.
                Re-include returns the row to the working queue. */}
            {onToggleExcluded && row.state === 'queued' && !row.excluded && (
              <button
                className="apply-exclude"
                onClick={() => onToggleExcluded(row.job_id, true)}
                title="Don't apply to this job — skip it in the queue"
              >
                Don&apos;t apply
              </button>
            )}
            {onToggleExcluded && !!row.excluded && (
              <>
                <span className="apply-state state-excluded">Excluded</span>
                <button
                  className="apply-reinclude"
                  onClick={() => onToggleExcluded(row.job_id, false)}
                  title="Return this job to the apply queue"
                >
                  Re-include
                </button>
              </>
            )}
            {row.state === 'failed' && (
              <button
                className="apply-retry"
                data-testid={`retry-${row.job_id}`}
                onClick={() => onRetry(row.job_id)}
                title="Retry this application"
              >
                Retry
              </button>
            )}
            {/* Issue #188: dead failed/cancelled rows used to clog the queue
                forever with Retry as the only action. Remove deletes the row
                entirely (terminal states only — queued/filling rows are live
                work and can't be removed; submitted rows are history). */}
            {(row.state === 'failed' || row.state === 'cancelled') && onRemove && (
              <button
                className="apply-remove"
                data-testid={`remove-${row.job_id}`}
                onClick={() => onRemove(row.job_id)}
                title="Remove this application from the queue"
              >
                Remove
              </button>
            )}
            {/* v12 D3: a hung fill (auth wall, dead page) must be stoppable
                from the UI — cancel from `filling`, same IPC as review cancel. */}
            {row.state === 'filling' && onCancel && (
              <button
                className="apply-cancel-row"
                onClick={() => onCancel(row.job_id)}
                title="Stop filling this application"
              >
                Cancel
              </button>
            )}
          </li>
        ))}
      </ul>
      </div>

      {logJobId && (
        <div
          className="jobs-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Job log"
          ref={logDialogRef}
        >
          <div className="jobs-modal job-log-dialog" data-testid="job-log-dialog">
            <header className="jobs-header">
              <h2>
                Job log{' '}
                <span className="apply-company">
                  {queue.find((r) => r.job_id === logJobId)?.title ?? logJobId}
                </span>
              </h2>
              <button className="jobs-close" onClick={() => setLogJobId(null)} aria-label="Close job log">
                ✕
              </button>
            </header>
            {/* Issue #231: filter + export controls (filter is client-side
                text match; export writes a .txt via the save dialog). */}
            <div className="job-log-controls">
              <input
                className="job-log-filter"
                data-testid="job-log-filter"
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="Filter log…"
                aria-label="Filter log entries"
              />
              {onExportJobLog && (
                <button
                  className="job-log-export"
                  data-testid="job-log-export"
                  onClick={() => void exportJobLog()}
                  title="Save this job's log to a text file"
                  disabled={jobLog.length === 0}
                >
                  Export log
                </button>
              )}
            </div>
            {logExportState && (
              <div className="job-log-export-state" role="status">
                {logExportState}
              </div>
            )}
            <div className="jobs-list job-log-list">
              {jobLog.length === 0 && (
                <div className="jobs-empty">No activity recorded for this job yet.</div>
              )}
              {jobLog.length > 0 && filteredJobLog.length === 0 && (
                <div className="jobs-empty">No entries match “{logQuery}”.</div>
              )}
              {filteredJobLog.map((entry, i) => (
                <div key={`${entry.ts}-${i}`} className="job-log-entry">
                  <span className="job-log-ts">
                    {new Date(entry.ts).toLocaleTimeString()}
                  </span>
                  <span className="job-log-message">{entry.message}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {review && (
        <div
          className="apply-review"
          role="dialog"
          aria-modal="false"
          aria-label="Review before submit"
          ref={reviewDialogRef}
        >
          <h4>Review before submit</h4>
          {review.companyContext && (
            <p className="apply-company-context" data-testid="company-context">
              {review.companyContext}
            </p>
          )}
          <table className="apply-fields">
            <tbody>
              {review.fields.map((f) => (
                <tr key={f.key}>
                  <td className="apply-field-label">{f.label}</td>
                  <td className="apply-field-value">{f.value}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {review.unmapped.length > 0 && (
            <div className="apply-unmapped">
              <p>I couldn&apos;t answer these — please answer before submitting:</p>
              {/* Issue #187: required misses are called out explicitly so the
                  user sees exactly what stays empty before approving. */}
              {review.unansweredRequired && review.unansweredRequired.length > 0 && (
                <p className="apply-unanswered-required" role="status">
                  {review.unansweredRequired.length} required{' '}
                  {review.unansweredRequired.length === 1 ? 'field' : 'fields'} unanswered:{' '}
                  {review.unansweredRequired.join(', ')}*
                </p>
              )}
              {review.unmapped.map((q) => (
                <div key={q.id} className="apply-question">
                  <label>{q.label}</label>
                  <input
                    value={answers[q.id] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswers((prev) => ({ ...prev, [q.id]: v }));
                      if (v) {
                        setSaved((prev) => ({ ...prev, [q.id]: false }));
                        setLearnError((prev) => ({ ...prev, [q.id]: '' }));
                      }
                    }}
                    placeholder={
                      saved[q.id] ? 'Saved ✓ — your answer will be applied' : 'Your answer…'
                    }
                  />
                  <button
                    className="apply-learn"
                    disabled={!answers[q.id] || saved[q.id]}
                    onClick={() => void learn(q)}
                  >
                    Remember
                  </button>
                  {saved[q.id] && (
                    <span className="apply-saved" role="status">
                      Saved ✓
                    </span>
                  )}
                  {learnError[q.id] && (
                    <span className="apply-learn-error" role="alert">
                      {learnError[q.id]}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

          {review.screenshot && (
            <img className="apply-screenshot" src={review.screenshot} alt="Filled application form" />
          )}

          {/* Issue #32 (ux-3): a failed submit must be visible, not silent.
              Lens fix: same for a failed cancel — the dialog stays open and
              the error shows here. */}
          {submitError && (
            <div className="apply-submit-error" role="alert">
              {submitError.includes('cancel') ? submitError : `Submit failed: ${submitError}`}
            </div>
          )}

          <div className="apply-review-actions">
            {onCancel && (
              <button
                className="apply-cancel"
                disabled={submitting}
                onClick={() => onCancel(review.jobId)}
                title="Close this review without submitting"
              >
                Cancel — don&apos;t apply
              </button>
            )}
            <button
              className="apply-submit"
              disabled={submitting || review.unmapped.some((q) => !answers[q.id] && !saved[q.id])}
              onClick={() => onSubmit(review.jobId, answers)}
            >
              {submitting ? 'Submitting…' : 'Submit application'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
