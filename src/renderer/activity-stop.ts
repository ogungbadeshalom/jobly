/**
 * Issue #367: a run stop (the control-plane stop epoch transaction) must
 * finalize every still-"running" chat activity row — e.g. a stale
 * "Searching job feeds ▸" line that would otherwise stay pinned in the chat
 * forever. Terminal rows (✓ / ✕ history) stay. Events that arrive AFTER the
 * stop for a stopped execution are stale work the user explicitly ended —
 * they must never resurrect the row.
 */

/** Minimal structural view of an activity event (no main-process imports). */
export interface StoppableActivityEvent {
  executionId?: string;
  status?: string;
}

/** Every executionId that still has a running row. */
export function runningExecutionIds(events: StoppableActivityEvent[]): Set<string> {
  const ids = new Set<string>();
  for (const e of events) {
    if (e && e.status === 'running' && typeof e.executionId === 'string') ids.add(e.executionId);
  }
  return ids;
}

/** The activity list with all running rows removed (terminal history kept). */
export function dropRunningActivity<T extends StoppableActivityEvent>(events: T[]): T[] {
  return events.filter((e) => !(e && e.status === 'running'));
}
