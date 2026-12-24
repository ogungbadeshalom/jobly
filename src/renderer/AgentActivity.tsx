import React, { useEffect, useMemo, useRef, useState } from 'react';

/**
 * Collapsed single-line Agent Activity status (redesign):
 *
 *  - Running:   [pulsing dot] + current step in plain words, e.g.
 *               "Filling in the application form". No history, no step counts.
 *  - Completed: [checkmark] + "Done in 12s" — small, muted.
 *  - Failed:    [error mark] + "Failed: <human-readable reason>".
 *
 * The line is both a status and a toggle: clicking expands the full detail
 * tree (past steps, nested ops, durations — the previous rendering), clicking
 * again collapses back to the single line. Collapsed by default; nothing
 * auto-expands during the run unless the user clicks. All detail still comes
 * from the same AgentActivityTracker event stream — this is purely a
 * rendering change on top of it.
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

/** Per-row duration → "2.5s" / "1m 30s". */
function formatDuration(ms: number | undefined): string | null {
  if (ms === undefined) return null;
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/** Whole-execution duration: first event start → last event end (or now while running). */
function executionDuration(events: ActivityEventView[]): number | null {
  if (events.length === 0) return null;
  const start = Math.min(...events.map((e) => e.timestamp));
  let end = 0;
  for (const e of events) {
    if (e.durationMs !== undefined) end = Math.max(end, e.timestamp + e.durationMs);
    else end = Math.max(end, e.timestamp);
  }
  return Math.max(0, end - start);
}

/** Pulsing dot = running, checkmark = done, ✕ = failed, hollow = pending. */
function StatusDot({ status, failed }: { status: ActivityEventView['status']; failed: boolean }): React.ReactElement {
  const cls = failed ? 'activity-status-dot-failed' : `activity-status-dot-${status}`;
  if (status === 'completed' && !failed) {
    return (
      <span className={`${cls} activity-status-dot-done activity-status-done-mark`} aria-hidden="true">
        ✓
      </span>
    );
  }
  if (failed) {
    return (
      <span className={`${cls} activity-status-failed-mark`} aria-hidden="true">
        ✕
      </span>
    );
  }
  return <span className={cls} aria-hidden="true" />;
}

export default function AgentActivity({
  events,
  running = false,
  defaultExpanded = false
}: {
  events: ActivityEventView[];
  autoFollow?: boolean;
  /** True while the execution is live (streaming). */
  running?: boolean;
  /** Start open (used when embedded in an expanded run card). */
  defaultExpanded?: boolean;
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(defaultExpanded);

  // Collapse rows sharing executionId+operation+timestamp (keep the LAST) so
  // the tracker's in-place rebroadcast replaces the running row.
  const visible = useMemo(() => {
    const byKey = new Map<string, ActivityEventView>();
    const out: ActivityEventView[] = [];
    const source = events.length > MAX_ROWS ? events.slice(events.length - MAX_ROWS) : events;
    for (const e of source) {
      const key = `${e.executionId}|${e.operation}|${e.timestamp}`;
      if (!byKey.has(key)) {
        byKey.set(key, e);
        out.push(e);
      } else {
        const orig = byKey.get(key)!;
        Object.assign(orig, e); // mutate in place: keeps order, updates status
      }
    }
    return out;
  }, [events]);

  // Issue #412: auto-collapse ONCE when the execution transitions from live
  // (running / streaming) to a successful terminal state ("Done"), so the
  // transcript stays scannable. Only the terminal transition collapses — a
  // manual expand AFTER completion is never forced back closed, and an
  // in-progress turn's expand state is never touched. Failed turns stay
  // expanded so the error remains visible.
  const wasLive = useRef(false);
  useEffect(() => {
    const live = running || visible.some((e) => e.status === 'running');
    const failed = visible.some((e) => e.status === 'failed');
    const allDone = visible.length > 0 && visible.every((e) => e.status === 'completed');
    if (wasLive.current && !live && allDone && !failed) setExpanded(false);
    wasLive.current = live;
  }, [running, visible]);

  if (events.length === 0) return null;

  // Issue #411: the status line is PER-TURN. The events pool spans every turn
  // of the conversation (one executionId per turn: `chat-<conversationId>-…`),
  // so a failure scoped to the whole pool would keep every later turn stuck on
  // "Failed: …" even when it completed fine. Scope the status to the CURRENT
  // turn: the latest top-level execution (nested sub-executions — parented
  // rows — belong to their parent turn and are included via parentExecutionId).
  const currentExecutionId =
    visible.findLast((e) => !e.parentExecutionId)?.executionId ?? visible[visible.length - 1].executionId;
  const turnEvents = visible.filter(
    (e) => e.executionId === currentExecutionId || e.parentExecutionId === currentExecutionId
  );

  const failedEvent = turnEvents.findLast((e) => e.status === 'failed');
  const anyRunning = visible.some((e) => e.status === 'running');
  const current =
    visible.findLast((e) => e.status === 'running') ?? visible[visible.length - 1];

  // Status line content per state. Terminal = every row of the CURRENT turn
  // completed and the stream is not live; anything else (running, pending,
  // unknown) shows the current step in plain words.
  const terminal =
    !anyRunning && !running && turnEvents.length > 0 && turnEvents.every((e) => e.status === 'completed');
  let statusText: string;
  if (failedEvent) {
    statusText = `Failed: ${failedEvent.detail ?? failedEvent.humanReadable}`;
  } else if (terminal) {
    const total = executionDuration(turnEvents);
    const ms = total ?? 0;
    statusText = `Done in ${formatDuration(ms)?.replace(/\.0s$/, 's') ?? `${ms}ms`}`;
  } else {
    statusText = current.humanReadable;
  }

  const dotStatus: ActivityEventView['status'] = failedEvent
    ? 'failed'
    : anyRunning || running
      ? 'running'
      : 'completed';

  return (
    <div className={`agent-activity ${dotStatus === 'running' ? 'agent-activity-live' : ''}`}>
      <button
        type="button"
        className={`activity-status-line ${expanded ? 'activity-status-line-open' : ''}`}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <StatusDot status={dotStatus} failed={Boolean(failedEvent)} />
        <span className={`activity-status-text ${dotStatus === 'completed' ? 'activity-status-text-muted' : ''}`}>
          {statusText}
        </span>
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
              <span className={`activity-mark activity-mark-${e.status}`} aria-hidden="true">
                {e.status === 'completed' ? '✓' : e.status === 'failed' ? '✕' : ''}
              </span>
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
