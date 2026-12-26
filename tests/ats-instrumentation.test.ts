import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { ApplyJournal } from '../src/main/apply-journal';
import { ApplyStore } from '../src/main/apply-queue';
import { fingerprintAts } from '../src/main/ats-recipes';
import { buildAtsReport } from '../scripts/apply-ats-report';
import type { JournalEntry } from '../src/main/apply-journal';

/**
 * Item 1 — per-ATS evidence baseline.
 *
 * "Success rate is low" is not a decision; "Workday fails at
 * waitForFormReady 80% of the time" is. Every apply-journal entry carries
 * the fingerprintAts(url) result, every ledger row carries it too (with a
 * migration backfill for legacy rows), and a report script aggregates the
 * journal into per-ATS attempts / submitted / failed / failed-step
 * breakdowns. The canary matrix (item 2) reads exactly this field to record
 * WHICH step fails per run.
 */

const dirs: string[] = [];
function tmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-ats-baseline-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('apply-journal: every entry carries the ATS fingerprint', () => {
  it('append({url}) stores fingerprintAts(url) on the entry', () => {
    const j = new ApplyJournal(tmpDir());
    j.append({
      jobId: 'j1',
      title: 'T',
      company: 'C',
      step: 'FAILED',
      result: 'failed',
      taxonomy: 'INFRA',
      detail: 'timeout',
      url: 'https://jobs.ashbyhq.com/tebi/44666d09/application'
    });
    const entries = j.read();
    expect(entries).toHaveLength(1);
    expect(entries[0].ats).toBe('ashby');
  });

  it('an entry without a url carries ats: null (historical lines stay honest)', () => {
    const j = new ApplyJournal(tmpDir());
    j.append({ jobId: 'j2', title: 'T', company: 'C', step: 'FAILED', result: 'failed', taxonomy: 'INFRA' });
    expect(j.read()[0].ats).toBeNull();
  });

  it('workday/smartrecruiters fingerprints land on the entry untouched', () => {
    const j = new ApplyJournal(tmpDir());
    j.append({ jobId: 'j3', title: 'T', company: 'C', step: 'FAILED', result: 'failed', taxonomy: 'INFRA', url: 'https://wd1.myworkdayjobs.com/en-US/careers/job/123' });
    j.append({ jobId: 'j4', title: 'T', company: 'C', step: 'SUBMITTED', result: 'submitted', taxonomy: null, url: 'https://jobs.smartrecruiters.com/Acme/1' });
    const [w, s] = j.read();
    expect(w.ats).toBe('workday');
    expect(s.ats).toBe('smartrecruiters');
  });
});

describe('fingerprintAts: the canary ATS set is recognizable', () => {
  it('bamboohr', () => {
    expect(fingerprintAts('https://careers.bamboohr.com/tebi/jobs/1')).toBe('bamboohr');
  });
  it('recruitee', () => {
    expect(fingerprintAts('https://tebi.recruitee.com/o/senior-engineer')).toBe('recruitee');
  });
  it('regression: the existing fingerprints are unchanged', () => {
    expect(fingerprintAts('https://boards.greenhouse.io/acme/jobs/1')).toBe('greenhouse');
    expect(fingerprintAts('https://jobs.ashbyhq.com/x/1')).toBe('ashby');
    expect(fingerprintAts('https://example.com/none')).toBe('unknown');
  });
});

describe('ledger: every application row carries its ATS', () => {
  it('enqueue stores fingerprintAts(url) on the row', async () => {
    const store = await ApplyStore.create(join(tmpDir(), 'apply.db'));
    store.enqueue({ id: 'j1', title: 'T', company: 'C', url: 'https://jobs.ashbyhq.com/x/1', source: 's' });
    store.enqueue({ id: 'j2', title: 'T', company: 'C', url: 'https://wd1.myworkdayjobs.com/en-US/x/job/2', source: 's' });
    const rows = store.list();
    expect(rows.find((r) => r.job_id === 'j1')?.ats).toBe('ashby');
    expect(rows.find((r) => r.job_id === 'j2')?.ats).toBe('workday');
    store.close();
  });

  it('migration backfills ats for legacy rows from their url', async () => {
    const require_ = createRequire(import.meta.url);
    const dir = tmpDir();
    const dbPath = join(dir, 'apply.db');
    const initSqlJs = (await import('sql.js')).default;
    const SQL = await initSqlJs({ locateFile: (f: string) => require_(join('sql.js/dist', f)) });
    const db = new SQL.Database();
    // A pre-ATS legacy table: the full CURRENT shape minus the ats column
    // (a real pre-ATS db carries the state CHECK — only the ats backfill is
    // under test here).
    db.run(`
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused','unknown-submit')),
        error TEXT NOT NULL DEFAULT '',
        excluded INTEGER NOT NULL DEFAULT 0,
        interview_preview TEXT NOT NULL DEFAULT '',
        fit_score INTEGER,
        ce_fit_score INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    db.run("INSERT INTO applications (job_id, title, company, url, source) VALUES ('legacy1', 'T', 'C', 'https://jobs.ashbyhq.com/x/9', 'ashby')");
    writeFileSync(dbPath, Buffer.from(db.export()));
    const store = await ApplyStore.create(dbPath);
    expect(store.list()[0].ats).toBe('ashby');
    store.close();
  });
});

describe('buildAtsReport: per-ATS attempts / submitted / failed / failed-step breakdown', () => {
  const entry = (over: Partial<JournalEntry> & { jobId: string }): JournalEntry => ({
    timestamp: '2026-12-26T00:00:00.000Z',
    title: 'T',
    company: 'C',
    step: 'FAILED',
    result: 'failed',
    taxonomy: null,
    ats: null,
    ...over
  });

  it('aggregates per ATS with distinct-job counts and the failing steps', () => {
    const entries: JournalEntry[] = [
      // workday job a1: failed at waitForFormReady (step entry) then terminal FAILED
      entry({ jobId: 'a1', ats: 'workday', step: 'waitForFormReady', result: 'failed', taxonomy: 'RECIPE_BROKEN' }),
      entry({ jobId: 'a1', ats: 'workday', step: 'FAILED', result: 'failed', taxonomy: 'INFRA' }),
      // workday job a2: submitted
      entry({ jobId: 'a2', ats: 'workday', step: 'SUBMITTED', result: 'submitted', taxonomy: null }),
      // greenhouse job a3: parked at the review gate (canary stop point)
      entry({ jobId: 'a3', ats: 'greenhouse', step: 'AWAITING_REVIEW', result: 'awaiting-review', taxonomy: null }),
      // unknown-ATS job a4: terminal failure with no step entry
      entry({ jobId: 'a4', ats: null, step: 'FAILED', result: 'failed', taxonomy: 'CAPTCHA_FAILED' })
    ];
    const rows = buildAtsReport(entries);
    const workday = rows.find((r) => r.ats === 'workday')!;
    expect(workday.attempts).toBe(2);
    expect(workday.submitted).toBe(1);
    expect(workday.failed).toBe(1);
    expect(workday.awaitingReview).toBe(0);
    expect(workday.failedSteps).toEqual([{ step: 'waitForFormReady', jobs: 1 }]);

    const greenhouse = rows.find((r) => r.ats === 'greenhouse')!;
    expect(greenhouse.attempts).toBe(1);
    expect(greenhouse.awaitingReview).toBe(1);

    const unknown = rows.find((r) => r.ats === 'unknown')!;
    expect(unknown.attempts).toBe(1);
    expect(unknown.failed).toBe(1);
    expect(unknown.failedSteps).toEqual([{ step: 'unspecified', jobs: 1 }]);
  });

  it('counts each failing STEP once per job and sorts the breakdown by volume', () => {
    const entries: JournalEntry[] = [
      entry({ jobId: 'b1', ats: 'workday', step: 'waitForFormReady', result: 'failed', taxonomy: 'RECIPE_BROKEN' }),
      entry({ jobId: 'b1', ats: 'workday', step: 'fillField', result: 'failed', taxonomy: 'RECIPE_BROKEN' }),
      entry({ jobId: 'b1', ats: 'workday', step: 'fillField', result: 'failed', taxonomy: 'RECIPE_BROKEN' }),
      entry({ jobId: 'b2', ats: 'workday', step: 'fillField', result: 'failed', taxonomy: 'RECIPE_BROKEN' }),
      entry({ jobId: 'b2', ats: 'workday', step: 'FAILED', result: 'failed', taxonomy: 'INFRA' })
    ];
    const workday = buildAtsReport(entries).find((r) => r.ats === 'workday')!;
    expect(workday.attempts).toBe(2);
    expect(workday.failed).toBe(2);
    expect(workday.failedSteps).toEqual([
      { step: 'fillField', jobs: 2 },
      { step: 'waitForFormReady', jobs: 1 }
    ]);
  });

  it('an empty journal produces an empty report', () => {
    expect(buildAtsReport([])).toEqual([]);
  });
});
