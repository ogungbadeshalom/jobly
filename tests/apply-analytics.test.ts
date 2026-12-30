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
import { buildApplyAnalytics, type LedgerRowView } from '../src/main/apply-analytics';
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
/**
 * PR 2 (the analytics surface): the store-row → LedgerRowView mapper the
 * `analytics:apply` IPC handler uses. The apply-store row carries nullable
 * ats and free-shape extras; the mapper must coerce the exact LedgerRowView
 * shape (ats null-coalesced, error/timestamps defaulted) so the aggregator
 * only ever sees its declared input.
 */
import { ledgerRowToView } from '../src/main/apply-analytics';

describe('ledgerRowToView — the apply-store row mapping for the IPC surface', () => {
  it('maps a full apply-store row to the LedgerRowView shape', () => {
    const row = {
      id: 'j1',
      title: 'QA Engineer',
      company: 'Rentman',
      ats: 'arbeitnow',
      state: 'submitted',
      error: '',
      created_at: '2026-12-30T00:00:00Z',
      updated_at: '2026-12-30T00:06:00Z',
      url: 'https://example/apply',
      extra: 'ignored'
    };
    expect(ledgerRowToView(row)).toEqual({
      title: 'QA Engineer',
      company: 'Rentman',
      ats: 'arbeitnow',
      state: 'submitted',
      error: '',
      created_at: '2026-12-30T00:00:00Z',
      updated_at: '2026-12-30T00:06:00Z'
    });
  });

  it('coerces nullable/missing fields (ats null, empty error + timestamps)', () => {
    const row = { title: 'T', company: 'C', state: 'failed' };
    expect(ledgerRowToView(row)).toEqual({
      title: 'T',
      company: 'C',
      ats: null,
      state: 'failed',
      error: '',
      created_at: '',
      updated_at: ''
    });
  });

  it('the mapped views feed buildApplyAnalytics directly (the wiring contract: journal → outcomes, mapped ledger → time)', () => {
    const rows = [
      { title: 'A', company: 'C1', ats: 'greenhouse', state: 'submitted', created_at: '2026-12-30T00:00:00Z', updated_at: '2026-12-30T00:05:00Z' },
      { title: 'B', company: 'C2', ats: 'greenhouse', state: 'failed', created_at: '2026-12-30T01:00:00Z', updated_at: '2026-12-30T01:02:00Z' }
    ];
    const entries: JournalEntry[] = [
      entry({ jobId: 'j1', result: 'submitted', ats: 'greenhouse' }),
      entry({ jobId: 'j2', result: 'failed', ats: 'greenhouse', taxonomy: 'CAPTCHA_FAILED' })
    ];
    const a = buildApplyAnalytics(entries, rows.map(ledgerRowToView));
    const gh = a.byPlatform['greenhouse'];
    expect(gh.attempts).toBe(2);
    expect(gh.submitted).toBe(1);
    expect(gh.failed).toBe(1);
    expect(gh.time).toMatchObject({ avgMs: 3.5 * 60_000 });
    expect(a.failureReasons).toEqual([{ reason: 'CAPTCHA_FAILED', count: 1 }]);
  });
});
