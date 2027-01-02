import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runVerdictSummary } from '../src/main/run-plain-words';
import { readRunOutcomesSince, type RunOutcomeRecord } from '../src/main/apply-run-outcomes';

const rec = (
  jobId: string,
  company: string,
  outcome: RunOutcomeRecord['outcome'],
  reason = ''
): RunOutcomeRecord => ({
  t: 0,
  jobId,
  title: `${company} role`,
  company,
  outcome,
  reason
});

describe('runVerdictSummary — the plain-words run report', () => {
  it('a mixed run says how many went through, and names the failures with their reasons', () => {
    const records = [
      ...Array.from({ length: 7 }, (_, i) => rec(`s${i}`, `Company${i}`, 'submitted')),
      rec('f1', 'Amazon', 'failed', 'the page never loaded'),
      rec('f2', 'Google', 'failed', 'the captcha could not be solved'),
      rec('k1', 'Netflix', 'skipped', 'already applied')
    ];
    const summary = runVerdictSummary(records);
    expect(summary).toMatch(/7 of 10 went through/i);
    expect(summary).toMatch(/Amazon/i);
    expect(summary).toMatch(/the page never loaded/i);
    expect(summary).toMatch(/Google/i);
    expect(summary).toMatch(/captcha/i);
    expect(summary).toMatch(/1 skipped/i);
    expect(summary).toMatch(/Applications panel/i);
  });

  it('a clean run says everything went through and names nothing as failed', () => {
    const records = [rec('a', 'Stripe', 'submitted'), rec('b', 'Linear', 'submitted'), rec('c', 'Vercel', 'submitted')];
    const summary = runVerdictSummary(records);
    expect(summary).toMatch(/All 3 went through/i);
    expect(summary).not.toMatch(/failed/i);
  });

  it('an empty run stays honest — nothing applied', () => {
    expect(runVerdictSummary([])).toMatch(/no applications yet|nothing was applied/i);
  });

  it('a stopped run reports the partial verdict, not a fake completion', () => {
    const records = [rec('a', 'Stripe', 'submitted'), rec('b', 'Linear', 'failed', 'timeout')];
    const summary = runVerdictSummary(records, { stopped: true, planned: 10 });
    expect(summary).toMatch(/stopped/i);
    expect(summary).toMatch(/1 of 10 went through/i);
    expect(summary).toMatch(/Linear/i);
    expect(summary).toMatch(/timeout/i);
  });
});

describe('readRunOutcomesSince — the run slice of the ledger', () => {
  it('reads only the records appended after the captured line position', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-run-slice-'));
    try {
      const file = join(dir, 'run_outcomes.jsonl');
      writeFileSync(
        file,
        '\n' +
          JSON.stringify({ t: 1, jobId: 'old', title: 'Old role', company: 'Old Co', outcome: 'submitted', reason: '' }) +
          '\n',
        'utf8'
      );
      // The run starts after 1 record (the capture point).
      expect(readRunOutcomesSince(file, 1).map((r) => r.jobId)).toEqual([]);
      appendFileSync(
        file,
        JSON.stringify({ t: 2, jobId: 'new1', title: 'New role', company: 'New Co', outcome: 'failed', reason: 'timeout' }) +
          '\n' +
          JSON.stringify({ t: 3, jobId: 'new2', title: 'Newer role', company: 'Newer Co', outcome: 'submitted', reason: '' }) +
          '\n',
        'utf8'
      );
      const slice = readRunOutcomesSince(file, 1);
      expect(slice.map((r) => r.jobId)).toEqual(['new1', 'new2']);
      // A missing file reads as an empty slice, never a throw.
      expect(readRunOutcomesSince(join(dir, 'missing.jsonl'), 0)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
