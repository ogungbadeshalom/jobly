import React, { useEffect } from 'react';
import { useDialogA11y } from './dialog-a11y';
import { ApplicationRowView, STATE_LABEL } from './ApplyPanel';

export interface FitInfo {
  score: number;
  matchedKeywords: string[];
  reasons: string[];
}

export interface Job {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  description: string;
  fit: FitInfo | null;
}

/**
 * Issue #273 calibration UX (user directive): score labels are encouraging,
 * never a rejection. Bands: ≥75 "Strong match", ≥55 "Good match", else
 * "Worth a look" — every label invites triage; none closes a door. The
 * score itself stays visible as the number; it sorts, it never filters.
 */
export function matchLabel(score: number): string {
  const s = typeof score === 'number' && Number.isFinite(score) ? score : 0;
  if (s >= 75) return 'Strong match';
  if (s >= 55) return 'Good match';
  return 'Worth a look';
}

/**
 * Issue #558 slice 1: human age for the "stale feed" badge. 900 → "15 min",
 * 3600 → "1 h", 7200 → "2 h"; under a minute reads "<1 min". Null/invalid → null.
 */
export function staleAgeLabel(cachedAgeS: number | null | undefined): string | null {
  const s = typeof cachedAgeS === 'number' && Number.isFinite(cachedAgeS) ? cachedAgeS : null;
  if (s === null || s < 0) return null;
  if (s < 60) return '<1 min';
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const hours = Math.floor(s / 3600);
  const mins = Math.round((s % 3600) / 60);
  return mins > 0 ? `${hours} h ${mins} min` : `${hours} h`;
}

/**
 * Issue #558 §2: the no-score ranking notice. When the feed came back with NO
 * server cross-encoder scores (serverScored === false), the modal must say so
 * — never silently present unranked results as ranked:
 *  - rows locally scored (a resume is on file) → "ranked locally … your
 *    resume fit";
 *  - no local fit either → "Unranked … feed order".
 * A scored feed (true) or a legacy payload without the flag (undefined) shows
 * nothing.
 */
export function rankingNotice(
  serverScored: boolean | undefined,
  jobs: Array<{ fit?: { score?: unknown } | null }>
): string | null {
  if (serverScored !== false) return null;
  const locallyRanked = Array.isArray(jobs) && jobs.some((j) => {
    const f = j?.fit;
    return !!f && typeof f === 'object' && typeof f.score === 'number';
  });
  return locallyRanked
    ? 'Ranking: local — the feed sent no fit scores; jobs are ranked locally by your resume fit.'
    : 'Unranked — the feed sent no fit scores and no resume is on file, so jobs are in feed order.';
}

interface Props {
  open: boolean;
  jobs: Job[];
  busy: boolean;
  searchError?: string | null;
  /** Issue #234: keywords kept from the failed search, shown on the error
   * state so the chat's "I kept your keywords" points at visible state. */
  searchKeywords?: string[];
  /** Apply-queue rows matching these jobs (approve-inverted queue) — each
   * result is queued by default; the row shows Queued / Excluded status. */
  queue: ApplicationRowView[];
  /** Issue #273: true when this result set came from the fresh-match sweep
   * (shows the "new matches" banner; same present-only semantics). */
  freshSweep?: boolean;
  /** Issue #375: chat-initiated search — display-only until the user
   * confirms; shows the "nothing queued" banner instead of queue status. */
  chatInitiated?: boolean;
  /** Fresh sweep: jobs skipped because earlier sweeps already showed them. */
  seenSkipped?: number;
  /**
   * Issue #558 slice 1: the feed served a CACHED snapshot during an outage
   * (response stale:true + cached_age_s). The modal must badge it — stale
   * results are never presented as live.
   */
  stale?: boolean;
  cachedAgeS?: number | null;
  /**
   * Issue #558 §2: false when the feed came back with NO server cross-encoder
   * scores — the modal says the rows are ranked locally (or unranked), never
   * silently presenting unranked results as ranked. Absent/true → no notice.
   */
  serverScored?: boolean;
  onClose: () => void;
  /** Toggle the "don't apply" exclusion flag (same model as ApplyPanel). */
  onToggleExcluded?: (jobId: string, excluded: boolean) => void;
  onRetry?: () => void;
}

/**
 * Jobs review modal — Direction A ("Linear-clean") tokens:
 * near-black #08090a canvas, purple #6e79f4 accent, JetBrains Mono numbers.
 * V14-1: no checkboxes / "Approve selected" — search results are queued by
 * default; each row shows Queued / Excluded with the same Don't-apply /
 * Re-include toggle used in ApplyPanel.
 */
export function JobsModal({ open, jobs, busy, searchError, searchKeywords, queue, freshSweep, chatInitiated, seenSkipped, stale, cachedAgeS, serverScored, onClose, onToggleExcluded, onRetry }: Props): React.ReactElement | null {
  const dialogRef = useDialogA11y(open, onClose);

  if (!open) return null;

  const queueFor = (jobId: string): ApplicationRowView | undefined =>
    queue.find((r) => r.job_id === jobId);
  // Issue #313: count only rows the agent will actually pick up — a cancelled
  // (stopped) or excluded row is not queued work.
  const queuedCount = queue.filter(
    (r) => (r.state ?? 'queued') === 'queued' && !r.excluded
  ).length;

  return (
    <div className="jobs-overlay" role="dialog" aria-modal="true" aria-label="Jobs found for you" ref={dialogRef}>
      <div className="jobs-modal">
        <header className="jobs-header">
          <h2>Jobs found for you</h2>
          <button className="jobs-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {freshSweep && !busy && !searchError && (
          <div className="jobs-fresh-banner" role="status">
            <strong>{jobs.length} new match{jobs.length === 1 ? '' : 'es'} for your resume</strong>
            {typeof seenSkipped === 'number' && seenSkipped > 0 && (
              <span> · {seenSkipped} already shown</span>
            )}
            <span className="jobs-fresh-note"> — nothing queued; tell me which ones you like</span>
          </div>
        )}
        {chatInitiated && !freshSweep && !busy && !searchError && (
          <div className="jobs-fresh-banner" role="status">
            <strong>Nothing queued yet</strong>
            <span className="jobs-fresh-note">
              {' '}— review these results, then say "apply to the best ones" in chat to build a plan for your confirmation
            </span>
          </div>
        )}
        {/* Issue #558 slice 1: the feed served a cached snapshot during an
            outage — badge it visibly; stale results are never presented as
            live. Shown even alongside an error state (a stale snapshot is
            exactly what the user must know about). */}
        {stale === true && !busy && (
          <div className="jobs-stale-badge" role="status">
            <strong>⚠️ Stale feed</strong>
            <span>
              {cachedAgeS != null
                ? ` — showing a cached snapshot (${staleAgeLabel(cachedAgeS) ?? 'cached'} old) because the live feed is unreachable`
                : ' — showing a cached snapshot because the live feed is unreachable'}
            </span>
          </div>
        )}
        {/* Issue #558 §2: the feed returned NO server fit scores — say how
            these rows were ranked (locally, or not at all). Orthogonal to the
            stale badge; both can show. */}
        {rankingNotice(serverScored, jobs) && !busy && (
          <div className="jobs-ranking-badge" role="status" data-testid="jobs-ranking-notice">
            {rankingNotice(serverScored, jobs)}
          </div>
        )}
        <div className="jobs-list">
          {busy && <div className="jobs-empty">Searching…</div>}
          {!busy && searchError && (
            <div className="jobs-error" role="alert">
              <div className="jobs-error-text">Job search failed: {searchError}</div>
              {/* Issue #234: show the kept keywords — the chat copy promises
                  "I kept your keywords", so the panel must show them. */}
              {searchKeywords && searchKeywords.length > 0 && (
                <div className="jobs-error-keywords">
                  <span className="why-label">Keywords kept:</span>
                  {searchKeywords.slice(0, 8).map((k) => (
                    <span key={k} className="why-chip">{k}</span>
                  ))}
                </div>
              )}
              {onRetry && (
                <button className="jobs-retry" onClick={onRetry}>
                  Try again
                </button>
              )}
            </div>
          )}
          {!busy && !searchError && jobs.length === 0 && (
            <div className="jobs-empty">No jobs yet — ask me to find roles in chat.</div>
          )}
          {jobs.map((job) => {
            const row = queueFor(job.id);
            return (
            <div key={job.id} className="job-card">
              <div className="job-top">
                <div className="job-headline">
                  <span className="job-title">{job.title}</span>
                  <span className="job-meta">
                    {job.company}
                    {job.location ? ` · ${job.location}` : ''} · {job.source}
                  </span>
                  <a
                    className="job-link"
                    href={job.url}
                    onClick={(e) => {
                      // Open ATS links in the user's real browser (Chrome) via
                      // the main process — never navigate the app window.
                      e.preventDefault();
                      void window.jobly.openExternal(job.url);
                    }}
                  >
                    View application page
                  </a>
                </div>
                {job.fit && (
                  <span
                    className="job-score"
                    title={job.fit.reasons.join('; ')}
                  >
                    {job.fit.score}% match · {matchLabel(job.fit.score)}
                  </span>
                )}
                {/* Approve-inverted queue: every result is queued by default;
                    show its status + the same Don't-apply / Re-include toggle
                    used in ApplyPanel (one consistent model across surfaces). */}
                {row && onToggleExcluded && (
                  <span className="job-queue-status">
                    {!!row.excluded ? (
                      <>
                        {/* Issue #242: chip wording matches the chat/guide
                            vocabulary ("Don't apply"), not "Excluded". */}
                        <span className="apply-state state-excluded">Don&apos;t apply</span>
                        <button
                          className="apply-reinclude"
                          onClick={() => onToggleExcluded(job.id, false)}
                          title="Return this job to the apply queue"
                        >
                          Re-include
                        </button>
                      </>
                    ) : (row.state ?? 'queued') === 'queued' ? (
                      <>
                        <span className="apply-state state-queued">Queued</span>
                        <button
                          className="apply-exclude"
                          onClick={() => onToggleExcluded(job.id, true)}
                          title="Don't apply to this job — skip it in the queue"
                        >
                          Don&apos;t apply
                        </button>
                      </>
                    ) : (
                      // Issue #313: never label a stopped/cancelled row
                      // "Queued" — mirror the ledger state instead.
                      <span className={`apply-state state-${row.state}`}>
                        {STATE_LABEL[row.state] ?? row.state}
                      </span>
                    )}
                  </span>
                )}
              </div>
              {job.fit && job.fit.matchedKeywords.length > 0 && (
                <div className="why-fits">
                  <span className="why-label">Why it fits:</span>
                  {job.fit.matchedKeywords.slice(0, 6).map((k) => (
                    <span key={k} className="why-chip">{k}</span>
                  ))}
                </div>
              )}
            </div>
            );
          })}
        </div>
        <footer className="jobs-footer">
          <span className="jobs-count">{queuedCount} queued</span>
        </footer>
      </div>
    </div>
  );
}
