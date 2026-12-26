import { describe, it, expect } from 'vitest';
import { buildAtsReport } from '../scripts/apply-ats-report';

/**
 * The per-ATS report aggregates apply-journal.jsonl into honest counts.
 * The r20d/r21 integrity case is the test data: a FALSE `submitted` claim
 * (the Ashby form never posted) later CORRECTED via #458. The correction
 * must un-count the false positive — the ledger's newest-wins reversal
 * convention, applied to the journal replay. Silent inflation is the
 * analytics defect this suite pins.
 */

const J = (
  jobId: string,
  step: string,
  result: string,
  ats = 'ashby'
): { jobId: string; step: string; result: string; ats: string } => ({
  jobId,
  step,
  result,
  ats
});

describe('buildAtsReport — correction integrity (r20d + #458)', () => {
  it('a corrected false positive counts as corrected — never as submitted', () => {
    const entries = [
      J('j1', 'OPENING', 'opening'),
      J('j1', 'FILL_FIELDS', 'fill'),
      J('j1', 'SUBMITTED', 'submitted'), // the r20d false claim
      J('j1', 'CORRECTED', 'corrected — not submitted') // the #458 correction
    ];
    const rows = buildAtsReport(entries);
    expect(rows).toHaveLength(1);
    const ashby = rows[0];
    expect(ashby.ats).toBe('ashby');
    expect(ashby.attempts).toBe(1);
    expect(ashby.submitted).toBe(0); // the corrected false positive is NOT a submission
    expect(ashby.corrected).toBe(1); // ...it is a correction
    expect(ashby.failed).toBe(0);
  });

  it('a corrected job leaves the success rate honestly at zero (no phantom submissions)', () => {
    const entries = [
      J('j1', 'SUBMITTED', 'submitted'),
      J('j1', 'CORRECTED', 'corrected — not submitted'),
      J('j2', 'SUBMITTED', 'submitted') // a real submission
    ];
    const rows = buildAtsReport(entries);
    const ashby = rows[0];
    expect(ashby.submitted).toBe(1); // only the real one
    expect(ashby.corrected).toBe(1);
    // 1 real submission out of 2 finished jobs — not 2/2.
    expect(ashby.submitted / (ashby.submitted + ashby.corrected)).toBe(0.5);
  });

  it('corrections are per-job — an unrelated submission keeps counting', () => {
    const entries = [
      J('j1', 'SUBMITTED', 'submitted'),
      J('j1', 'CORRECTED', 'corrected — not submitted'),
      J('j2', 'SUBMITTED', 'submitted')
    ];
    const rows = buildAtsReport(entries);
    expect(rows[0].submitted).toBe(1);
    expect(rows[0].corrected).toBe(1);
  });
});

describe('buildAtsReport — basic aggregation (the pre-correction contract)', () => {
  it('aggregates attempts/submitted/failed/review per ATS and sorts by volume', () => {
    const entries = [
      J('a1', 'OPENING', 'opening', 'ashby'),
      J('a1', 'SUBMITTED', 'submitted', 'ashby'),
      J('w1', 'OPENING', 'opening', 'workday'),
      J('w1', 'WAIT_FOR_FORM_READY', 'failed', 'workday'),
      J('w2', 'OPENING', 'opening', 'workday'),
      J('w2', 'AWAITING_REVIEW', 'awaiting-review', 'workday'),
      J('g1', 'SUBMITTED', 'submitted', 'greenhouse'),
      J('g1', 'AWAITING_REVIEW', 'awaiting-review', 'greenhouse')
    ];
    const rows = buildAtsReport(entries);
    expect(rows.map((r) => r.ats)).toEqual(['workday', 'ashby', 'greenhouse']);
    const workday = rows.find((r) => r.ats === 'workday')!;
    expect(workday.attempts).toBe(2);
    expect(workday.failed).toBe(1);
    expect(workday.awaitingReview).toBe(1);
    expect(workday.failedSteps).toEqual([{ step: 'WAIT_FOR_FORM_READY', jobs: 1 }]);
  });

  it('a job whose LAST entry is failed counts as failed — recovery to submitted uncounts it', () => {
    const entries = [
      J('r1', 'WAIT_FOR_FORM_READY', 'failed'),
      J('r1', 'SUBMITTED', 'submitted') // the retry succeeded
    ];
    const rows = buildAtsReport(entries);
    expect(rows[0].failed).toBe(0);
    expect(rows[0].submitted).toBe(1);
    // The step breakdown still shows where it struggled.
    expect(rows[0].failedSteps).toEqual([{ step: 'WAIT_FOR_FORM_READY', jobs: 1 }]);
  });

  it('legacy lines without ats bucket under unknown', () => {
    const entries = [{ jobId: 'x1', step: 'SUBMITTED', result: 'submitted' }];
    const rows = buildAtsReport(entries);
    expect(rows[0].ats).toBe('unknown');
    expect(rows[0].submitted).toBe(1);
  });
});
