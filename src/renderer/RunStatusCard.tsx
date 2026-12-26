import React, { useState } from 'react';
import AgentActivity, { type ActivityEventView } from './AgentActivity';
import type { ApplicationRowView } from './ApplyPanel';
import { cardStateFor, type RunCardState } from './RunCard';

/**
 * r33 — the grouped run-status card (the owner-approved OPTION A from
 * docs/mockups/run-status-options.html): ONE Plan-style card replacing the
 * scattered cluster in the chat transcript — the bare "Detach" link, the
 * jammed "Failed ✗Joko" header, the "Needs you ⏸" line, and the "Stop run"
 * link footer.
 *
 * Anatomy (per the mockup panel):
 *  - header: the status glyph + the job title + a status pill
 *    (Running = purple, Needs you = amber, Failed = red, Unknown = gray);
 *  - context line: one sentence per state;
 *  - divider;
 *  - chips row: status chips (e.g. "✕ Failed: Joko — SWE") left — statuses
 *    first — and the actions as REAL buttons right — [⤢ Detach] [■ Stop
 *    run] — actions last, never underlined links.
 *
 * The card adapts per state via the FEATURED row (needs-you > filling >
 * unknown > failed > queued > submitted); every other row renders as a
 * status chip, so a multi-job run stays one consistent card. The expandable
 * body keeps the live activity stream and the inline needs-you blocker —
 * presentation-layer change, behavior identical (the existing wiring:
 * continueAfterBlocker, apply:cancel-all, setRunDetached).
 */

const GLYPH: Record<RunCardState, string> = {
  submitted: '✓',
  filling: '●',
  queued: '⏳',
  'needs-user': '⏸',
  failed: '✕',
  'unknown-submit': '?'
};

const PILL: Record<RunCardState, { label: string; cls: string }> = {
  filling: { label: 'Running', cls: 'accent' },
  'needs-user': { label: 'Needs you', cls: 'amber' },
  failed: { label: 'Failed', cls: 'red' },
  'unknown-submit': { label: 'Unknown', cls: 'gray' },
  queued: { label: 'Queued', cls: 'gray' },
  submitted: { label: 'Submitted', cls: 'green' }
};

const CHIP: Record<RunCardState, { label: string }> = {
  failed: { label: 'Failed' },
  'unknown-submit': { label: 'Unknown' },
  queued: { label: 'Queued' },
  'needs-user': { label: 'Needs you' },
  submitted: { label: 'Submitted' },
  filling: { label: 'Running' }
};

/** The featured row: the state that needs the user's attention wins. */
export function featuredRowFor(rows: ApplicationRowView[]): ApplicationRowView | null {
  const priority: ApplicationRowView['state'][] = [
    'awaiting-review',
    'filling',
    'unknown-submit',
    'failed',
    'paused',
    'queued',
    'interview',
    'submitted',
    'cancelled'
  ];
  for (const st of priority) {
    const found = rows.find((r) => r.state === st);
    if (found) return found;
  }
  return rows[0] ?? null;
}

/** Context line per state (the mockup's sentences; the failure reason is
 * the row's own human-readable error). */
export function contextLineFor(row: ApplicationRowView, state: RunCardState): string {
  switch (state) {
    case 'filling':
      return 'Filling the application form';
    case 'needs-user':
      return 'Paused — waiting for you (the form is filled)';
    case 'failed':
      return row.error ? `Failed: ${row.error}` : 'Failed — the run stopped';
    case 'unknown-submit':
      return 'Outcome unknown — verifying submission';
    case 'queued':
      return 'Queued — coming up in this run';
    case 'submitted':
      return 'Submitted — nothing pending';
    default:
      return '';
  }
}

/** Compact chip title (the mockup's "Joko — SWE" form): the first
 * comma-segment of the title, capped so a chip stays one line. */
export function shortTitle(title: string): string {
  const first = (title || '').split(',')[0] ?? '';
  return first.length > 24 ? `${first.slice(0, 23)}…` : first;
}

export interface RunStatusCardProps {
  rows: ApplicationRowView[];
  /** The live-run gate (same one as the old bare Detach link, #403/#340). */
  runLive: boolean;
  blocker?: { jobId: string; kind?: string; message: string } | null;
  events?: ActivityEventView[];
  runId?: string;
  /** Needs-you answer → the existing continueAfterBlocker wiring. */
  onContinue?: (jobId: string, answer: string) => void;
  /** [■ Stop run] → the existing epoch transaction (apply:cancel-all). */
  onStop?: () => void;
  /** [⤢ Detach] → the existing setRunDetached wiring (#403). */
  onDetach?: () => void;
}

export default function RunStatusCard({
  rows,
  runLive,
  blocker = null,
  events = [],
  runId = '',
  onContinue,
  onStop,
  onDetach
}: RunStatusCardProps): React.ReactElement | null {
  // Auto-expand toggle (the header click): the active states start expanded
  // so the needs-you blocker is visible without a click (the old rule, kept).
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  const featured = featuredRowFor(rows);
  if (!featured) return null;
  const cardState = cardStateFor(featured.state);
  const pill = PILL[cardState];
  const auto = cardState === 'needs-user' || cardState === 'filling';
  const isExpanded = auto || open;
  const others = rows.filter((r) => r.job_id !== featured.job_id);
  const featuredEvents = events.filter(
    (e) => (runId ? e.executionId === `apply-${runId}-${featured.job_id}` : false) || e.executionId === featured.job_id
  );
  const featuredBlocker = blocker?.jobId === featured.job_id ? blocker : null;

  return (
    <section className={`run-status-card rss-${cardState}`} data-testid="run-status-card">
      <button
        type="button"
        className="rss-header"
        aria-expanded={isExpanded}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`rss-glyph rss-glyph-${cardState}`} aria-hidden="true">
          {GLYPH[cardState]}
        </span>
        <span className="rss-title">
          {featured.company} — {featured.title}
        </span>
        <span className={`rss-pill rss-pill-${pill.cls}`}>{pill.label}</span>
      </button>
      <p className="rss-context">{contextLineFor(featured, cardState)}</p>
      <div className="rss-divider" />
      <div className="rss-chips">
        <span className="rss-chip-list">
          {others.map((r) => {
            const cs = cardStateFor(r.state);
            return (
              <span key={r.job_id} className={`rss-chip rss-chip-${cs}`} data-testid={`rss-chip-${r.job_id}`}>
                {GLYPH[cs]} {CHIP[cs].label}: {r.company} — {shortTitle(r.title)}
              </span>
            );
          })}
        </span>
        <span className="rss-actions">
          {runLive && onDetach && (
            <button type="button" className="rss-btn" data-testid="run-detach" onClick={onDetach}>
              ⤢ Detach
            </button>
          )}
          {onStop && (
            <button type="button" className="rss-btn rss-btn-danger" data-testid="run-card-stop" onClick={onStop}>
              ■ Stop run
            </button>
          )}
        </span>
      </div>
      {isExpanded && (
        <div className="rss-body">
          {featuredEvents.length > 0 && (
            <AgentActivity events={featuredEvents} running={cardState === 'filling'} defaultExpanded />
          )}
          {cardState === 'needs-user' && featuredBlocker && (
            <div className="run-card-blocker" data-testid="run-card-blocker">
              <p>{featuredBlocker.message}</p>
              <input
                data-testid="run-card-answer-input"
                value={answer}
                placeholder="Your answer…"
                onChange={(e) => setAnswer(e.target.value)}
              />
              <button
                type="button"
                className="apply-submit"
                data-testid="run-card-answer-continue"
                onClick={() => onContinue?.(featured.job_id, answer)}
              >
                Answer &amp; continue
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
