/**
 * Real-time agent activity tracking (round 3). One pure module owns the whole
 * event model so it is testable without Electron:
 *
 *  - AgentActivityTracker: dedupes, pairs tool_call→tool_completed/failed into
 *    single rows with durations, bounds memory, and sanitizes EVERY string at
 *    the emitter (the main process) — the renderer never receives file paths,
 *    emails, tokens or values.
 *
 * Events come ONLY from real operations (apply-agent steps, the job-search
 * pipeline, resume parsing) — never fabricated.
 */

import { redactCaptchaSecrets } from './captcha-secrets';

export type ActivityType =
  | 'started'
  | 'analyzing'
  | 'planning'
  | 'tool_call'
  | 'tool_completed'
  | 'tool_failed'
  | 'browser_started'
  | 'browser_navigated'
  | 'sub_started'
  | 'sub_completed'
  | 'waiting_input'
  | 'completed'
  | 'failed';

export type ActivityStatus = 'running' | 'completed' | 'failed' | 'pending';

/** The event shape pushed to the renderer over the narrow agent-activity IPC. */
export interface ActivityEvent {
  /** Keys a whole execution (one apply run, one chat pipeline). */
  executionId: string;
  type: ActivityType;
  timestamp: number;
  /** Internal operation name (e.g. "extractFormFields"). */
  operation: string;
  /** Human-readable line for the UI ("Reading the application form"). */
  humanReadable: string;
  status: ActivityStatus;
  /** Optional nested-execution parent (sub-agent / browser session). */
  parentExecutionId?: string;
  /** Optional SANITIZED human-oriented detail (error reason, safe summary). */
  detail?: string;
  /** Set on completed/failed rows: elapsed ms for the operation. */
  durationMs?: number;
}

/**
 * Map internal operation names to human-readable activity. Unknown names fall
 * back to a de-camelCased phrase — never a raw internal identifier dump.
 */
export function humanizeOperation(operation: string): string {
  const map: Record<string, string> = {
    processJob: 'Applying to a job',
    submitApplication: 'Submitting the application',
    extractFormFields: 'Reading the application form',
    mapForm: 'Planning your answers',
    unansweredRequired: 'Fields still unanswered',
    fillFields: 'Filling in your details',
    fillOne: 'Filling in a field',
    attachResume: 'Attaching your resume',
    attachCoverLetter: 'Attaching your cover letter',
    launchOverCdp: 'Starting your browser',
    navigate: 'Opening the application page',
    searchJobFeeds: 'Searching job feeds',
    scoreJobs: 'Matching jobs to your resume',
    parseResume: 'Reading your resume',
    understandMessage: 'Understanding your message',
    thinking: 'Thinking',
    composingReply: 'Composing reply'
  };
  if (map[operation]) return map[operation];
  const spaced = operation
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());
  return spaced || operation;
}

/**
 * SECURITY (phase 5): sanitize at the emitter. Removes filesystem paths,
 * emails, bearer tokens / API keys and truncates long strings. Everything the
 * tracker emits passes through here — including humanReadable and detail.
 */
export function sanitizeDetail(input: string): string {
  let s = String(input ?? '');
  // Issue #297: scrub registered 2Captcha keys before anything else.
  s = redactCaptchaSecrets(s);
  s = s.replace(/[A-Za-z]:\\[^\s"'`]+/g, '[file]');
  s = s.replace(/(?:\/(?:home|Users|tmp|var|etc)\/[^\s"'`]+)/g, '[file]');
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]');
  s = s.replace(/Bearer\s+\S+/gi, '[redacted]');
  s = s.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
  if (s.length > 140) s = s.slice(0, 142) + '…'; // 142 chars + ellipsis
  return s;
}

/** History bound per execution — long-running executions stay bounded. */
const MAX_EVENTS_PER_EXECUTION = 120;

/**
 * Terminal-ish event types that collapse their paired "running" row
 * (tool_call → tool_completed / tool_failed) into one row. Issue #367:
 * completions also pair with an open `started` row of the same operation —
 * the chat search pipeline emits `started` for "Searching job feeds" (not
 * tool_call), and an unpaired completion left that row running forever.
 */
const COMPLETION_OF: Partial<Record<ActivityType, ActivityType[]>> = {
  tool_completed: ['tool_call', 'started'],
  tool_failed: ['tool_call', 'started'],
  failed: ['started'],
  sub_completed: ['sub_started'],
  browser_navigated: ['browser_started']
};

export class AgentActivityTracker {
  /** Ordered event log per executionId. */
  private events = new Map<string, ActivityEvent[]>();
  /** Dedupe keys seen (executionId|type|operation|timestamp). */
  private seen = new Set<string>();
  /** Open (running) operations per execution, by operation name. */
  private open = new Map<string, Map<string, ActivityEvent>>();
  /** Hook for the shell to broadcast over IPC. */
  onEmit: ((e: ActivityEvent) => void) | null = null;

  /**
   * Record an event. Returns the stored event (sanitized, duration-filled) or
   * null when it was a duplicate / a completion with no open row.
   */
  emit(event: ActivityEvent): ActivityEvent | null {
    // Normalize status from terminal event types — a caller passing a
    // completion without a status must never leave the row "running".
    const status: ActivityStatus =
      event.type === 'tool_completed' || event.type === 'sub_completed' || event.type === 'completed'
        ? 'completed'
        : event.type === 'tool_failed' || event.type === 'failed'
          ? 'failed'
          : event.status;

    const clean: ActivityEvent = {
      ...event,
      status,
      operation: sanitizeDetail(event.operation),
      humanReadable: sanitizeDetail(event.humanReadable),
      detail: event.detail === undefined ? undefined : sanitizeDetail(event.detail)
    };

    // ── dedupe: exact duplicate by executionId+type+operation+timestamp ──
    const key = `${clean.executionId}|${clean.type}|${clean.operation}|${clean.timestamp}`;
    if (this.seen.has(key)) return null;
    this.seen.add(key);

    // ── pair completions with their open row (duration + collapse) ──
    const openMap = this.open.get(clean.executionId);
    const completionFor = COMPLETION_OF[clean.type];
    if (openMap && completionFor) {
      const openEvent = openMap.get(clean.operation);
      if (openEvent && openEvent.status === 'running') {
        openEvent.status = clean.status;
        openEvent.type = clean.type;
        openEvent.durationMs = Math.max(0, clean.timestamp - openEvent.timestamp);
        if (clean.detail !== undefined) openEvent.detail = clean.detail;
        // the row is terminal now — a late duplicate completion must not
        // re-open it (openEvent keeps its slot; delete the open entry)
        openMap.delete(clean.operation);
        this.notify(openEvent);
        return openEvent;
      }
      // completion with no matching open row: still record as its own row
    }

    if (
      clean.status === 'running' &&
      (clean.type === 'tool_call' || clean.type === 'sub_started' || clean.type === 'browser_started' || clean.type === 'started')
    ) {
      if (!openMap) {
        this.open.set(clean.executionId, new Map());
      }
      this.open.get(clean.executionId)!.set(clean.operation, clean);
    }

    const list = this.events.get(clean.executionId) ?? [];
    list.push(clean);
    if (list.length > MAX_EVENTS_PER_EXECUTION) list.splice(0, list.length - MAX_EVENTS_PER_EXECUTION);
    this.events.set(clean.executionId, list);
    this.notify(clean);
    return clean;
  }

  private notify(e: ActivityEvent): void {
    try {
      this.onEmit?.(e);
    } catch {
      // subscriber errors must never break the agent pipeline
    }
  }

  /**
   * Current state snapshot for (re)subscribers: all tracked executions,
   * oldest-first. Bounded by the per-execution trim, so this is cheap.
   */
  snapshot(): ActivityEvent[] {
    const out: ActivityEvent[] = [];
    for (const list of this.events.values()) out.push(...list);
    return out;
  }
}
