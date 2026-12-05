import React, { useEffect, useState } from 'react';

export interface ApplicationRowView {
  job_id: string;
  title: string;
  company: string;
  url: string;
  source: string;
  state: 'queued' | 'filling' | 'awaiting-review' | 'submitted' | 'failed';
  error: string;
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
  review: ReviewPayloadView | null;
  /** True while a submit IPC is in flight — disables the Submit button (issue #23, bugs-7). */
  submitting?: boolean;
  onStart: () => void;
  onSubmit: (jobId: string) => void;
  onRetry: (jobId: string) => void;
  onLearn: (question: string, answer: string) => void;
}

const STATE_LABEL: Record<ApplicationRowView['state'], string> = {
  queued: 'Queued',
  filling: 'Filling…',
  'awaiting-review': 'Awaiting your review',
  submitted: 'Submitted ✓',
  failed: 'Failed'
};

/**
 * Application progress + review-before-submit panel (slice #5, Linear-clean
 * tokens matching JobsModal: #08090a canvas, #6e79f4 accent, mono numbers).
 */
export function ApplyPanel({ queue, review, submitting, onStart, onSubmit, onRetry, onLearn }: Props): React.ReactElement | null {
  const [answers, setAnswers] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!review) setAnswers({});
  }, [review]);

  if (queue.length === 0 && !review) {
    // Issue #33: remembered answers stay viewable/deletable even with no
    // application in flight. Fragment: renders null until answers load.
    return <RememberedAnswers refreshKey={0} />;
  }

  const canStart = queue.some((r) => r.state === 'queued');

  return (
    <div className="apply-panel">
      <div className="apply-head">
        <h3>Applications</h3>
        <button className="apply-start" onClick={onStart} disabled={!canStart}>
          {canStart ? 'Start applying' : 'Nothing queued'}
        </button>
      </div>
      <ul className="apply-queue">
        {queue.map((row) => (
          <li key={row.job_id} className={`apply-row state-${row.state}`}>
            <span className="apply-title">{row.title}</span>
            <span className="apply-company">{row.company}</span>
            <span className={`apply-state state-${row.state}`}>
              {STATE_LABEL[row.state]}
              {row.state === 'failed' && row.error ? ` — ${row.error}` : ''}
            </span>
            {row.state === 'failed' && (
              <button
                className="apply-retry"
                onClick={() => onRetry(row.job_id)}
                title="Retry this application"
              >
                Retry
              </button>
            )}
          </li>
        ))}
      </ul>

      {review && (
        <div className="apply-review" role="dialog" aria-label="Review before submit">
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
              <p>I couldn&apos;t answer these — your answers will be remembered:</p>
              {review.unmapped.map((q) => (
                <div key={q.id} className="apply-question">
                  <label>{q.label}</label>
                  <input
                    value={answers[q.id] ?? ''}
                    onChange={(e) =>
                      setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                    }
                    placeholder="Your answer…"
                  />
                  <button
                    className="apply-learn"
                    disabled={!answers[q.id]}
                    onClick={() => onLearn(q.label, answers[q.id])}
                  >
                    Remember
                  </button>
                </div>
              ))}
            </div>
          )}

          {review.screenshot && (
            <img className="apply-screenshot" src={review.screenshot} alt="Filled application form" />
          )}

          <div className="apply-review-actions">
            <button
              className="apply-submit"
              disabled={submitting}
              onClick={() => onSubmit(review.jobId)}
            >
              {submitting ? 'Submitting…' : 'Submit application'}
            </button>
          </div>
        </div>
      )}

      <RememberedAnswers refreshKey={queue.length + reviewCount(review)} />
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
