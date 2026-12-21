import { describe, it, expect } from 'vitest';
import { classifyFailure, buildRunReport, formatDuration } from '../src/main/run-report';
import type { ApplicationRow } from '../src/main/apply-queue';

/**
 * Actify replication #3 — run-report card with failure taxonomy.
 * Pure derivation from an ApplicationRow[] snapshot + run metadata — no
 * Electron, no db, fully unit-testable (mirrors apply-run.ts conventions).
 */

function row(over: Partial<ApplicationRow>): ApplicationRow {
  return {
    id: 1,
    job_id: 'j1',
    title: 'Engineer',
    company: 'Acme',
    url: 'https://x/1',
    source: 'greenhouse',
    state: 'queued',
    error: '',
    excluded: 0,
    interview_preview: '',
    fitScore: null,
    created_at: '',
    updated_at: '',
    ...over
  };
}

describe('classifyFailure', () => {
  it('maps known error vocab to typed kinds', () => {
    expect(classifyFailure('LinkedIn excluded from apply runs (login-wall) — apply on the company site instead')).toBe('login_wall');
    expect(classifyFailure('CAPTCHA detected — solve it in the browser window, then continue')).toBe('captcha');
    expect(classifyFailure("This application page didn't load a form — try again or skip.")).toBe('form_not_loaded');
    expect(classifyFailure('You have already applied to this role.')).toBe('already_applied');
    expect(classifyFailure('Application limit reached for this company')).toBe('limit_reached');
    expect(classifyFailure('jobs@example.com — apply by email')).toBe('job_email');
  });

  it('passes friendly-failure copy through to the right kinds', () => {
    expect(classifyFailure('This application page took too long to load — try again or skip it.')).toBe('timeout');
    expect(classifyFailure("Couldn't reach this application page — check your connection and retry.")).toBe('network');
    expect(classifyFailure('The application window closed unexpectedly — retry to continue.')).toBe('crashed');
    expect(classifyFailure('This job link looks broken — skip it and try the next one.')).toBe('bad_link');
  });

  it('falls back to unknown', () => {
    expect(classifyFailure('')).toBe('unknown');
    expect(classifyFailure('Something went wrong filling this application — retry, or skip it for now.')).toBe('unknown');
  });
});

describe('buildRunReport', () => {
  it('reports a completed run with counts and no failures', () => {
    const rows = [
      row({ job_id: 'j1', state: 'submitted' }),
      row({ job_id: 'j2', state: 'interview' })
    ];
    const report = buildRunReport(rows, { startedAt: Date.now() - 65_000, endedAt: Date.now() });
    expect(report.finalReason).toBe('completed');
    expect(report.counts).toEqual({ filled: 2, failed: 0, skipped: 0, submitted: 2 });
    expect(report.failureReasons).toEqual([]);
    expect(report.durationLabel).toBe('1m 5s');
  });

  it('reports an all-cancelled run as stopped (the user ended it)', () => {
    const rows = [row({ job_id: 'j1', state: 'cancelled' })];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 10_000 });
    expect(report.finalReason).toBe('stopped');
    expect(report.counts.skipped).toBe(1);
  });

  it('reports a stopped run (queued rows excluded, cancelled = stopped)', () => {
    const rows = [
      row({ job_id: 'j1', state: 'submitted' }),
      row({ job_id: 'j2', state: 'failed', error: 'CAPTCHA detected — solve it in the browser window, then continue' }),
      row({ job_id: 'j3', state: 'cancelled' }),
      row({ job_id: 'j4', state: 'queued' })
    ];
    const report = buildRunReport(rows, { startedAt: Date.now() - 10_000, endedAt: Date.now(), stopOrigin: 'user' });
    expect(report.finalReason).toBe('stopped');
    expect(report.counts).toEqual({ filled: 1, failed: 1, skipped: 1, submitted: 1 });
    expect(report.failureReasons).toEqual([{ kind: 'captcha', count: 1, taxonomy: 'CAPTCHA_FAILED' }]);
  });

  it('reports an error run with crashed sub-state when nothing succeeded', () => {
    const rows = [
      row({ job_id: 'j1', state: 'failed', error: 'the browser debug endpoint did not open' }),
      row({ job_id: 'j2', state: 'failed', error: 'The application window closed unexpectedly — retry to continue.' })
    ];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 50_000 });
    expect(report.finalReason).toBe('error');
    expect(report.subState).toBe('crashed');
    // Both failures classify as crashed (window closed ≈ browser death).
    expect(report.failureReasons).toEqual([{ kind: 'crashed', count: 2, taxonomy: 'INFRA' }]);
  });

  it('reports hung sub-state when the run timed out with rows stuck active', () => {
    const rows = [
      row({ job_id: 'j1', state: 'filling' }),
      row({ job_id: 'j2', state: 'queued' })
    ];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 50_000, stopOrigin: 'timeout' });
    expect(report.finalReason).toBe('stopped');
    expect(report.subState).toBe('hung');
    expect(report.counts.skipped).toBe(0);
  });

  it('aggregates the top failure reasons in descending order', () => {
    const rows = [
      row({ job_id: 'j1', state: 'failed', error: 'You have already applied to this role.' }),
      row({ job_id: 'j2', state: 'failed', error: 'You have already applied again.' }),
      row({ job_id: 'j3', state: 'failed', error: "This application page didn't load a form — try again or skip." }),
      row({ job_id: 'j4', state: 'failed', error: "This application page didn't load a form — try again or skip." }),
      row({ job_id: 'j5', state: 'failed', error: "This application page didn't load a form — try again or skip." })
    ];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 50_000 });
    // All-failed, nothing submitted, nothing user-skipped → an error run
    // (nothing came of it — Actify's clean-exit rule), not a completion.
    expect(report.finalReason).toBe('error');
    expect(report.failureReasons).toEqual([
      { kind: 'form_not_loaded', count: 3, taxonomy: 'RECIPE_BROKEN' },
      { kind: 'already_applied', count: 2, taxonomy: 'DUPLICATE' }
    ]);
  });

  it('uses the friendly copy for failed rows, never the raw error', () => {
    const rows = [row({ job_id: 'j1', state: 'failed', error: 'net::ERR_NAME_NOT_RESOLVED at xyz' })];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 5_000 });
    expect(report.failureReasons).toEqual([{ kind: 'network', count: 1, taxonomy: 'INFRA' }]);
  });

  it('skipped counts cancelled rows only', () => {
    const rows = [
      row({ job_id: 'j1', state: 'cancelled' }),
      row({ job_id: 'j2', state: 'failed' }),
      row({ job_id: 'j3', state: 'queued' }),
      row({ job_id: 'j4', state: 'filling' })
    ];
    const report = buildRunReport(rows, { startedAt: 0, endedAt: 1_000 });
    expect(report.counts).toEqual({ filled: 0, failed: 1, skipped: 1, submitted: 0 });
  });
});

describe('formatDuration', () => {
  it('formats seconds and minutes', () => {
    expect(formatDuration(45_000)).toBe('45s');
    expect(formatDuration(65_000)).toBe('1m 5s');
    expect(formatDuration(120_000)).toBe('2m 0s');
    expect(formatDuration(1_000)).toBe('1s');
    expect(formatDuration(0)).toBe('0s');
  });
});

describe('issue #283 D7 — run started-at derivation from SQLite timestamps', () => {
  // SQLite datetime('now') writes UTC as 'YYYY-MM-DD HH:MM:SS' with NO zone
  // marker. A naive Date.parse reads it as LOCAL time, so on a UTC+1 machine
  // every timestamp inflates by exactly 1h — the QA repro (60m 1s / 63m 45s
  // for seconds-long runs). The parser must read the same wall-clock as UTC.
  it('parses SQLite datetime strings as UTC, not local time', async () => {
    const { parseDbTimestamp } = await import('../src/main/run-report');
    const utc = Date.UTC(2026, 11, 19, 10, 0, 0);
    expect(parseDbTimestamp('2026-12-19 10:00:00')).toBe(utc);
    // ISO form (with Z) still parses exactly.
    expect(parseDbTimestamp('2026-12-19T10:00:00Z')).toBe(utc);
    // Garbage → NaN, as Date.parse would.
    expect(Number.isNaN(parseDbTimestamp('not a date'))).toBe(true);
  });

  // The run's started-at must come from rows that actually LEFT the queue
  // (terminal/active states). Rows still queued with an older updated_at
  // (e.g. enqueued by a previous session) are not part of this run — Math.min
  // over ALL rows is what stretched the QA run's duration to ~60m.
  it('startedAtFromRows ignores still-queued and excluded rows', async () => {
    const { startedAtFromRows } = await import('../src/main/run-report');
    const old = '2026-12-01 09:00:00'; // previous session's queued row
    const run = '2026-12-19 10:00:00';
    const rows = [
      { ...row({ job_id: 'old', state: 'queued', updated_at: old }) },
      { ...row({ job_id: 'a', state: 'submitted', updated_at: run }) },
      { ...row({ job_id: 'b', state: 'failed', updated_at: '2026-12-19 10:00:05', excluded: 1 }) }
    ];
    const started = startedAtFromRows(rows);
    expect(started).toBe(Date.UTC(2026, 11, 19, 10, 0, 0));
  });

  it('startedAtFromRows returns NaN when nothing left the queue', async () => {
    const { startedAtFromRows } = await import('../src/main/run-report');
    const rows = [row({ job_id: 'q', state: 'queued', updated_at: '2026-12-19 10:00:00' })];
    expect(Number.isNaN(startedAtFromRows(rows))).toBe(true);
  });
});
