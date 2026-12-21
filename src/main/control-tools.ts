/**
 * PR-K (docs/control-plane-safety-design.md §PR-K): the MANAGE toolset +
 * tool-level guard.
 *
 * Two layers:
 * 1. pickControlTool(classification) — maps a MANAGE intent onto the control
 *    toolset (stop/pause/resume/clear/status/tally) wired to the control
 *    plane's DB operations. A MANAGE intent with no matching tool returns
 *    null — the caller says "I don't have a tool to do X yet", never
 *    substitutes a job action.
 * 2. rejectJobTool(classification, tool) — HARD RULE 1 enforcement: a turn
 *    classified MANAGE cannot invoke job-search/queue-add/apply tools. The
 *    router rejects with a thrown error (logged by the caller), not a silent
 *    allow.
 */

import type { IntentClassification } from './intent-router';

export type ControlToolName =
  | 'control-stop'
  | 'control-pause'
  | 'control-resume'
  | 'control-clear'
  | 'control-status'
  | 'control-tally';

export type ControlToolResult = { ok: boolean; message: string } | null;

/** Stop verbs route to the control-plane STOP (stop_epoch++ batch). */
const STOP_VERBS = ['stop', 'halt', 'cancel'];
const PAUSE_VERBS = ['pause'];
const RESUME_VERBS = ['resume', 'restart'];
/** Destructive verbs route to the two-step arm/confirm wipe. */
const CLEAR_VERBS = ['wipe', 'clear', 'empty', 'purge'];
/** Inspect verbs route to read-only status/tally tools. */
const STATUS_VERBS = ['show', 'list'];
const TALLY_VERBS = ['count'];

/**
 * Map a MANAGE classification onto a control tool. Returns null when no
 * control tool exists for the request (e.g. "reset my settings") — the chat
 * layer must then say "I don't have a tool to do X yet", never substitute a
 * job action.
 */
export function pickControlTool(cls: IntentClassification): ControlToolName | null {
  if (cls.intent !== 'MANAGE') return null;
  const verbs: string[] = cls.manageVerbs ?? [];
  const pick = (list: string[]): string | null => {
    const v = verbs.find((x) => list.includes(x));
    return v ?? null;
  };
  return (
    (pick(STOP_VERBS) && 'control-stop') ||
    (pick(PAUSE_VERBS) && 'control-pause') ||
    (pick(RESUME_VERBS) && 'control-resume') ||
    (pick(CLEAR_VERBS) && 'control-clear') ||
    (pick(STATUS_VERBS) && 'control-status') ||
    (pick(TALLY_VERBS) && 'control-tally') ||
    (pick(['delete', 'remove']) && 'control-clear') ||
    null
  ) as ControlToolName | null;
}

/** Error thrown when a MANAGE turn tries to call a job tool (HARD RULE 1). */
export class ControlToolGuardError extends Error {
  constructor(tool: string) {
    super(`FORBIDDEN: this turn is classified MANAGE — job tool "${tool}" cannot be called. Zero exceptions.`);
    this.name = 'ControlToolGuardError';
  }
}

const JOB_TOOLS = new Set(['job-search', 'queue-add', 'apply', 'apply-start', 'jobs:results']);

/**
 * Tool-level guard: call before dispatching any job tool. A MANAGE turn is
 * forbidden from job-search/queue-add/apply tools — the router rejects with
 * this error (callers log it) rather than silently allowing.
 */
export function rejectJobTool(cls: IntentClassification, tool: string): void {
  if (cls.intent === 'MANAGE' && JOB_TOOLS.has(tool)) {
    throw new ControlToolGuardError(tool);
  }
}
