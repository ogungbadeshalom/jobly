import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { correctionJournalEntry } from '../src/main/apply-journal';

/**
 * Issue #457 (r21, HIGH): false-positive `submitted` rows are immutable —
 * apply:remove-row refuses ("submitted rows are history") and the duplicate
 * guard blocks re-queueing the listing while the row exists. One false
 * positive permanently hid a real opportunity.
 *
 * The contract: an owner-confirmed CORRECTION for submitted rows that keeps
 * the audit trail — the original claim stays on record (the earlier
 * SUBMITTED journal entry) and the correction is recorded beside it with the
 * reason; silent deletion is not acceptable. After the correction the row is
 * gone and the listing is re-queueable (the duplicate guard unblocks).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'corr1',
  title: 'Backend Engineer',
  company: 'Joko',
  url: 'https://jobs.ashbyhq.com/joko/corr1/application',
  source: 'ashby'
};

async function storeWithSubmitted() {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-correct-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  store.enqueue(JOB);
  store.setState(JOB.id, 'filling');
  store.setState(JOB.id, 'awaiting-review');
  store.setState(JOB.id, 'submitted');
  return store;
}

describe('issue #457 — the submitted-row correction path', () => {
  it('correcting a submitted row removes it AND unblocks the duplicate guard for re-queueing', async () => {
    const store = await storeWithSubmitted();
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');

    store.correctSubmittedRow(JOB.id, 'r20 false positive — the form never posted (CDP-verified)');

    // The row is gone...
    expect(store.getByJobId(JOB.id)).toBeUndefined();
    // ...and the listing is re-queueable — the duplicate guard no longer
    // blocks it.
    const requeue = store.enqueue(JOB);
    expect(requeue.enqueued).toBe(true);
    expect(store.getByJobId(JOB.id)!.state).toBe('queued');
  });

  it('refuses to correct without a reason — silent deletion is not acceptable', async () => {
    const store = await storeWithSubmitted();
    expect(() => store.correctSubmittedRow(JOB.id, '')).toThrow(/reason/i);
    expect(() => store.correctSubmittedRow(JOB.id, '   ')).toThrow(/reason/i);
    // The row survives a refused correction.
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
  });

  it('refuses to correct non-submitted rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-correct-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue(JOB);
    store.setState(JOB.id, 'filling');
    expect(() => store.correctSubmittedRow(JOB.id, 'reason')).toThrow(/only submitted rows/i);
    expect(store.getByJobId(JOB.id)!.state).toBe('filling');
  });

  it('returns the claim facts for the audit-trail entry', async () => {
    const store = await storeWithSubmitted();
    const claim = store.correctSubmittedRow(JOB.id, 'r20 false positive');
    expect(claim).toEqual({ jobId: JOB.id, title: JOB.title, company: JOB.company, url: JOB.url });
  });
});

describe('issue #457 — the correction journal entry (claim + correction)', () => {
  it('records the correction beside the original claim, with the reason', () => {
    const entry = correctionJournalEntry(
      { jobId: JOB.id, title: JOB.title, company: JOB.company, url: JOB.url },
      'r20 false positive — the form never posted (CDP-verified)'
    );
    expect(entry.step).toBe('CORRECTED');
    expect(entry.result).toContain('not submitted');
    expect(entry.taxonomy).toBeNull();
    expect(entry.jobId).toBe(JOB.id);
    expect(entry.title).toBe(JOB.title);
    expect(entry.company).toBe(JOB.company);
    expect(entry.detail).toContain('r20 false positive — the form never posted (CDP-verified)');
    // The audit trail points back at the original claim's listing.
    expect(entry.detail).toContain(JOB.url);
  });
});
