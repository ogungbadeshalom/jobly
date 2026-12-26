/**
 * Item 1 — per-ATS evidence baseline report.
 *
 * Turns "success rate is low" into "Workday fails at waitForFormReady 80% of
 * the time": aggregates apply-state/apply-journal.jsonl into per-ATS
 * attempts / submitted / failed / awaiting-review counts plus a failed-STEP
 * breakdown (distinct jobs per failing step, from the step-level entries the
 * shell journals for every tool_failed event).
 *
 * Usage (no deps, no build step):
 *   node --experimental-strip-types scripts/apply-ats-report.ts [journalPath]
 *
 * Default journal path: apply-state/apply-journal.jsonl (relative to cwd —
 * run from the app's userData dir, or pass the absolute path).
 * Leaf module: node:fs/node:path only. Legacy lines without `ats` bucket
 * under "unknown".
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { JournalEntry } from '../src/main/apply-journal';

export interface AtsReportRow {
  /** fingerprintAts(url) value, or 'unknown' for entries without one. */
  ats: string;
  /** Distinct jobs with any journal entry for this ATS. */
  attempts: number;
  /** Distinct jobs that reached `submitted`. */
  submitted: number;
  /** Distinct jobs whose submission record was corrected (r20d/#458). */
  corrected: number;
  /** Distinct jobs with any failed entry (step-level or terminal). */
  failed: number;
  /** Distinct jobs parked at the review gate (the canary stop point). */
  awaitingReview: number;
  /** Failed-step breakdown: distinct JOBS per failing step, sorted by volume. */
  failedSteps: Array<{ step: string; jobs: number }>;
}

/** Terminal entries use the uppercased STATE as step — never a "step". */
const TERMINAL_STEPS = new Set([
  'FAILED',
  'SUBMITTED',
  'UNKNOWN_SUBMIT',
  'AWAITING_REVIEW',
  'CANCELLED',
  'EXCLUDED-SKIP',
  'CORRECTED'
]);

interface AtsBucket {
  attempts: Set<string>;
  submitted: Set<string>;
  corrected: Set<string>;
  failed: Set<string>;
  awaitingReview: Set<string>;
  /** step → distinct job ids that failed there. */
  failedSteps: Map<string, Set<string>>;
}

function bucketFor(
  map: Map<string, AtsBucket>,
  ats: string | null | undefined
): AtsBucket {
  const key = ats ?? 'unknown';
  let b = map.get(key);
  if (!b) {
    b = {
      attempts: new Set(),
      submitted: new Set(),
      corrected: new Set(),
      failed: new Set(),
      awaitingReview: new Set(),
      failedSteps: new Map()
    };
    map.set(key, b);
  }
  return b;
}

/** Aggregate journal entries into per-ATS rows. Pure — tests pin it.
 * Job-level outcomes are NEWEST-WINS (the journal is append-only, so the
 * last entry per job is the truth): a job whose final entry is a #458
 * CORRECTION counts as corrected — never as submitted (the r20d false
 * positive must not inflate the success numbers). Step-level failures still
 * accumulate across the job's history for the failed-steps breakdown. */
export function buildAtsReport(entries: JournalEntry[]): AtsReportRow[] {
  const byAts = new Map<string, AtsBucket>();
  /** jobId → the LAST (newest) entry — append-only journal, newest wins. */
  const newest = new Map<string, JournalEntry>();
  for (const e of entries) {
    if (!e || typeof e !== 'object' || !e.jobId) continue;
    const b = bucketFor(byAts, e.ats);
    b.attempts.add(e.jobId);
    newest.set(e.jobId, e);
    if (e.result === 'failed' && !TERMINAL_STEPS.has(e.step)) {
      let jobs = b.failedSteps.get(e.step);
      if (!jobs) {
        jobs = new Set();
        b.failedSteps.set(e.step, jobs);
      }
      jobs.add(e.jobId);
    }
  }

  for (const [jobId, last] of newest) {
    const b = bucketFor(byAts, last.ats);
    if (last.result === 'submitted') b.submitted.add(jobId);
    else if (/corrected/i.test(last.result)) b.corrected.add(jobId);
    else if (last.result === 'failed') b.failed.add(jobId);
    else if (last.result === 'awaiting-review') b.awaitingReview.add(jobId);
  }

  const rows: AtsReportRow[] = [];
  for (const [ats, b] of byAts) {
    const failedSteps: Array<{ step: string; jobs: number }> = [...b.failedSteps]
      .map(([step, jobs]) => ({ step, jobs: jobs.size }))
      .sort((x, y) => y.jobs - x.jobs || x.step.localeCompare(y.step));
    // A job that failed outright with NO step entry (legacy lines, or a
    // failure outside the instrumented operations) — count it honestly.
    const stepJobs = new Set([...b.failedSteps.values()].flatMap((s) => [...s]));
    const unspecified = [...b.failed].filter((id) => !stepJobs.has(id)).length;
    if (unspecified > 0) {
      failedSteps.push({ step: 'unspecified', jobs: unspecified });
      failedSteps.sort((x, y) => y.jobs - x.jobs || x.step.localeCompare(y.step));
    }
    rows.push({
      ats,
      attempts: b.attempts.size,
      submitted: b.submitted.size,
      corrected: b.corrected.size,
      failed: b.failed.size,
      awaitingReview: b.awaitingReview.size,
      failedSteps
    });
  }
  return rows.sort((x, y) => y.attempts - x.attempts || x.ats.localeCompare(y.ats));
}

function main(): void {
  const file = process.argv[2] ?? join('apply-state', 'apply-journal.jsonl');
  if (!existsSync(file)) {
    console.error(`no apply journal at ${file}`);
    process.exit(1);
  }
  const entries: JournalEntry[] = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as JournalEntry);
  const rows = buildAtsReport(entries);
  if (rows.length === 0) {
    console.log('no apply-journal entries found');
    return;
  }
  const pad = (s: string, n: number) => s.padEnd(n);
  console.log(
    `${pad('ATS', 16)}${pad('attempts', 10)}${pad('submitted', 11)}${pad('corrected', 11)}${pad('failed', 8)}${pad('review', 8)}failed steps`
  );
  for (const r of rows) {
    const steps =
      r.failedSteps.length > 0
        ? r.failedSteps.map((f) => `${f.step}:${f.jobs}`).join(', ')
        : '—';
    console.log(
      `${pad(r.ats, 16)}${pad(String(r.attempts), 10)}${pad(String(r.submitted), 11)}${pad(
        String(r.corrected),
        11
      )}${pad(String(r.failed), 8)}${pad(String(r.awaitingReview), 8)}${steps}`
    );
  }
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('apply-ats-report.ts');
if (isMain) main();
