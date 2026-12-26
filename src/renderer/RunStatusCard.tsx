import React from 'react';
import type { ApplicationRowView } from './ApplyPanel';

/**
 * CANARY r30 follow-up (Option A, docs/mockups/run-status-options.html):
 * ONE grouped run-status card replaces the per-row RunCard list in the chat —
 * the head (icon + label + status pill), the context line, the divider, the
 * per-job labeled chips (statuses first, actions last), and the actions row.
 * Fixes folded in: the jammed "XJoko" glyph is split into a proper icon +
 * label; failed/needs-you lines render as labeled chips instead of bare
 * links; statuses come first, actions last. All states adaptive.
 */

export type RunClusterState = 'filling' | 'needs-user' | 'unknown-submit' | 'failed' | 'done';

const PILL: Record<RunClusterState, { label: string; cls: string }> = {
  filling: { label: 'Filling ●', cls: 'pill accent' },
  'needs-user': { label: 'Needs you ⏸', cls: 'pill amber' },
  'unknown-submit': { label: 'Unknown SUBMIT ?', cls: 'pill amber' },
  failed: { label: 'Failed ✗', cls: 'pill red' },
  done: { label: 'Done ✓', cls: 'pill green' }
};

const CTX: Record<RunClusterState, string> = {
  filling: 'Working through the queue — the forms are being filled.',
  'needs-user': 'Paused — waiting for you at the review gate.',
  'unknown-submit': 'The submit was issued but the ATS acceptance could not be verified — verify manually.',
  failed: 'The run hit a wall — the failing steps are listed below.',
  done: 'The run completed.'
};

const CHIP_ICON: Record<string, string> = {
  submitted: '✓',
  filling: '●',
  queued: '◻',
  'needs-user': '⏸',
  'awaiting-review': '⏸',
  failed: '✕',
  'unknown-submit': '?',
  cancelled: '⊘'
};

const CHIP_LABEL: Record<string, string> = {
  submitted: 'Submitted',
  filling: 'Filling',
  queued: 'Queued',
  'needs-user': 'Needs you',
  'awaiting-review': 'Needs you',
  failed: 'Failed',
  'unknown-submit': 'Unknown SUBMIT',
  cancelled: 'Cancelled'
};

function chipFor(row: ApplicationRowView): { cls: string; icon: string; label: string } {
  const cls =
    row.state === 'failed' || row.state === 'unknown-submit'
      ? 'red'
      : row.state === 'needs-user' || row.state === 'awaiting-review' || row.state === 'filling'
        ? 'amber'
        : row.state === 'submitted' || row.state === 'interview'
          ? 'green'
          : '';
  const icon = CHIP_ICON[row.state] ?? '◻';
  const label = `${CHIP_LABEL[row.state] ?? row.state}: ${row.company} — ${row.title.split(' ').slice(0, 3).join(' ')}`;
  return { cls, icon, label };
}

export function clusterStateFor(rows: Array<Pick<ApplicationRowView, 'state'>>): RunClusterState {
  const states = rows.map((r) => r.state);
  if (states.includes('awaiting-review')) return 'needs-user';
  if (states.includes('filling')) return 'filling';
  if (states.includes('unknown-submit')) return 'unknown-submit';
  if (states.length > 0 && states.every((s) => s === 'submitted' || s === 'interview')) return 'done';
  if (states.includes('failed')) return 'failed';
  return 'filling';
}

export interface RunStatusCardProps {
  rows: ApplicationRowView[];
  runId: string;
  /** The active job (filling / awaiting-review) drives the card title. */
  activeJobId?: string | null;
  runLive: boolean;
  blocker?: { jobId: string; kind?: string; message: string } | null;
  onContinue?: (jobId: string, answer: string) => void;
  /** [⤢ Detach] — collapse this card to the background pill. */
  onDetach?: () => void;
  onStop?: () => void;
}

export default function RunStatusCard({
  rows,
  runId,
  activeJobId,
  runLive,
  blocker,
  onContinue,
  onDetach,
  onStop
}: RunStatusCardProps): React.ReactElement {
  const [answer, setAnswer] = React.useState('');
  const state = clusterStateFor(rows);
  const pill = PILL[state];
  const active = rows.find((r) => r.job_id === activeJobId) ?? rows.find((r) => r.state === 'filling' || r.state === 'awaiting-review') ?? rows[0];
  const title = active ? `${active.company} — ${active.title}` : `Run #${runId.replace(/^run-/, '')}`;
  const chipRows = [...rows].reverse();

  return (
    <section
      className={`run-status-card run-status-${state}`}
      data-testid="run-status-card"
      aria-label={`Run status: ${title}`}
    >
      <div className="run-status-head">
        <span className="run-status-title">
          <span className="run-status-icon" aria-hidden="true">
            {state === 'needs-user' ? '⏸' : state === 'failed' ? '✕' : state === 'unknown-submit' ? '?' : state === 'done' ? '✓' : '▶'}
          </span>
          <span className="run-status-label">{title}</span>
        </span>
        <span className={`run-status-pill ${pill.cls}`}>{pill.label}</span>
      </div>
      <div className="run-status-ctx">{CTX[state]}</div>
      <div className="run-status-divider" role="presentation" />
      <div className="run-status-rows">
        {chipRows.map((r) => {
          const c = chipFor(r);
          return (
            <span key={r.job_id} className={`chip ${c.cls}`} data-testid={`run-chip-${r.job_id}`}>
              <span className="chip-icon" aria-hidden="true">{c.icon}</span>
              <span className="chip-label">{c.label}</span>
            </span>
          );
        })}
        {state === 'needs-user' && blocker && (
          <div className="run-status-blocker" data-testid="run-status-blocker">
            <p>{blocker.message}</p>
            <input
              data-testid="run-status-answer-input"
              value={answer}
              placeholder="Your answer…"
              onChange={(e) => setAnswer(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              data-testid="run-status-answer-continue"
              onClick={() => {
                onContinue?.(blocker.jobId, answer);
                setAnswer('');
              }}
            >
              Answer &amp; continue
            </button>
          </div>
        )}
      </div>
      {runLive && (
        <div className="run-status-actions">
          {onDetach && (
            <button type="button" className="btn" data-testid="run-status-detach" onClick={onDetach}>
              ⤢ Detach
            </button>
          )}
          {onStop && (
            <button type="button" className="btn danger" data-testid="run-status-stop" onClick={onStop}>
              ■ Stop run
            </button>
          )}
        </div>
      )}
    </section>
  );
}
