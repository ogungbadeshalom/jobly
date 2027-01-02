/**
 * Issue #528 — analytics metrics aggregator (quality-program axis 4).
 *
 * Turns the two EXISTING local stores — the apply journal (apply-journal.jsonl,
 * per-attempt entries) and the ledger (per-row verdicts + timestamps) — into
 * user-facing analytics. Pure + dependency-injected; nothing novel is captured,
 * nothing leaves the machine, no telemetry.
 *
 * The per-platform outcome accounting reuses the same newest-wins terminal logic
 * as scripts/apply-ats-report.ts buildAtsReport (kept in sync, not duplicated
 * wholesale — this adds unknown-submit / needs-you / success-rate, a #534
 * taxonomy failure-reason breakdown, and time-per-application from the ledger).
 */

import type { JournalEntry } from './apply-journal';
import type { FailureTaxonomy } from './failure-taxonomy';

/** The subset of a ledger row the aggregator needs. */
export interface LedgerRowView {
  title: string;
  company: string;
  ats: string | null;
  state: string;
  error: string;
  created_at: string;
  updated_at: string;
}

export interface PlatformMetrics {
  ats: string;
  attempts: number;
  submitted: number;
  unknownSubmit: number;
  failed: number;
  needsYou: number;
  /**
   * Issue #558 §2: rows auto-SKIPPED before any attempt (the fit gate's
   * `fit_below_threshold`, captcha skips) — never counted as attempts.
   */
  skipped: number;
  /** submitted / attempts, 0–1. */
  successRate: number;
  /** time-per-application (queue → last verdict) from the ledger. */
  time: { avgMs: number; minMs: number; maxMs: number } | null;
}

export interface FailureReasonCount {
  reason: string;
  count: number;
}

export interface ApplyAnalytics {
  /** Per-platform metrics, sorted by attempts desc. */
  byPlatform: Record<string, PlatformMetrics>;
  totalAttempts: number;
  /** Failure-reason breakdown grouped by the #534 class-aware taxonomy. */
  failureReasons: FailureReasonCount[];
}

type Bucket = {
  submitted: Set<string>;
  unknownSubmit: Set<string>;
  failed: Set<string>;
  needsYou: Set<string>;
  /** Issue #558 §2: auto-skipped rows (fit gate, captcha) — never attempts. */
  skipped: Set<string>;
};

const NEEDS_YOU = new Set(['awaiting-review', 'paused']);

/** Newest-wins per job: the append-only journal's last entry for a job is the truth. */
function newestPerJob(entries: JournalEntry[]): Map<string, JournalEntry> {
  const newest = new Map<string, JournalEntry>();
  for (const e of entries) {
    if (!e || typeof e !== 'object' || !e.jobId) continue;
    newest.set(e.jobId, e);
  }
  return newest;
}

/** Group terminal outcomes into per-platform buckets. */
function bucketOutcomes(entries: JournalEntry[]): {
  byAts: Map<string, Bucket>;
  allFailedTaxonomies: Array<FailureTaxonomy | null>;
} {
  const byAts = new Map<string, Bucket>();
  const allFailedTaxonomies: Array<FailureTaxonomy | null> = [];
  for (const [, last] of newestPerJob(entries)) {
    const ats = last.ats ?? 'unknown';
    let b = byAts.get(ats);
    if (!b) {
      b = { submitted: new Set(), unknownSubmit: new Set(), failed: new Set(), needsYou: new Set(), skipped: new Set() };
      byAts.set(ats, b);
    }
    const r = last.result ?? '';
    if (r === 'submitted' && !/corrected/i.test(r)) b.submitted.add(last.jobId);
    else if (r === 'unknown-submit') b.unknownSubmit.add(last.jobId);
    else if (r === 'failed') {
      b.failed.add(last.jobId);
      allFailedTaxonomies.push(last.taxonomy ?? null);
    } else if (r === 'skipped') {
      // Issue #558 §2: skipped rows feed the reason breakdown (e.g.
      // FIT_BELOW_THRESHOLD) but stay OUT of the attempt counts.
      b.skipped.add(last.jobId);
      allFailedTaxonomies.push(last.taxonomy ?? null);
    } else if (NEEDS_YOU.has(r)) b.needsYou.add(last.jobId);
  }
  return { byAts, allFailedTaxonomies };
}

function timeMetrics(ledger: LedgerRowView[]): {
  perAts: Map<string, { avgMs: number; minMs: number; maxMs: number }>;
} {
  const perAts = new Map<string, { sum: number; min: number; max: number; n: number }>();
  for (const row of ledger) {
    if (!row || typeof row !== 'object') continue;
    const t0 = Date.parse(row.created_at ?? '');
    const t1 = Date.parse(row.updated_at ?? '');
    if (!isFinite(t0) || !isFinite(t1) || t1 < t0) continue;
    const dur = t1 - t0;
    const ats = row.ats ?? 'unknown';
    let acc = perAts.get(ats);
    if (!acc) {
      acc = { sum: 0, min: Infinity, max: 0, n: 0 };
      perAts.set(ats, acc);
    }
    acc.sum += dur;
    acc.min = Math.min(acc.min, dur);
    acc.max = Math.max(acc.max, dur);
    acc.n += 1;
  }
  const out = new Map<string, { avgMs: number; minMs: number; maxMs: number }>();
  for (const [ats, acc] of perAts) {
    if (acc.n === 0) continue;
    out.set(ats, { avgMs: Math.round(acc.sum / acc.n), minMs: acc.min, maxMs: acc.max });
  }
  return { perAts: out };
}

export function buildApplyAnalytics(
  entries: JournalEntry[],
  ledger: LedgerRowView[]
): ApplyAnalytics {
  const { byAts, allFailedTaxonomies } = bucketOutcomes(entries);
  const { perAts } = timeMetrics(ledger);

  const platforms: Record<string, PlatformMetrics> = {};
  // Seed from time metrics first so a platform with ledger rows but no journal
  // entries (or time-only data) still surfaces.
  for (const ats of perAts.keys()) {
    platforms[ats] = {
      ats,
      attempts: 0,
      submitted: 0,
      unknownSubmit: 0,
      failed: 0,
      needsYou: 0,
      skipped: 0,
      successRate: 0,
      time: { avgMs: perAts.get(ats)!.avgMs, minMs: perAts.get(ats)!.minMs, maxMs: perAts.get(ats)!.maxMs },
    };
  }
  for (const [ats, b] of byAts) {
    const attempts = b.submitted.size + b.unknownSubmit.size + b.failed.size + b.needsYou.size;
    const existing = platforms[ats];
    if (!existing) {
      platforms[ats] = {
        ats,
        attempts,
        submitted: b.submitted.size,
        unknownSubmit: b.unknownSubmit.size,
        failed: b.failed.size,
        needsYou: b.needsYou.size,
        skipped: b.skipped.size,
        successRate: attempts === 0 ? 0 : b.submitted.size / attempts,
        time: perAts.get(ats)
          ? { avgMs: perAts.get(ats)!.avgMs, minMs: perAts.get(ats)!.minMs, maxMs: perAts.get(ats)!.maxMs }
          : null,
      };
    } else {
      existing.attempts += attempts;
      existing.submitted += b.submitted.size;
      existing.unknownSubmit += b.unknownSubmit.size;
      existing.failed += b.failed.size;
      existing.needsYou += b.needsYou.size;
      existing.skipped += b.skipped.size;
      existing.successRate =
        existing.attempts === 0 ? 0 : existing.submitted / existing.attempts;
    }
  }

  const reasonCounts = new Map<string, number>();
  for (const t of allFailedTaxonomies) {
    const key = t ?? 'unknown';
    reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
  }
  const failureReasons: FailureReasonCount[] = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  return {
    byPlatform: platforms,
    totalAttempts: Object.values(platforms).reduce((n, p) => n + p.attempts, 0),
    failureReasons,
  };
}

/** The minimum a caller needs to feed `assembleFromStore` (an ApplyStore row). */
export interface LedgerSourceRow {
  title: string;
  company: string;
  ats: string | null;
  state: string;
  error: string;
  created_at: string;
  updated_at: string;
}

/** Map a ledger store row to the view the aggregator consumes (pure). */
export function toLedgerViews(rows: LedgerSourceRow[]): LedgerRowView[] {
  return rows
    .filter((r) => r && typeof r === 'object')
    .map((r) => ({
      title: r.title,
      company: r.company,
      ats: r.ats ?? null,
      state: r.state,
      error: r.error,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
}

/** Assembly over BOTH stores: journal entries + ledger rows → analytics. Pure. */
export function assembleFromStore(
  entries: JournalEntry[],
  ledgerRows: LedgerSourceRow[]
): ApplyAnalytics {
  return buildApplyAnalytics(entries, toLedgerViews(ledgerRows));
}

/** Per-attempt fill coverage (the follow-up capture — local journal only). */
export interface FillCoverage {
  found: number;
  filled: number;
  missed: number;
}

/**
 * The fill-coverage capture (quality-program follow-up): from the scraped field
 * count and the filled field ids, compute found/filled/missed. Pure — `missed`
 * is never negative (a fill count exceeding the scraped set clamps to 0).
 */
export function computeFillCoverage(
  scrapeFieldCount: number,
  filledIds: string[],
  _fieldSpace: Array<{ id: string }>
): FillCoverage {
  const found = Math.max(0, scrapeFieldCount);
  const filled = Math.min(found, filledIds.length);
  return { found, filled, missed: Math.max(0, found - filled) };
}