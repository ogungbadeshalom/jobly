import React, { useEffect, useState } from 'react';
import { useDialogA11y } from './dialog-a11y';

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

interface Props {
  open: boolean;
  jobs: Job[];
  busy: boolean;
  searchError?: string | null;
  onClose: () => void;
  onApprove: (jobs: Job[]) => void;
  onRetry?: () => void;
}

/**
 * Jobs review modal — Direction A ("Linear-clean") tokens:
 * near-black #08090a canvas, purple #6e79f4 accent, JetBrains Mono numbers.
 */
export function JobsModal({ open, jobs, busy, searchError, onClose, onApprove, onRetry }: Props): React.ReactElement | null {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const dialogRef = useDialogA11y(open, onClose);

  useEffect(() => {
    if (open) setSelected(new Set());
  }, [open]);

  if (!open) return null;

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedJobs = jobs.filter((j) => selected.has(j.id));

  return (
    <div className="jobs-overlay" role="dialog" aria-modal="true" aria-label="Jobs found for you" ref={dialogRef}>
      <div className="jobs-modal">
        <header className="jobs-header">
          <h2>Jobs found for you</h2>
          <button className="jobs-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="jobs-list">
          {busy && <div className="jobs-empty">Searching…</div>}
          {!busy && searchError && (
            <div className="jobs-error" role="alert">
              <div className="jobs-error-text">Job search failed: {searchError}</div>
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
          {jobs.map((job) => (
            <label key={job.id} className="job-card" htmlFor={`job-check-${job.id}`}>
              <div className="job-top">
                <input
                  id={`job-check-${job.id}`}
                  type="checkbox"
                  checked={selected.has(job.id)}
                  onChange={() => toggle(job.id)}
                />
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
                    {job.fit.score}% match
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
            </label>
          ))}
        </div>
        <footer className="jobs-footer">
          <span className="jobs-count">{selected.size} selected</span>
          <button
            className="jobs-approve"
            disabled={selected.size === 0}
            onClick={() => onApprove(selectedJobs)}
          >
            Approve selected
          </button>
        </footer>
      </div>
    </div>
  );
}
