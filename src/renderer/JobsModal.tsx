import React, { useEffect, useState } from 'react';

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
  onClose: () => void;
  onApprove: (jobs: Job[]) => void;
}

/**
 * Jobs review modal — Direction C ("Warm copilot") tokens:
 * cream #fdf9f4 canvas, ember #e8643c accent, Fraunces headlines,
 * Nunito Sans body, radii 8/14/22.
 */
export function JobsModal({ open, jobs, busy, onClose, onApprove }: Props): React.ReactElement | null {
  const [selected, setSelected] = useState<Set<string>>(new Set());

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
    <div className="jobs-overlay" role="dialog" aria-modal="true">
      <div className="jobs-modal">
        <header className="jobs-header">
          <h2>Jobs found for you</h2>
          <button className="jobs-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="jobs-list">
          {busy && <div className="jobs-empty">Searching…</div>}
          {!busy && jobs.length === 0 && (
            <div className="jobs-empty">No jobs yet — ask me to find roles in chat.</div>
          )}
          {jobs.map((job) => (
            <label key={job.id} className="job-card">
              <div className="job-top">
                <input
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
