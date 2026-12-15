import React, { useEffect, useState } from 'react';
import { useDialogA11y } from './dialog-a11y';

export interface ApplicationRowView {
  job_id: string;
  title: string;
  company: string;
  url: string;
  source: string;
  state: 'queued' | 'filling' | 'awaiting-review' | 'submitted' | 'failed' | 'cancelled';
  error: string;
  /** Approve-inverted queue: 1 = user said "don't apply" (skipped by the agent). */
  excluded?: number;
  /** Issue #155: 0-100 fit vs the profile (undefined/null = unscored). */
  fit_percent?: number | null;
  /** Issue #155: 1 = pinned to run first. */
  pinned?: number;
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
  review: ReviewPayloadView | null;
  /** True while a submit IPC is in flight — disables the Submit button (issue #23, bugs-7). */
  submitting?: boolean;
  /** Set when the submit IPC failed — shown as a visible error in the dialog (issue #32, ux-3).
   * Also carries cancel errors (lens fix): a failed "don't apply" must be visible, not swallowed. */
  submitError?: string | null;
  onStart: () => void;
  /** Submit the reviewed application. The second arg carries the answers the
   * user typed for this review's unmapped questions — they are filled into
   * the live form before clicking submit (issue #32, features-6). */
  onSubmit: (jobId: string, answers: Record<string, string>) => void;
  /** "Don't apply": cancel without submitting (issue #32, ux-1). */
  onCancel?: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  /** Approve-inverted queue: toggle the "don't apply" flag on a queue row.
   * `true` = exclude (agent skips it), `false` = re-include (back to queued). */
  onToggleExcluded?: (jobId: string, excluded: boolean) => void;
  /** Issue #155: pin/unpin a queued row — pinned runs first (fit-order override). */
  onTogglePinned?: (jobId: string, pinned: boolean) => void;
  onLearn: (question: string, answer: string) => Promise<unknown> | void;
  /** v8 QA D3: bumped after every learned-answer save so the remembered
   * answers panel re-fetches (chat-driven saves leave it stale otherwise). */
  learnedRefreshKey?: number;
  /** Dismiss the review dialog (Escape) without submitting (issue #34). */
  onDismissReview?: () => void;
}

const STATE_LABEL: Record<ApplicationRowView['state'], string> = {
  queued: 'Queued',
  filling: 'Filling…',
  'awaiting-review': 'Awaiting your review',
  submitted: 'Submitted ✓',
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
  review,
  submitting,
  submitError,
  onStart,
  onSubmit,
  onCancel,
  onRetry,
  onToggleExcluded,
  onTogglePinned,
  onLearn,
  learnedRefreshKey = 0,
  onDismissReview
}: Props): React.ReactElement | null {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Issue #32 (ux-4): optimistic confirmation once a Remember save succeeds,
  // and a per-question error when it does not.
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [learnError, setLearnError] = useState<Record<string, string>>({});
  const reviewDialogRef = useDialogA11y(!!review, onDismissReview);

  useEffect(() => {
    if (!review) setAnswers({});
  }, [review]);

  if (queue.length === 0 && !review) {
    // Issue #33: remembered answers stay viewable/deletable even with no
    // application in flight. Fragment: renders null until answers load.
    // Layout fix (v0.3.5 scatter regression): this branch renders in place of
    // the whole panel inside .app (display:flex row) — a static-positioned
    // .remembered here became a flex child and flex-shrink squeezed the
    // 240px sidebar to ~88px, clipping "Analytics"/"Settings". Dock it
    // fixed-position like .apply-panel instead.
    return (
      <div className="apply-remembered-dock">
        <RememberedAnswers refreshKey={learnedRefreshKey} />
      </div>
    );
  }

  if (!open) {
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
    <div className="apply-panel">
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
          {onCollapse && (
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
              {/* Issue #155: fit% chip — the ordering rationale at a glance.
                  Unscored rows (null) show nothing rather than a fake 0%. */}
              {typeof row.fit_percent === 'number' && (
                <span className="apply-fit-chip" title="Fit score vs your profile">
                  {row.fit_percent}%
                </span>
              )}
              {row.title}
            </span>
            <span className="apply-company">{row.company}</span>
            <span className={`apply-state state-${row.state}`}>
              {STATE_LABEL[row.state]}
              {row.state === 'failed' && row.error ? ` — ${row.error}` : ''}
            </span>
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
            {/* Issue #155: manual override — pin runs this job first, over fit order. */}
            {onTogglePinned && row.state === 'queued' && !row.excluded && (
              <button
                className={`apply-pin ${row.pinned ? 'pinned' : ''}`}
                onClick={() => onTogglePinned(row.job_id, !row.pinned)}
                title={row.pinned ? 'Unpin — return to fit order' : 'Pin — apply to this job first'}
              >
                {row.pinned ? 'Unpin' : 'Pin'}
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
                onClick={() => onRetry(row.job_id)}
                title="Retry this application"
              >
                Retry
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

      {review && (
        <div
          className="apply-review"
          role="dialog"
          aria-modal="false"
          aria-label="Review before submit"
          ref={reviewDialogRef}
        >
          <h4>Review before submit</h4>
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

      <RememberedAnswers refreshKey={learnedRefreshKey * 1000 + queue.length + reviewCount(review)} />
    </div>
  );
}

function reviewCount(review: ReviewPayloadView | null): number {
  return review ? review.fields.length : 0;
}

interface LearnedRowView {
  id: number;
  question: string;
  answer: string;
  created_at: string;
}

/**
 * Remembered answers (issue #33 features-10): view + delete of the learning
 * loop's saved Q&A, so a mis-saved answer can be corrected without deleting
 * learned.db by hand. Compact, collapsed by default.
 */
export function RememberedAnswers({ refreshKey }: { refreshKey: number }): React.ReactElement | null {
  const [rows, setRows] = useState<LearnedRowView[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // Optional chain: tests render this component without the fake jobly API.
    window.jobly?.listLearnedAnswers?.().then((r) => setRows(r as LearnedRowView[]));
  }, [refreshKey]);

  if (rows.length === 0) return null;

  return (
    <div className="remembered">
      <button
        className="remembered-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        Remembered answers ({rows.length}) {open ? '▾' : '▸'}
      </button>
      {open && (
        <ul className="remembered-list">
          {rows.map((r) => (
            <li key={r.id} className="remembered-row">
              <span className="remembered-question" title={r.question}>
                {r.question.length > 80 ? r.question.slice(0, 80) + '…' : r.question}
              </span>
              <span className="remembered-answer" title={r.answer}>
                {r.answer.length > 60 ? r.answer.slice(0, 60) + '…' : r.answer}
              </span>
              <button
                className="remembered-delete"
                onClick={() =>
                  window.jobly.deleteLearnedAnswer(r.id).then(() =>
                    window.jobly.listLearnedAnswers().then((next) =>
                      setRows(next as LearnedRowView[])
                    )
                  )
                }
                title="Delete this remembered answer"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
