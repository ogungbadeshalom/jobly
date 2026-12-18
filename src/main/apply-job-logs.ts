/**
 * Actify replication feature 5: per-job log ring buffer. Main-process only —
 * bounded memory (200 entries per job, oldest evicted), entries captured from
 * the apply agent's real onActivity stream (never fabricated). Read-only over
 * IPC: `apply:get-job-log` returns the buffer; `apply:job-log` streams live
 * entries while the agent works.
 */

export interface JobLogEntry {
  ts: number;
  kind: string;
  message: string;
}

/** Cap per job — matches Actify's per-job log bound. */
export const MAX_JOB_LOG_ENTRIES = 200;

export class ApplyJobLogBuffer {
  private logs = new Map<string, JobLogEntry[]>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Record one entry; silently drops empty messages. */
  append(jobId: string, kind: string, message: string): void {
    const msg = String(message ?? '').trim();
    if (!jobId || !msg) return;
    const entry: JobLogEntry = { ts: this.now(), kind: String(kind ?? ''), message: msg };
    const list = this.logs.get(jobId) ?? [];
    list.push(entry);
    if (list.length > MAX_JOB_LOG_ENTRIES) list.splice(0, list.length - MAX_JOB_LOG_ENTRIES);
    this.logs.set(jobId, list);
  }

  /** Snapshot for one job, oldest-first. */
  tail(jobId: string): JobLogEntry[] {
    return [...(this.logs.get(jobId) ?? [])];
  }
}
