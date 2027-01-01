import { describe, it, expect } from 'vitest';
import {
  ApplyJobLogBuffer,
  silentFailureMessage,
  type JobLogRow
} from '../src/main/apply-job-logs';

/**
 * Issue #551 slice 2 — the two silent-failure rows.
 *
 * r47: QA Mock Corp + Arcsen ended Failed/Won't-apply with "No activity
 * recorded for this job yet." — no cause, no browser launch logged. Those
 * rows reached a terminal state through paths that never emit activity
 * (startup recovery sweeps, the infra-death requeue, a run's stop scope).
 *
 * Contract: a row that reaches a terminal non-submitted state ALWAYS has at
 * least one job-log entry naming WHAT was attempted (the listing) and WHY it
 * stopped (the recorded reason). The guarantee lives in the buffer itself so
 * every failing path is covered by one choke point, not by remembering to
 * journal at N call sites.
 */

const ROW: JobLogRow = {
  job_id: 'j-silent',
  title: 'QA Engineer',
  company: 'Mock Corp',
  url: 'https://www.arbeitnow.nl/jobs/companies/mock-corp/qa-engineer-1',
  source: 'arbeitnow',
  error: 'interrupted — retry'
};

describe('#551 silentFailureMessage: what was attempted + why it stopped', () => {
  it('names the listing and the recorded reason', () => {
    const msg = silentFailureMessage(ROW);
    expect(msg).toMatch(/mock-corp/i);
    expect(msg).toMatch(/interrupted — retry/);
    expect(msg).toMatch(/failed before any browser activity/i);
  });

  it('a row with no recorded reason still names the attempt honestly', () => {
    const msg = silentFailureMessage({ ...ROW, error: '' });
    expect(msg).toMatch(/mock-corp/i);
    expect(msg).toMatch(/reason was not recorded/i);
  });
});

describe('#551 ensureFailureRecorded: the empty-log guarantee', () => {
  it('appends the attempt+reason entry when the job log is empty', () => {
    const buf = new ApplyJobLogBuffer(() => 1_000);
    buf.ensureFailureRecorded('j-silent', ROW);
    const tail = buf.tail('j-silent');
    expect(tail).toHaveLength(1);
    expect(tail[0].kind).toBe('system');
    expect(tail[0].message).toMatch(/interrupted — retry/);
    expect(tail[0].message).toMatch(/mock-corp/i);
  });

  it('never appends when the job already has recorded activity', () => {
    const buf = new ApplyJobLogBuffer(() => 1_000);
    buf.append('j-silent', 'tool_call', 'Opening application page…');
    buf.ensureFailureRecorded('j-silent', ROW);
    expect(buf.tail('j-silent')).toHaveLength(1);
    expect(buf.tail('j-silent')[0].message).toBe('Opening application page…');
  });

  it('is idempotent: a second call on a still-empty log does not duplicate', () => {
    const buf = new ApplyJobLogBuffer(() => 1_000);
    buf.ensureFailureRecorded('j-silent', ROW);
    buf.ensureFailureRecorded('j-silent', ROW);
    expect(buf.tail('j-silent')).toHaveLength(1);
  });
});
