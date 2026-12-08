import React, { useMemo, useState } from 'react';

/**
 * Round 3: real-time Agent Activity block, embedded inside the chat column.
 * Renders the sanitized activity stream from the main process — checkmark =
 * completed, animated dot = running, muted = pending, red = failed. Nested
 * executions (sub-agents, browser sessions) indent under their parent.
 * History is preserved per execution; the block auto-follows the latest.
 */

export interface ActivityEventView {
  executionId: string;
  type: string;
  timestamp: number;
  operation: string;
  humanReadable: string;
  status: 'running' | 'completed' | 'failed' | 'pending';
  parentExecutionId?: string;
  detail?: string;
  durationMs?: number;
}

/** UI bound: keep the DOM small even for very long executions. */
const MAX_ROWS = 120;

function formatDuration(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

function StatusMark({ status }: { status: ActivityEventView['status'] }): React.ReactElement {
  if (status === 'completed') {
    return (
      <span className="activity-mark activity-mark-done" aria-hidden="true">
        ✓
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="activity-mark activity-mark-failed" aria-hidden="true">
        ✕
      </span>
    );
  }
  // running → subtle animated dot; pending → muted hollow dot
  return <span className={`activity-mark activity-mark-${status}`} aria-hidden="true" />;
}

export default function AgentActivity({
  events,
  autoFollow = true
}: {
  events: ActivityEventView[];
  autoFollow?: boolean;
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(autoFollow);

  // Trim from the front: latest activity stays, memory/DOM stay bounded.
  const visible = useMemo(
    () => (events.length > MAX_ROWS ? events.slice(events.length - MAX_ROWS) : events),
    [events]
  );

  if (events.length === 0) return null;
  const anyRunning = events.some((e) => e.status === 'running');

  return (
    <div className={`agent-activity ${anyRunning ? 'agent-activity-live' : ''}`}>
      <button
        type="button"
        className="activity-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="activity-toggle-label">Agent Activity</span>
        {anyRunning && <span className="activity-live-dot" aria-hidden="true" />}
        <span className="activity-chevron" aria-hidden="true">
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded && (
        <div className="activity-list" role="list">
          {visible.map((e, i) => (
            <div
              key={`${e.executionId}-${e.operation}-${e.timestamp}-${i}`}
              role="listitem"
              aria-label={`${e.humanReadable} — ${e.status}`}
              className={[
                'activity-row',
                `activity-row-${e.status}`,
                e.parentExecutionId ? 'activity-row-nested' : ''
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {e.parentExecutionId && <span className="activity-connector" aria-hidden="true">└</span>}
              <StatusMark status={e.status} />
              <span className="activity-text">{e.humanReadable}</span>
              {e.durationMs !== undefined && e.status !== 'running' && (
                <span className="activity-duration">{formatDuration(e.durationMs)}</span>
              )}
              {e.detail && e.status === 'failed' && (
                <span className="activity-error">{e.detail}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
