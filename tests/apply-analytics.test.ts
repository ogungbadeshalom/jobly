/**
 * Analytics metrics aggregator — quality-program axis 4 (#528-continued).
 *
 * Pure + dependency-injected over the two existing stores (the apply journal +
 * the ledger), reusing the per-ATS accounting from scripts/apply-ats-report.ts
 * (never duplicated). Produces the user-facing metrics: per-platform
 * submitted/unknown-submit/failed/needs-you + success rate, a failure-reason
 * breakdown by the #534 class-aware taxonomy, time-per-application, and
 * attempts-per-platform.
 */
import { describe, it, expect } from 'vitest';
import { buildApplyAnalytics, toLedgerViews, assembleFromStore, computeFillCoverage, type LedgerRowView } from '../src/main/apply-analytics';
import type { JournalEntry } from '../src/main/apply-journal';

function entry(over: Partial<JournalEntry> & { jobId: string }): JournalEntry {
  return {
    timestamp: '2026-12-30T00:00:00.000Z',
    title: 'Engineer',
    company: 'Acme',
    step: 'SUBMITTED',
    result: 'submitted',
    taxonomy: null,
    ats: 'greenhouse',
    ...over,
  };
}

function ledgerRow(over: Partial<LedgerRowView> & { jobId: string }): LedgerRowView {
  return {
    title: 'Engineer',
    company: 'Acme',
    ats: 'greenhouse',
    state: 'submitted',
    error: '',
    created_at: '2026-12-30T00:00:00Z',
    updated_at: '2026-12-30T00:05:00Z', // 5 min
    ...over,
  };
}

describe('buildApplyAnalytics — per-platform success + attempts', () => {
  it('groups outcomes by platform (submitted/unknown-submit/failed/needs-you)', () => {
    const entries: JournalEntry[] = [
      entry({ jobId: 'a', ats: 'greenhouse', result: 'submitted', step: 'SUBMITTED' }),
      entry({ jobId: 'b', ats: 'greenhouse', result: 'failed', step: 'FAILED', taxonomy: 'CAPTCHA_FAILED' }),
      entry({ jobId: 'c', ats: 'ashby', result: 'unknown-submit', step: 'UNKNOWN_SUBMIT' }),
      entry({ jobId: 'd', ats: 'ashby', result: 'awaiting-review', step: 'AWAITING_REVIEW' }),
    ];
    const a = buildApplyAnalytics(entries, []);
    const gh = a.byPlatform['greenhouse'];
    expect(gh).toMatchObject({ attempts: 2, submitted: 1, failed: 1, unknownSubmit: 0, needsYou: 0, successRate: 0.5 });
    const ash = a.byPlatform['ashby'];
    expect(ash).toMatchObject({ attempts: 2, submitted: 0, failed: 0, unknownSubmit: 1, needsYou: 1, successRate: 0 });
  });

  it('counts attempts-per-platform and rejects empty/garbage entries', () => {
    const entries: JournalEntry[] = [
      entry({ jobId: 'a', ats: 'workday', result: 'submitted' }),
      entry({ jobId: 'b', ats: 'workday', result: 'failed', step: 'FAILED' }),
      { jobId: '', title: 'bad', company: 'x', step: '', result: '', taxonomy: null, ats: null } as JournalEntry,
    ];
    const a = buildApplyAnalytics(entries, []);
    expect(a.byPlatform['workday'].attempts).toBe(2);
    expect(a.totalAttempts).toBe(2);
  });
});

describe('buildApplyAnalytics — failure-reason breakdown (#534 taxonomy)', () => {
  it('groups failures by the class-aware taxonomy', () => {
    const entries: JournalEntry[] = [
      entry({ jobId: 'a', result: 'failed', step: 'FAILED', taxonomy: 'CAPTCHA_FAILED' }),
      entry({ jobId: 'b', result: 'failed', step: 'FAILED', taxonomy: 'CAPTCHA_FAILED' }),
      entry({ jobId: 'c', result: 'failed', step: 'FAILED', taxonomy: 'SESSION_AUTH' }),
    ];
    const a = buildApplyAnalytics(entries, []);
    expect(a.failureReasons).toEqual([
      { reason: 'CAPTCHA_FAILED', count: 2 },
      { reason: 'SESSION_AUTH', count: 1 },
    ]);
  });

  it('counts failures with no taxonomy under an unknown bucket', () => {
    const a = buildApplyAnalytics([entry({ jobId: 'z', result: 'failed', step: 'FAILED', taxonomy: null })], []);
    expect(a.failureReasons).toContainEqual({ reason: 'unknown', count: 1 });
  });
});

describe('buildApplyAnalytics — time-per-application (queue → verdict)', () => {
  it('computes avg/min/max duration per platform from ledger created_at→updated_at', () => {
    const ledger: LedgerRowView[] = [
      ledgerRow({ jobId: 'a', ats: 'greenhouse', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:01:00Z' }), // 1 min
      ledgerRow({ jobId: 'b', ats: 'greenhouse', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:09:00Z' }), // 9 min
    ];
    const a = buildApplyAnalytics([], ledger);
    const gh = a.byPlatform['greenhouse'];
    expect(gh.time).toMatchObject({ avgMs: 5 * 60_000, minMs: 60_000, maxMs: 9 * 60_000 });
  });

  it('handles ledger rows without a usable created_at (legacy)', () => {
    const ledger: LedgerRowView[] = [ledgerRow({ jobId: 'x', created_at: '' })];
    const a = buildApplyAnalytics([], ledger);
    expect(a.totalAttempts).toBe(0);
  });
});
describe('toLedgerViews / assembleFromStore — store assembly (PR 2)', () => {
  it('maps ApplyStore rows to ledger views, dropping non-rows', () => {
    const views = toLedgerViews([
      { title: 'E', company: 'A', ats: 'greenhouse', state: 'submitted', error: '', created_at: 'd', updated_at: 'u' },
      null as unknown as Parameters<typeof toLedgerViews>[0][number],
    ]);
    expect(views).toHaveLength(1);
    expect(views[0]).toMatchObject({ title: 'E', company: 'A', ats: 'greenhouse', state: 'submitted' });
  });

  it('assembleFromStore combines journal outcomes + ledger timing', () => {
    const journal: JournalEntry[] = [
      entry({ jobId: 'a', ats: 'workday', result: 'submitted', step: 'SUBMITTED' }),
    ];
    const rows = [
      { title: 'E', company: 'A', ats: 'workday', state: 'submitted', error: '', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:03:00Z' },
    ];
    const a = assembleFromStore(journal, rows);
    expect(a.byPlatform['workday']).toMatchObject({ attempts: 1, submitted: 1 });
    expect(a.byPlatform['workday'].time).toMatchObject({ avgMs: 3 * 60_000 });
  });
});

describe('computeFillCoverage — the fill-coverage capture (follow-up)', () => {
  it('computes found/filled/missed from scrape count + answered field ids', () => {
    const cov = computeFillCoverage(5, ['f1', 'f2'], [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }]);
    expect(cov).toEqual({ found: 5, filled: 2, missed: 3 });
  });

  it('missed is never negative when filled exceeds the scraped set (edge)', () => {
    const cov = computeFillCoverage(3, ['f1', 'f2', 'f3', 'f4'], [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }]);
    expect(cov.missed).toBe(0);
  });
});
