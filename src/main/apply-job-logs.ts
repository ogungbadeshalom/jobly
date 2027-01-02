/**
 * Actify replication feature 5: per-job log ring buffer. Main-process only —
 * bounded memory (200 entries per job, oldest evicted), entries captured from
 * the apply agent's real onActivity stream (never fabricated). Read-only over
 * IPC: `apply:get-job-log` returns the buffer; `apply:job-log` streams live
 * entries while the agent works.
 *
 * Issue #240: the log must survive an app restart ("View log shows exactly
 * what happened" — guide §8). When a file path is given, entries are appended
 * as JSON lines to that file and replayed on construction, so a relaunched
 * main process still serves the previous session's per-job logs. Best-effort:
 * disk failures never fail the apply flow. The file lives under
 * userData/apply-state/ (same durable-evidence home as the run-outcomes
 * ledger) and is bounded by the same 200-entries-per-job eviction rule.
 */

import fs from 'node:fs';
import path from 'node:path';

export interface JobLogEntry {
  ts: number;
  kind: string;
  message: string;
}

/** The row surface the failure guarantee needs (ApplicationRow-shaped). */
export interface JobLogRow {
  job_id: string;
  title?: string;
  company?: string;
  url?: string;
  source?: string;
  error?: string | null;
}

/** Cap per job — matches Actify's per-job log bound. */
export const MAX_JOB_LOG_ENTRIES = 200;

/**
 * Issue #551 (the two silent-failure rows): the message appended when a row
 * reaches a terminal state through a path that never emitted activity —
 * startup recovery sweeps, the infra-death requeue, a run's stop scope. It
 * names WHAT was attempted (the listing) and WHY it stopped (the recorded
 * reason), honestly flagging when even the reason was never recorded.
 */
export function silentFailureMessage(row: JobLogRow): string {
  const where = row.url || row.source || row.company || row.job_id;
  const why = (row.error ?? '').trim();
  return `failed before any browser activity was recorded — attempted ${where}${
    why ? `; reason: ${why}` : '; the reason was not recorded by the failing path'
  }`;
}

export class ApplyJobLogBuffer {
  private logs = new Map<string, JobLogEntry[]>();
  private now: () => number;
  private file: string | null;

  constructor(now: () => number = Date.now, file: string | null = null) {
    this.now = now;
    this.file = file;
    if (file) this.load();
  }

  /** Replay the JSONL file into memory; corrupt/torn lines are skipped. */
  private load(): void {
    try {
      if (!this.file || !fs.existsSync(this.file)) return;
      const lines = fs.readFileSync(this.file, 'utf8').split('\n');
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const rec = JSON.parse(trimmed) as Partial<JobLogEntry>;
          if (
            rec &&
            typeof rec.jobId === 'string' &&
            typeof rec.message === 'string' &&
            rec.message.trim()
          ) {
            this.pushInMemory(
              rec.jobId,
              rec.ts ?? 0,
              String(rec.kind ?? ''),
              String(rec.message ?? '')
            );
          }
        } catch {
          // torn write mid-kill — that line is lost, the rest replays
        }
      }
    } catch {
      // evidence layer only — never block the apply flow
    }
  }

  /** In-memory insert with the 200-entry eviction. Caller handles disk I/O. */
  private pushInMemory(jobId: string, ts: number, kind: string, message: string): void {
    const entry: JobLogEntry = { ts, kind, message };
    const list = this.logs.get(jobId) ?? [];
    list.push(entry);
    if (list.length > MAX_JOB_LOG_ENTRIES) list.splice(0, list.length - MAX_JOB_LOG_ENTRIES);
    this.logs.set(jobId, list);
  }

  /** Record one entry; silently drops empty messages. */
  append(jobId: string, kind: string, message: string): void {
    const msg = String(message ?? '').trim();
    if (!jobId || !msg) return;
    const ts = this.now();
    this.pushInMemory(jobId, ts, String(kind ?? ''), msg);
    if (this.file) {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        // Leading newline: a kill mid-append can leave a torn fragment without
        // a trailing \n; without this guard the NEXT record glues onto it and
        // two records are lost instead of one. Replay skips corrupt lines.
        fs.appendFileSync(this.file, '\n' + JSON.stringify({ jobId, ts, kind, message: msg }) + '\n', 'utf8');
      } catch {
        // evidence layer only — never block the apply flow
      }
    }
  }

  /** Snapshot for one job, oldest-first. */
  tail(jobId: string): JobLogEntry[] {
    return [...(this.logs.get(jobId) ?? [])];
  }

  /**
   * Issue #551 (the two silent-failure rows): the "No activity recorded for
   * this job yet." panel state must be impossible for a terminal row. A row
   * that reaches failed/skipped/cancelled through a path that never emitted
   * activity (recovery sweeps, the infra-death requeue, a run's stop scope)
   * still gets one entry naming WHAT was attempted and WHY it stopped.
   * Idempotent and additive — a job with real recorded activity is untouched.
   */
  ensureFailureRecorded(jobId: string, row: JobLogRow): void {
    const existing = this.logs.get(jobId);
    if (existing && existing.length > 0) return;
    this.append(jobId, 'system', silentFailureMessage(row));
  }
}

/** Default on-disk home for the per-job log ledger, beside run_outcomes.jsonl. */
export function jobLogsFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'apply-state', 'job_logs.jsonl');
}
