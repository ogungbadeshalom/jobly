/**
 * Actify replication #3 — run-report card with failure taxonomy.
 * Pure derivation from an ApplicationRow[] snapshot + run metadata — no
 * Electron, no db, fully unit-testable (mirrors apply-run.ts conventions).
 *
 * The card answers "what happened in that run?" in one glance: outcome
 * counts, duration, the aggregated typed failure reasons, and the final
 * reason (completed | stopped | error, with crashed/hung sub-states).
 * Failure KINDS extend friendly-failure's copy with Actify's taxonomy.
 */
import type { ApplicationRow } from './apply-queue';
import { classifyTaxonomy, taxonomyOfKind } from './failure-taxonomy';

export type FailureKind =
  | 'already_applied'
  | 'limit_reached'
  | 'job_email'
  | 'login_wall'
  | 'captcha'
  | 'form_not_loaded'
  | 'bad_link'
  | 'timeout'
  | 'network'
  | 'crashed'
  | 'unknown';

/** Human label shown on the card ("Top failure reasons" list). */
export const FAILURE_LABELS: Record<FailureKind, string> = {
  already_applied: 'Already applied to this job',
  limit_reached: 'Application limit reached',
  job_email: 'Apply by email only',
  login_wall: 'Login wall',
  captcha: 'CAPTCHA',
  form_not_loaded: 'Application form did not load',
  bad_link: 'Broken job link',
  timeout: 'Page timed out',
  network: 'Connection problem',
  crashed: 'Browser window closed',
  unknown: 'Other errors'
};

type Rule = { test: RegExp; kind: FailureKind };

/**
 * Ordered rules — first match wins. Covers both the raw internal error
 * vocabulary (pre-friendly-failure strings) and the user-facing friendly
 * copy that reaches the row's `error` field (setState(jobId,'failed',
 * friendlyFailure(raw)) is what actually lands in the store).
 */
const RULES: Rule[] = [
  { test: /already applied/i, kind: 'already_applied' },
  { test: /limit reached|per company/i, kind: 'limit_reached' },
  { test: /apply (by|via) email|email-only|jobs@/i, kind: 'job_email' },
  { test: /login-?wall|sign in|log in required|linkedin excluded/i, kind: 'login_wall' },
  { test: /captcha/i, kind: 'captcha' },
  { test: /no form found|didn't load a form|did not load a form|could not fill any fields/i, kind: 'form_not_loaded' },
  { test: /looks broken|http\(s\) url/i, kind: 'bad_link' },
  { test: /timeout|timed out|took too long/i, kind: 'timeout' },
  { test: /net::|ERR_CONNECTION|ECONNREFUSED|ENOTFOUND|couldn't reach|check your connection/i, kind: 'network' },
  { test: /window closed|target closed|page closed|browser (has been )?closed|debug endpoint did not open/i, kind: 'crashed' }
];

export function classifyFailure(error: string): FailureKind {
  if (!error) return 'unknown';
  for (const rule of RULES) {
    if (rule.test.test(error)) return rule.kind;
  }
  return 'unknown';
}

/**
 * PR-J: an unknown-submit row is NEVER counted as success — its submit count
 * is unknown until a PR-C verification resolves it. `classifyTaxonomy`
 * (failure-taxonomy.ts) names the honest outcome: UNKNOWN_SUBMIT.
 */
export function countsAsSuccess(row: ApplicationRow): boolean {
  return row.state === 'submitted' || row.state === 'interview';
}

export interface RunReportCounts {
  /** Rows whose form fill completed (awaiting review, or submitted after). */
  filled: number;
  failed: number;
  /** Cancelled rows (the user's "don't apply" path). */
  skipped: number;
  /** submitted + interview (interview is a positive terminal post-submit). */
  submitted: number;
}

export interface FailureReasonCount {
  kind: FailureKind;
  count: number;
  /** PR-J: the design's taxonomy enum for this kind (free-form detail stays in `kind`). */
  taxonomy: ReturnType<typeof taxonomyOfKind>;
}

export interface RunReport {
  finalReason: 'completed' | 'stopped' | 'error';
  /** crashed | hung | null — refine `error`/`stopped` per Actify's taxonomy. */
  subState: 'crashed' | 'hung' | null;
  counts: RunReportCounts;
  /** Aggregated typed failure reasons, most frequent first. */
  failureReasons: FailureReasonCount[];
  durationLabel: string;
  title: string;
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

/**
 * Issue #283 D7: SQLite's datetime('now') writes UTC as
 * 'YYYY-MM-DD HH:MM:SS' with NO zone marker; Date.parse reads that as LOCAL
 * time, so on a UTC+1 machine every timestamp inflates by exactly 1h — run
 * reports showed "60m 1s" for seconds-long runs. Normalize the SQLite form
 * to an explicit UTC ISO string before parsing; ISO strings (with Z) and
 * epoch numbers pass through untouched. Garbage → NaN.
 */
export function parseDbTimestamp(v: string | number): number {
  if (typeof v === 'number') return v;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v)) {
    return Date.parse(v.replace(' ', 'T') + 'Z');
  }
  return Date.parse(v);
}

/**
 * Issue #283 D7: the run's started-at is the earliest updated_at among rows
 * that actually LEFT the queue (active or terminal) — never still-queued or
 * excluded rows, whose updated_at belongs to an earlier session's enqueue
 * (that stale timestamp is what stretched durations to ~60m). Returns NaN
 * when no row has left the queue.
 */
export function startedAtFromRows(rows: ApplicationRow[]): number {
  const times = rows
    .filter((r) => !r.excluded && r.state !== 'queued')
    .map((r) => parseDbTimestamp(r.updated_at))
    .filter((t) => !Number.isNaN(t));
  return times.length === 0 ? NaN : Math.min(...times);
}

/**
 * Build the terminal run report.
 * @param stopOrigin 'user' (global stop / cancels) | 'timeout' (hung) |
 *   'crashed' (browser death) | undefined (natural end).
 */
export function buildRunReport(
  rows: ApplicationRow[],
  opts: {
    startedAt: number;
    endedAt: number;
    stopOrigin?: 'user' | 'timeout' | 'crashed';
  }
): RunReport {
  const applicable = rows.filter((r) => !r.excluded);
  const failedRows = applicable.filter((r) => r.state === 'failed');
  const submittedCount = applicable.filter(
    (r) => r.state === 'submitted' || r.state === 'interview'
  ).length;
  const filledCount = applicable.filter(
    (r) => r.state === 'awaiting-review' || r.state === 'submitted' || r.state === 'interview'
  ).length;
  const cancelledCount = applicable.filter((r) => r.state === 'cancelled').length;
  const activeCount = applicable.filter(
    (r) => r.state === 'filling' || r.state === 'awaiting-review'
  ).length;
  const queuedCount = applicable.filter((r) => r.state === 'queued').length;

  const counts: RunReportCounts = {
    filled: filledCount,
    failed: failedRows.length,
    skipped: cancelledCount,
    submitted: submittedCount
  };

  // Aggregate typed failure reasons (most frequent first).
  const byKind = new Map<FailureKind, number>();
  for (const r of failedRows) {
    const kind = classifyFailure(r.error);
    byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  }
  const failureReasons = [...byKind.entries()]
    .map(([kind, count]) => ({ kind, count, taxonomy: taxonomyOfKind(kind) }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));

  // Final reason: stopped when work was still pending (user stop or hang);
  // error when the run ended with only failures and no user skips (per
  // Actify's clean-exit rule: nothing came of it → not a clean exit);
  // completed otherwise.
  const pending = queuedCount + activeCount;
  let finalReason: RunReport['finalReason'];
  let subState: RunReport['subState'] = null;
  if (pending > 0 || (counts.submitted === 0 && counts.failed === 0 && cancelledCount > 0)) {
    // Work was still pending, or the user stopped/skipped everything —
    // neither is a natural completion.
    finalReason = 'stopped';
    if (opts.stopOrigin === 'timeout') subState = 'hung';
  } else if (counts.submitted === 0 && counts.failed > 0 && cancelledCount === 0) {
    finalReason = 'error';
    if (opts.stopOrigin === 'crashed' || failureReasons.some((f) => f.kind === 'crashed')) {
      subState = 'crashed';
    }
  } else {
    finalReason = 'completed';
  }

  return {
    finalReason,
    subState,
    counts,
    failureReasons,
    durationLabel: formatDuration(opts.endedAt - opts.startedAt),
    title: 'Run report'
  };
}
