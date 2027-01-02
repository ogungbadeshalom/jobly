import fs from 'node:fs';
import path from 'node:path';

/**
 * Durable run-outcomes ledger (Actify replication §1.4-1): every terminal job
 * outcome is appended as one JSON line to `apply-state/run_outcomes.jsonl` in
 * userData — evidence that survives a renderer reload or app kill, which the
 * queue rows (sqlite) alone do not surface as a per-run narrative.
 *
 * Record shape: { t, jobId, title, company, outcome, reason }.
 * Reversal: stop/cancel writes outcome 'cancelled' for the job — on replay
 * the newest record per jobId wins, so an earlier 'failed'/'skipped' is
 * reversed by a later cancellation.
 */

export type RunOutcome = 'submitted' | 'failed' | 'skipped' | 'cancelled' | 'corrected';

export interface RunOutcomeRecord {
  t: number;
  jobId: string;
  title: string;
  company: string;
  outcome: RunOutcome;
  reason: string;
}

export interface RunOutcomeCounts {
  submitted: number;
  failed: number;
  skipped: number;
  cancelled: number;
  /** r20d/#458: a corrected false-positive submission — the owner confirmed
   * the record was wrong. Never counted as submitted (newest-wins). */
  corrected: number;
}

/** Queue states that are worth a ledger line, and what they map to. */
export function outcomeForState(state: string, error: string, excluded: boolean): RunOutcome | null {
  switch (state) {
    case 'submitted':
      return 'submitted';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    case 'skipped':
      // The owner skip decision (r42): a captcha-skipped row is a terminal
      // ledger outcome with its reason.
      return 'skipped';
    case 'queued':
      // Global stop excludes queued rows — the run's own narrative counts
      // them as skipped (the state machine keeps the row 'queued').
      return excluded ? 'skipped' : null;
    default:
      return null; // filling / awaiting-review / interview — not terminal here
  }
}

/** Replay the file → newest record per jobId → counts. Corrupt lines skipped. */
export function recoverLastRunCounts(file: string): RunOutcomeCounts | null {
  if (!fs.existsSync(file)) return null;
  let lines: string[];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return null;
  }
  const byJob = new Map<string, RunOutcomeRecord>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = JSON.parse(trimmed) as RunOutcomeRecord;
      if (rec && typeof rec.jobId === 'string' && typeof rec.outcome === 'string') {
        byJob.set(rec.jobId, rec);
      }
    } catch {
      // torn write mid-kill — that line is lost, the rest replays
    }
  }
  if (byJob.size === 0) return null;
  const counts: RunOutcomeCounts = {
    submitted: 0,
    failed: 0,
    skipped: 0,
    cancelled: 0,
    corrected: 0
  };
  for (const rec of byJob.values()) {
    if (rec.outcome in counts) counts[rec.outcome as keyof RunOutcomeCounts]++;
  }
  return counts;
}

export function runOutcomesFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'apply-state', 'run_outcomes.jsonl');
}

/** Number of records currently in the ledger — the capture point a run
 * reports from (issue #560: "then stop and report" reads only THIS run's
 * records, not the whole file's history). */
export function countRunOutcomeRecords(file: string): number {
  if (!fs.existsSync(file)) return 0;
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0).length;
  } catch {
    return 0;
  }
}

/** The records appended after the captured position (newest last). A missing
 * or unreadable file reads as an empty slice — reporting never throws. */
export function readRunOutcomesSince(file: string, startRecord: number): RunOutcomeRecord[] {
  if (!fs.existsSync(file)) return [];
  let lines: string[];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch {
    return [];
  }
  const records: RunOutcomeRecord[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (startRecord > 0) {
      startRecord -= 1;
      continue;
    }
    try {
      const rec = JSON.parse(trimmed) as RunOutcomeRecord;
      if (rec && typeof rec.jobId === 'string' && typeof rec.outcome === 'string') {
        records.push(rec);
      }
    } catch {
      // torn write — that line is lost, the rest replays
    }
  }
  return records;
}

/** Append one record. Best-effort: a ledger failure never fails the run. */
export function appendRunOutcome(file: string, rec: Omit<RunOutcomeRecord, 't'>): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Leading newline: a kill mid-append can leave a torn fragment without a
    // trailing \n; without this guard the NEXT record glues onto it and two
    // records are lost instead of one. Recovery skips empty/corrupt lines.
    fs.appendFileSync(file, '\n' + JSON.stringify({ ...rec, t: Date.now() }) + '\n', 'utf8');
  } catch {
    // evidence layer only — never block the apply flow
  }
}
