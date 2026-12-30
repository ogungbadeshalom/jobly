import React, { useEffect, useState } from 'react';
import { useDialogA11y } from './dialog-a11y';
import { groupQueue, QueueSection, pageCount, clampPage, pageWindow } from './apply-groups';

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
  state: 'queued' | 'filling' | 'awaiting-review' | 'submitted' | 'interview' | 'failed' | 'cancelled' | 'unknown-submit';
  /** Issue #154: preview of the matched interview email (state=interview). */
  interview_preview?: string;
  error: string;
  /** Approve-inverted queue: 1 = user said "don't apply" (skipped by the agent). */
  excluded?: number;
  /** Issue #155: fit score (0-100) from the deterministic ranker; null when
   * unscored. Shown as a small fit% chip so the best-first ordering is
   * visible. */
  fitScore?: number | null;
  /** Issue #423: server cross-encoder fit (0-1), the ordering fallback when
   * fitScore is null. Not displayed — the queue panel shows the local chip. */
  ceFitScore?: number | null;
}

export interface ReviewFieldView {
  key: string;
  label: string;
  value: string;
  /** Issue #506: where this answer came from — the card shows the source
   * (saved answers / answer library / AI-drafted). Absent for profile fills. */
  source?: 'profile' | 'store' | 'library' | 'ai-drafted';
}

export interface ReviewPayloadView {
  jobId: string;
  fields: ReviewFieldView[];
  /** Issue #432: `options` carries a choice-group question's option values
   * (Ashby radio screening) — shown WITH the question, never as questions. */
  unmapped: { id: string; label: string; options?: string[] }[];
  screenshot: string | null;
  /** Issue #187: required fields the agent had no answer for, as labels. */
  unansweredRequired?: string[];
  /** Issue #157: memory-derived company context, null when nothing stored. */
  companyContext?: string | null;
  /** Issue #431: the page (URL + title) the scraped form came from — shown
   * at the review gate so a wrong-form fill is obvious to the operator. */
  formTarget?: { url: string; title: string };
  /** r42 resume tailoring: what attaches and why — the tailored document
   * (the owner approves what goes out) or the fallback note (the original
   * attaches when tailoring fails). */
  tailoredResume?: { mode: 'tailored' | 'original'; note?: string };
  /** Issue #506: AI-drafted answers, already filled on the form — shown
   * pre-filled for after-the-fact review; the owner's edit wins and updates
   * the library. */
  drafted?: { id: string; label: string; value: string; options?: string[]; evidence: string[]; aiInferred?: boolean }[];
}

/** Actify replication §1.4-1: last run's counts recovered from the durable
 * JSONL ledger (main) — shown in the panel header so a reload keeps the
 * previous run's narrative even though queue rows were swept. */
export interface RunOutcomeCountsView {
  submitted: number;
  failed: number;
  skipped: number;
  cancelled: number;
  /** r20d/#458: corrected false-positive submissions — never counted as
   * submitted (the newest-wins ledger reversal). */
  corrected: number;
}

interface Props {
  queue: ApplicationRowView[];
  /** Recovered last-run counts; null when no run has ever been recorded. */
  lastRunOutcomes?: RunOutcomeCountsView | null;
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
  /** Issue #282 D6: set when the last apply:review payload was malformed —
   * an inline error state replaces the review dialog; the app stays alive. */
  reviewError?: string | null;
  /** True while a submit IPC is in flight — disables the Submit button (issue #23, bugs-7). */
  submitting?: boolean;
  /** Set when the submit IPC failed — shown as a visible error in the dialog (issue #32, ux-3).
   * Also carries cancel errors (lens fix): a failed "don't apply" must be visible, not swallowed. */
  submitError?: string | null;
  /** Submit the reviewed application. The second arg carries the answers the
   * user typed for this review's unmapped questions — they are filled into
   * the live form before clicking submit (issue #32, features-6). */
  onSubmit: (jobId: string, answers: Record<string, string>) => void;
  /** "Don't apply": cancel without submitting (issue #32, ux-1). */
  onCancel?: (jobId: string) => void;
  /** PR-C: verify/resolve an unknown-submit row (auto-verify or explicit outcome). */
  onVerify?: (jobId: string, outcome?: 'submitted' | 'not-applied') => void;
  onRetry: (jobId: string) => void;
  /** Issue #188: remove a failed/cancelled row from the queue entirely. */
  onRemove?: (jobId: string) => void;
  /** Issue #457: correct a submitted row — owner-confirmed by reason; the
   * audit trail records the claim + the correction and the listing becomes
   * re-queueable. Resolves {ok, error} so the strip can show failures. */
  onCorrect?: (jobId: string, reason: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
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
  /** Issue #263: rows per page in the tab variant's sections (default 20). */
  pageSize?: number;
  /** Issue #263: the user picked a different page size (App persists it). */
  onPageSizeChange?: (size: number) => void;
}

export const STATE_LABEL: Record<ApplicationRowView['state'], string> = {
  queued: 'Queued',
  filling: 'Filling…',
  'awaiting-review': 'Awaiting your review',
  submitted: 'Submitted ✓',
  interview: 'Interview 🎯',
  failed: 'Failed',
  cancelled: "Won't apply",
  'unknown-submit': 'Outcome unknown — verify manually',
  skipped: 'Skipped'
};

/** v0.4.1 redesign: rows shown per section before pagination kicks in.
 * Issue #263: the page size is user-configurable (header select), 20 default. */
const SECTION_PAGE_SIZE = 20;
/** Issue #263: allowed page sizes for the "Rows per page" select. */
export const PAGE_SIZE_OPTIONS = [20, 25, 50, 100];

/**
 * Application progress + review-before-submit panel (slice #5, Linear-clean
 * tokens matching JobsModal: #08090a canvas, #6e79f4 accent, mono numbers).
 */
export function ApplyPanel({
  queue,
  lastRunOutcomes,
  open = true,
  onCollapse,
  onExpand,
  variant = 'floating',
  review,
  reviewError,
  submitting,
  submitError,
  onSubmit,
  onCancel,
  onVerify,
  onRetry,
  onRemove,
  onCorrect,
  onToggleExcluded,
  onLearn,
  onDismissReview,
  onGetJobLog,
  onJobLogEntry,
  pageSize = SECTION_PAGE_SIZE,
  onPageSizeChange
}: Props): React.ReactElement | null {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // r38 #479 (CRITICAL): the typed answers are PER-ROW state — this panel
  // stays mounted across jobs (the tab-view contract), so a previous job's
  // typed answers must never ride into the next job's Approve (r38: job 1's
  // choice answers leaked into job 2's form). Reset on every new review
  // payload; the remembered library (`saved`) legitimately carries over.
  const reviewedJobId = review?.jobId ?? null;
  useEffect(() => {
    // Issue #506: AI-drafted answers PRE-FILL their inputs — the owner
    // reviews/edits after the fact; the draft (or the owner's edit) rides
    // the submit and wins over the page fill.
    setAnswers(Object.fromEntries((review?.drafted ?? []).map((d) => [d.id, d.value])));
  }, [reviewedJobId]);
  // Issue #32 (ux-4): optimistic confirmation once a Remember save succeeds,
  // and a per-question error when it does not.
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [learnError, setLearnError] = useState<Record<string, string>>({});
  // v0.4.1 redesign: per-section collapse. Collapsed state is user-owned
  // (survives live queue updates); sections default from collapsedByDefault.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // Issue #263: per-section current page (1-based). Kept across collapse/
  // expand, live queue updates and tab switches (the tab view stays mounted);
  // clamped to the section's real page count at render so a shrinking queue
  // never leaves a blank page.
  const [pagesBy, setPagesBy] = useState<Record<string, number>>({});
  const reviewDialogRef = useDialogA11y(!!review, onDismissReview);
  // Feature 5: per-job log dialog — backfilled on open, streamed live.
  const [logJobId, setLogJobId] = useState<string | null>(null);
  const [jobLog, setJobLog] = useState<JobLogEntryView[]>([]);
  const logDialogRef = useDialogA11y(!!logJobId, () => setLogJobId(null));
  // Issue #241: case-insensitive filter box for the job log dialog; applies
  // at render time so live-streamed entries are filtered as they arrive.
  const [logFilter, setLogFilter] = useState('');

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
    setLogFilter('');
    setLogJobId(jobId);
  };

  // Issue #241: export the log as a .txt file via a blob download.
  const exportJobLog = () => {
    if (jobLog.length === 0) return;
    const lines = jobLog.map((e) => `[${new Date(e.ts).toISOString()}] (${e.kind}) ${e.message}`);
    const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `job-log-${logJobId ?? 'log'}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!review) setAnswers({});
  }, [review]);

  const isTab = variant === 'tab';
  if (!open && !isTab) {    // Collapsed: only a slim expand affordance stays visible. The panel also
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
  if (queue.length === 0 && !review && !reviewError && !isTab) {
    return null;
  }

  // C-Hybrid flow step 7: the panel is a read-only ledger — runs start from
  // chat. The #244 dead-end explainer survives as a ledger hint: when every
  // queued row is excluded, say the way out (re-include) in ledger vocabulary.
  const allExcluded =
    queue.length > 0 && !queue.some((r) => r.state === 'queued' && !r.excluded) &&
    queue.some((r) => r.excluded);

  const learn = async (q: { id: string; label: string }) => {
    const answer = answers[q.id];
    if (!answer) return;
    try {
      await onLearn(q.label, answer);
      setSaved((prev) => ({ ...prev, [q.id]: true }));
      setLearnError((prev) => ({ ...prev, [q.id]: '' }));
      // r44 (#463): KEEP the answer in `answers` — clearing it here emptied
      // the submit payload (the live round measured: 8 Remembered answers →
      // "needs-human: required field(s) … have no answer" on exactly those
      // fields). The input keeps showing the value; the Saved ✓ mark and the
      // disabled Remember button communicate that the save took effect.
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
        {/* Actify replication §1.4-1: recovered last-run counts from the
            durable ledger — visible even after the queue rows were swept. */}
        {lastRunOutcomes && (
          <div className="apply-last-run" data-testid="apply-last-run">
            Last run:{' '}
            {lastRunOutcomes.submitted > 0 && <span>{lastRunOutcomes.submitted} submitted</span>}
            {lastRunOutcomes.failed > 0 && <span>{lastRunOutcomes.failed} failed</span>}
            {lastRunOutcomes.skipped > 0 && <span>{lastRunOutcomes.skipped} skipped</span>}
            {lastRunOutcomes.cancelled > 0 && <span>{lastRunOutcomes.cancelled} cancelled</span>}
            {lastRunOutcomes.submitted + lastRunOutcomes.failed + lastRunOutcomes.skipped + lastRunOutcomes.cancelled === 0 && (
              <span>no outcomes recorded</span>
            )}
          </div>
        )}
        <div className="apply-head-actions">
          {/* Issue #263: page size for the tab variant's numbered pagination.
              Only when the caller persists it (App wires the preference). */}
          {isTab && onPageSizeChange && (
            <label className="apply-page-size">
              Rows per page{' '}
              <select
                aria-label="Rows per page"
                value={PAGE_SIZE_OPTIONS.includes(pageSize) ? pageSize : PAGE_SIZE_OPTIONS[0]}
                onChange={(e) => onPageSizeChange(Number(e.target.value))}
              >
                {PAGE_SIZE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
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
        </div>
      </div>
      {allExcluded && (
        <p className="apply-start-hint" id="apply-start-hint" data-testid="apply-start-hint">
          Every queued job is marked "Don't apply" — re-include some jobs to apply to them.
        </p>
      )}
      <ul className="apply-queue">
        {isTab
          ? groupQueue(queue).map((section) => (
              <QueueSectionView
                key={section.key}
                section={section}
                collapsed={collapsed[section.key] ?? section.collapsedByDefault}
                onToggle={() =>
                  setCollapsed((prev) => ({ ...prev, [section.key]: !(prev[section.key] ?? section.collapsedByDefault) }))
                }
                page={pagesBy[section.key] ?? 1}
                onPageChange={(p) => setPagesBy((prev) => ({ ...prev, [section.key]: p }))}
                pageSize={pageSize}
                onToggleExcluded={onToggleExcluded}
                onRetry={onRetry}
                onRemove={onRemove}
                onCancel={onCancel}
                onViewLog={onGetJobLog ? openJobLog : undefined}
                onVerify={onVerify}
                onCorrect={onCorrect}
              />
            ))
          : queue.map((row) => (
              <ApplyRow
                key={row.job_id}
                row={row}
                {...{ onToggleExcluded, onRetry, onRemove, onCancel, onVerify, onViewLog: onGetJobLog ? openJobLog : undefined, onCorrect }}
              />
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
            <div className="jobs-list job-log-list">
              {/* Issue #241: case-insensitive filter box + Export log button. */}
              <div className="job-log-toolbar">
                <input
                  type="text"
                  className="job-log-filter"
                  aria-label="Filter log"
                  placeholder="Filter log…"
                  value={logFilter}
                  onChange={(e) => setLogFilter(e.target.value)}
                />
                <button
                  className="job-log-export"
                  onClick={exportJobLog}
                  disabled={jobLog.length === 0}
                  aria-label="Export log"
                >
                  Export log
                </button>
              </div>
              {jobLog.length === 0 && (
                <div className="jobs-empty">No activity recorded for this job yet.</div>
              )}
              {jobLog
                .filter((entry) =>
                  logFilter.trim() === ''
                    ? true
                    : entry.message.toLowerCase().includes(logFilter.trim().toLowerCase())
                )
                .map((entry, i) => (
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

      {/* Issue #282 D6: a malformed apply:review payload lands here — an
          inline error instead of a throw (which unmounted the whole app). */}
      {reviewError && !review && (
        <div
          className="apply-review apply-review-error"
          role="alert"
          data-testid="review-error"
        >
          <h4>Review unavailable</h4>
          <p>{reviewError}</p>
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
          {review.formTarget && (
            <p className="apply-form-target" data-testid="form-target">
              Form on: {review.formTarget.title} — {review.formTarget.url}
            </p>
          )}
          {review.tailoredResume && (
            <p
              className="apply-tailored-note"
              data-testid="tailored-resume-note"
              style={{ color: review.tailoredResume.mode === 'tailored' ? 'var(--success)' : 'var(--warning)' }}
            >
              {review.tailoredResume.mode === 'tailored'
                ? '📎 Tailored resume attached — ' + (review.tailoredResume.note ?? 'tailored for this application.')
                : '⚠ ' + (review.tailoredResume.note ?? 'The original resume attaches.')}
            </p>
          )}
          <table className="apply-fields">
            <tbody>
              {review.fields.map((f) => (
                <tr key={f.key}>
                  <td className="apply-field-label">{f.label}</td>
                  <td className="apply-field-value">
                    {f.value}
                    {f.source && f.source !== 'profile' && (
                      <span
                        className={`apply-source-chip source-${f.source}`}
                        data-testid={`field-source-${f.key}`}
                      >
                        {f.source === 'store'
                          ? 'from your saved answers'
                          : f.source === 'library'
                            ? 'from your answer library'
                            : 'AI-drafted'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {/* Issue #506: AI-drafted answers for after-the-fact review —
              pre-filled, editable; the owner's edit wins and can be saved
              over the library entry with Remember. */}
          {review.drafted && review.drafted.length > 0 && (
            <div className="apply-drafted">
              <p>AI-drafted answers — review and edit before submitting:</p>
              {review.drafted.map((d) => (
                <div key={d.id} className="apply-question apply-drafted-question" data-testid={`drafted-${d.id}`}>
                  <label>{d.label}</label>
                  {d.options && d.options.length > 0 && (
                    <span
                      className="apply-question-options"
                      data-testid={`draft-options-${d.id}`}
                    >
                      {d.options.join(' / ')}
                    </span>
                  )}
                  {d.aiInferred ? (
                    <span className="apply-source-chip source-ai-inferred" data-testid={`draft-ai-inferred-${d.id}`}>
                      AI-inferred from your resume — not saved to your library
                    </span>
                  ) : (
                    <span className="apply-source-chip source-ai-drafted" data-testid={`draft-source-${d.id}`}>
                      AI-drafted
                    </span>
                  )}
                  {d.evidence.length > 0 && (
                    <span className="apply-draft-evidence" data-testid={`draft-evidence-${d.id}`}>
                      evidence: {d.evidence.join('; ')}
                    </span>
                  )}
                  <input
                    value={answers[d.id] ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      setAnswers((prev) => ({ ...prev, [d.id]: v }));
                      if (v) {
                        setSaved((prev) => ({ ...prev, [d.id]: false }));
                        setLearnError((prev) => ({ ...prev, [d.id]: '' }));
                      }
                    }}
                    placeholder={
                      saved[d.id] ? 'Saved ✓ — your answer will be applied' : 'AI-drafted — edit if needed'
                    }
                  />
                  <button
                    className="apply-learn"
                    disabled={!answers[d.id] || saved[d.id]}
                    onClick={() => void learn(d)}
                  >
                    Remember
                  </button>
                  {saved[d.id] && (
                    <span className="apply-saved" role="status">
                      Saved ✓
                    </span>
                  )}
                  {learnError[d.id] && (
                    <span className="apply-learn-error" role="alert">
                      {learnError[d.id]}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}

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
                  {/* Audit #516: label ↔ input association (htmlFor/id) so the
                      label is clickable and announced with the field. */}
                  <label htmlFor={`review-q-${q.id}`}>{q.label}</label>
                  {/* Issue #432: a choice-group question shows its option
                      values with the question — the reviewer sees the real
                      choices instead of option values posing as questions. */}
                  {q.options && q.options.length > 0 && (
                    <span
                      className="apply-question-options"
                      data-testid={`question-options-${q.id}`}
                    >
                      {q.options.join(' / ')}
                    </span>
                  )}
                  <input
                    id={`review-q-${q.id}`}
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

interface RowActionProps {
  onToggleExcluded?: (jobId: string, excluded: boolean) => void;
  onRetry: (jobId: string) => void;
  onRemove?: (jobId: string) => void;
  onCancel?: (jobId: string) => void;
  /** PR-C: verify/resolve an unknown-submit row. Second arg = explicit user
   * outcome ('submitted' | 'not-applied'); omitted = auto-verify. */
  onVerify?: (jobId: string, outcome?: 'submitted' | 'not-applied') => void;
  /** Feature 5: open the per-job log dialog for a row (ApplyPanel-scoped). */
  onViewLog?: (jobId: string) => void;
  /** Issue #457: correct a submitted row (owner-confirmed by reason). */
  onCorrect?: (jobId: string, reason: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
}

/** One queue row. Floating variant keeps the stacked layout; `compact` is the
 * v0.4.1 tab layout: title + company on line one, status chip + actions
 * inline, error/interview preview as subtext under the row. */
function ApplyRow({
  row,
  compact,
  onToggleExcluded,
  onRetry,
  onRemove,
  onCancel,
  onVerify,
  onViewLog,
  onCorrect
}: RowActionProps & { row: ApplicationRowView; compact?: boolean }): React.ReactElement {
  // Issue #457: the submitted-row correction strip (reason + confirm).
  const [correcting, setCorrecting] = useState(false);
  const [correctReason, setCorrectReason] = useState('');
  const [correctBusy, setCorrectBusy] = useState(false);
  const [correctError, setCorrectError] = useState('');
  const submitCorrection = async () => {
    if (!onCorrect || !correctReason.trim() || correctBusy) return;
    setCorrectBusy(true);
    try {
      const res = await onCorrect(row.job_id, correctReason);
      if (res && !res.ok) {
        setCorrectError(res.error ?? 'correction failed');
      } else {
        setCorrecting(false);
        setCorrectReason('');
        setCorrectError('');
      }
    } finally {
      setCorrectBusy(false);
    }
  };
  return (
    <li className={`apply-row state-${row.state}${compact ? ' compact' : ''}`}>
      <span className="apply-row-main">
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
        <span className="apply-row-actions">
          {/* Feature 5 (Actify replication): read-only evidence of what the
              agent did on this job. */}
          {onViewLog && (
            <button
              className="apply-view-log"
              data-testid={`view-log-${row.job_id}`}
              onClick={() => onViewLog(row.job_id)}
              title="Show what the agent did on this application"
            >
              View log
            </button>
          )}
          {/* Approve-inverted queue: every fetched job is queued by default;
              the user's only action is to EXCLUDE jobs they don't want. */}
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
              {/* Issue #242: chip wording matches the chat/guide vocabulary
                  ("Don't apply"), not internal jargon ("Excluded"). */}
              <span className="apply-state state-excluded">Don&apos;t apply</span>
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
          {/* PR-C: UNKNOWN_SUBMIT — never auto-retried. The user verifies:
              auto-check (page + inbox), or an explicit outcome. */}
          {row.state === 'unknown-submit' && onVerify && (
            <>
              <button
                className="apply-verify"
                data-testid={`verify-${row.job_id}`}
                onClick={() => onVerify(row.job_id)}
                title="Check the application page and your inbox for a confirmation"
              >
                Verify
              </button>
              <button
                className="apply-resolve-submitted"
                data-testid={`resolve-submitted-${row.job_id}`}
                onClick={() => onVerify(row.job_id, 'submitted')}
                title="I applied manually / it's confirmed"
              >
                I applied manually
              </button>
              <button
                className="apply-resolve-not-applied"
                data-testid={`resolve-not-applied-${row.job_id}`}
                onClick={() => onVerify(row.job_id, 'not-applied')}
                title="It did not go through"
              >
                Didn&apos;t go through
              </button>
            </>
          )}
          {/* Issue #188: dead failed/cancelled rows used to clog the queue
              forever. Remove deletes the row entirely (terminal states only).
              r42: captcha-skipped rows are terminal too — removable. */}
          {(row.state === 'failed' || row.state === 'cancelled' || row.state === 'skipped') && onRemove && (
            <button
              className="apply-remove"
              data-testid={`remove-${row.job_id}`}
              onClick={() => onRemove(row.job_id)}
              title="Remove this application from the queue"
            >
              Remove
            </button>
          )}
          {/* Issue #457: a submitted row (including false positives) is
              correctable — owner-confirmed by reason, the audit trail records
              the claim + the correction, and the listing becomes
              re-queueable. */}
          {row.state === 'submitted' && onCorrect && (
            <button
              className="apply-correct"
              data-testid={`correct-${row.job_id}`}
              onClick={() => setCorrecting((v) => !v)}
              title="Correct this record — mark it not-submitted and remove it (the reason is recorded in the audit trail)"
            >
              Correct record…
            </button>
          )}
          {/* v12 D3: a hung fill (auth wall, dead page) must be stoppable
              from the UI — cancel from `filling`, same IPC as review cancel. */}
          {row.state === 'filling' && onCancel && (
            <button
              className="apply-cancel-row"
              data-testid={`cancel-row-${row.job_id}`}
              onClick={() => onCancel(row.job_id)}
              title="Stop filling this application"
            >
              Cancel
            </button>
          )}
        </span>
        <span className={`apply-state state-${row.state}`}>{STATE_LABEL[row.state]}</span>
      </span>
      {/* Issue #457: the correction strip — reason + confirm, shown inline
          under the submitted row. The reason is mandatory (the audit trail
          records it beside the original claim). */}
      {row.state === 'submitted' && correcting && onCorrect && (
        <span className="apply-correct-strip" data-testid={`correct-strip-${row.job_id}`}>
          <input
            className="apply-correct-reason"
            data-testid={`correct-reason-${row.job_id}`}
            aria-label="Correction reason"
            placeholder="Why is this record being corrected?"
            value={correctReason}
            onChange={(e) => setCorrectReason(e.target.value)}
          />
          <button
            className="apply-correct-confirm"
            data-testid={`correct-confirm-${row.job_id}`}
            disabled={!correctReason.trim() || correctBusy}
            onClick={() => void submitCorrection()}
          >
            {correctBusy ? 'Correcting…' : 'Confirm — not submitted'}
          </button>
          <button
            className="apply-correct-cancel"
            data-testid={`correct-cancel-${row.job_id}`}
            onClick={() => {
              setCorrecting(false);
              setCorrectReason('');
              setCorrectError('');
            }}
          >
            Cancel
          </button>
          {correctError && (
            <span className="apply-correct-error" data-testid={`correct-error-${row.job_id}`} role="alert">
              {correctError}
            </span>
          )}
        </span>
      )}
      {/* Subtext (issue #154 interview preview; failure reason text arrives
          in v0.4.1 typed-reasons) — always the second visual line, never a
          floating node. */}
      {row.state === 'interview' && row.interview_preview && (
        <span className={compact ? 'apply-row-subtext' : 'apply-interview-preview'} title={row.interview_preview}>
          {row.interview_preview}
        </span>
      )}
      {(row.state === 'failed' || row.state === 'skipped') && row.error && (
        <span className={compact ? 'apply-row-subtext apply-row-subtext-error' : 'apply-state state-failed'}>
          {row.error}
        </span>
      )}
      {/* Issue #295: a queued row with a transient note (retry refused while
          another application is in flight) shows WHY it isn't moving yet. */}
      {row.state === 'queued' && row.error && (
        <span className="apply-row-subtext">{row.error}</span>
      )}
      {/* PR-C: the unknown-submit row shows its resolution note. */}
      {row.state === 'unknown-submit' && row.error && (
        <span className="apply-row-subtext">{row.error}</span>
      )}
    </li>
  );
}

/** Collapsible section with a count header and numbered pagination
 * (Page 1 … Page n, issue #263) for the tab variant. Empty sections render
 * nothing. */
function QueueSectionView({
  section,
  collapsed,
  onToggle,
  page,
  onPageChange,
  pageSize,
  onToggleExcluded,
  onRetry,
  onRemove,
  onCancel,
  onVerify,
  onViewLog,
  onCorrect
}: {
  section: QueueSection;
  collapsed: boolean;
  onToggle: () => void;
  page: number;
  onPageChange: (page: number) => void;
  pageSize: number;
} & RowActionProps): React.ReactElement | null {
  if (section.rows.length === 0) return null;
  const pages = pageCount(section.rows.length, pageSize);
  const current = clampPage(page, section.rows.length, pageSize);
  const visible = collapsed
    ? []
    : section.rows.slice((current - 1) * pageSize, current * pageSize);
  const window_ = pageWindow(pages, current);
  return (
    <>
      <li className="apply-section" data-section={section.key}>
        <button
          className="apply-section-head"
          data-testid={`section-${section.key}`}
          aria-expanded={!collapsed}
          onClick={onToggle}
        >
          <span className="apply-section-caret" aria-hidden="true">
            {collapsed ? '▸' : '▾'}
          </span>
          <span className="apply-section-label">{section.label}</span>
          <span className="apply-section-count">{section.rows.length}</span>
        </button>
      </li>
      {visible.map((row) => (
        <ApplyRow
          key={row.job_id}
          row={row}
          compact
          onToggleExcluded={onToggleExcluded}
          onRetry={onRetry}
          onRemove={onRemove}
          onCancel={onCancel}
          onVerify={onVerify}
          onViewLog={onViewLog}
          onCorrect={onCorrect}
        />
      ))}
      {!collapsed && pages > 1 && (
        <li className="apply-pagination-wrap">
          <nav className="apply-pagination" aria-label={`Pagination for ${section.label}`}>
            <button
              className="apply-page-prev"
              disabled={current <= 1}
              aria-label="Previous page"
              title="Previous page"
              onClick={() => onPageChange(current - 1)}
            >
              ‹
            </button>
            {window_.map((item, i) =>
              item === 'gap' ? (
                <span key={`gap-${i}`} className="apply-page-gap" aria-hidden="true">
                  …
                </span>
              ) : (
                <button
                  key={item}
                  className={`apply-page-num${item === current ? ' current' : ''}`}
                  aria-label={`Page ${item}`}
                  aria-current={item === current ? 'page' : undefined}
                  disabled={item === current}
                  onClick={() => onPageChange(item)}
                >
                  {item}
                </button>
              )
            )}
            <button
              className="apply-page-next"
              disabled={current >= pages}
              aria-label="Next page"
              title="Next page"
              onClick={() => onPageChange(current + 1)}
            >
              ›
            </button>
          </nav>
        </li>
      )}
    </>
  );
}
