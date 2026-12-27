import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, canTransition, QUEUE_STATES, QueueState } from '../src/main/apply-queue';

/**
 * Vertical slice #5 (issue #17): apply queue + state machine.
 * `canTransition` is the safety core: nothing reaches `submitted` without
 * passing through `awaiting-review`.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-apply-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

describe('apply queue state machine', () => {
  it('exposes the queue states from the issue scope', () => {
    expect(QUEUE_STATES).toEqual<QueueState[]>([
      'queued',
      'filling',
      'awaiting-review',
      'submitted',
      'interview',
      'failed',
      'cancelled',
      // Issue #248 circuit breaker: paused rows wait for user Continue/Stop.
      'paused',
      // PR-C: submit clicked, outcome unknown — manual resolution only.
      'unknown-submit',
      // The owner skip decision (r42): an unsolvable captcha skips the job.
      'skipped'
    ]);
  });

  it('moves queued → filling → awaiting-review → submitted', () => {
    expect(canTransition('queued', 'filling')).toBe(true);
    expect(canTransition('filling', 'awaiting-review')).toBe(true);
    expect(canTransition('awaiting-review', 'submitted')).toBe(true);
  });

  it('never submits without passing through awaiting-review', () => {
    expect(canTransition('queued', 'submitted')).toBe(false);
    expect(canTransition('filling', 'submitted')).toBe(false);
  });

  it('allows failure from any in-flight state', () => {
    expect(canTransition('queued', 'failed')).toBe(true);
    expect(canTransition('filling', 'failed')).toBe(true);
    expect(canTransition('awaiting-review', 'failed')).toBe(true);
  });

  it('terminal states never transition again (failed may retry to queued)', () => {
    expect(canTransition('submitted', 'queued')).toBe(false);
    expect(canTransition('submitted', 'failed')).toBe(false);
    // retry path (polish round): failed -> queued is now legal
    expect(canTransition('failed', 'queued')).toBe(true);
    expect(canTransition('failed', 'filling')).toBe(false);
  });

  it('allows cancelling an awaiting-review application without submitting (issue #32, ux-1)', () => {
    expect(canTransition('awaiting-review', 'cancelled')).toBe(true);
    // cancelled is terminal: no retry, no re-queue, nothing touches the page
    expect(canTransition('cancelled', 'queued')).toBe(false);
    expect(canTransition('cancelled', 'filling')).toBe(false);
    expect(canTransition('cancelled', 'submitted')).toBe(false);
    expect(canTransition('cancelled', 'failed')).toBe(false);
    // design §3: stop() may cancel a queued row directly (queued -> filling
    // still requires going through the queue runner, not cancellation)
    expect(canTransition('queued', 'cancelled')).toBe(true);
  });

  // v12 QA blocker D3: a job stuck in `filling` (e.g. hung on a LinkedIn auth
  // wall) must be cancellable — the user has no other way to stop it.
  // Issue #129 H3 / issue #240: recovery must not destroy what it recovers —
  // a row swept from a transient state to 'failed' at startup stays in the
  // queue and retryable (there is no startup sweep anymore).
  it('recovery-marked rows stay in the queue and stay retryable', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'filling');
    const recovered = store.recoverInterrupted();
    expect(recovered.map((r) => r.job_id)).toEqual([JOB.id]);
    // the row is still there and retryable
    const row = store.getByJobId(JOB.id)!;
    expect(row).toBeDefined();
    expect(row.state).toBe('failed');
    expect(() => store.setState(JOB.id, 'queued')).not.toThrow();
    store.close();
  });

  it('allows cancelling from filling (v12 D3)', () => {
    expect(canTransition('filling', 'cancelled')).toBe(true);
    // cancelled stays terminal no matter where it came from
    expect(canTransition('cancelled', 'queued')).toBe(false);
    expect(canTransition('cancelled', 'filling')).toBe(false);
  });
});

describe('ApplyStore', () => {
  it('starts empty and enqueues jobs as queued', async () => {
    const store = await tmpStore();
    expect(store.list()).toEqual([]);
    store.enqueue(JOB);
    const rows = store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe('queued');
    store.close();
  });

  it('re-enqueuing the same job is a no-op', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue(JOB);
    expect(store.list()).toHaveLength(1);
    store.close();
  });

  it('queued() lists only queued jobs, oldest first', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, id: 'j2' });
    store.setState('j1', 'filling');
    const q = store.queued();
    expect(q.map((r) => r.job_id)).toEqual(['j2']);
    store.close();
  });

  it('setState enforces the state machine', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    expect(() => store.setState('j1', 'submitted')).toThrow(/illegal transition/);
    store.setState('j1', 'filling');
    store.setState('j1', 'failed', 'no form');
    expect(store.getByJobId('j1')!.state).toBe('failed');
    expect(store.getByJobId('j1')!.error).toBe('no form');
    store.close();
  });

  it('persists across reopen of the same db file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-apply-test-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');
    const s1 = await ApplyStore.create(dbPath);
    s1.enqueue(JOB);
    s1.close();
    const s2 = await ApplyStore.create(dbPath);
    expect(s2.list()[0].title).toBe('Senior Software Engineer');
    s2.close();
  });

  it('sweepStaleLoopbackRows drops non-submitted rows whose URL is loopback (session-scoped)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB); // https URL — survives
    store.enqueue({ ...JOB, id: 'loop-1', url: 'http://127.0.0.1:54960/ats/mock-1' });
    store.enqueue({ ...JOB, id: 'loop-2', url: 'http://localhost:1234/ats/x' });
    store.enqueue({ ...JOB, id: 'loop-3', url: 'http://127.0.0.1:9999/ats/y' });
    // a loopback row already submitted is history, not stale — it stays
    store.setState('loop-3', 'filling');
    store.setState('loop-3', 'awaiting-review');
    store.setState('loop-3', 'submitted');
    // a loopback row stuck in a transient state also gets swept
    store.setState('loop-2', 'filling');

    const swept = store.sweepStaleLoopbackRows();
    expect(swept.sort()).toEqual(['loop-1', 'loop-2']);
    const ids = store.list().map((r) => r.job_id);
    expect(ids).toContain('j1');
    expect(ids).toContain('loop-3'); // submitted rows preserved
    expect(ids).not.toContain('loop-1');
    expect(ids).not.toContain('loop-2');
    // sweep is idempotent
    expect(store.sweepStaleLoopbackRows()).toEqual([]);
    store.close();
  });

  it('sweepStaleLoopbackRows returns [] on a fresh db', async () => {
    const store = await tmpStore();
    expect(store.sweepStaleLoopbackRows()).toEqual([]);
    store.close();
  });

  // v12 QA blocker D1: the recovery sweep must never resurrect a row that
  // already reached a terminal state, and a fresh recovery must be idempotent.
  it('recoverInterrupted sweeps stuck filling rows to failed with a retryable reason (v12 D1)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    // simulate a quit mid-fill (as the agent would have left it)
    (store as unknown as { db: { run: (sql: string) => void } }).db.run(
      "UPDATE applications SET state = 'filling' WHERE job_id = 'j1'"
    );
    const recovered = store.recoverInterrupted();
    expect(recovered.map((r) => r.job_id)).toEqual(['j1']);
    expect(store.getByJobId('j1')!.state).toBe('failed');
    expect(store.getByJobId('j1')!.error).toContain('interrupted');
    // idempotent: a second sweep finds nothing new
    expect(store.recoverInterrupted().map((r) => r.job_id)).toEqual([]);
    store.close();
  });

  it('recoverInterrupted never re-flips a failed row back to filling, and cancelled rows are untouched (v12 D1)', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.enqueue({ ...JOB, id: 'j2' });
    // j1 already failed with a navigation-timeout reason; j2 cancelled
    store.setState('j1', 'filling');
    store.setState('j1', 'failed', 'navigation timed out after 60s');
    store.setState('j2', 'filling');
    store.setState('j2', 'cancelled');
    const recovered = store.recoverInterrupted();
    expect(recovered.map((r) => r.job_id)).toEqual([]);
    expect(store.getByJobId('j1')!.state).toBe('failed');
    expect(store.getByJobId('j1')!.error).toBe('navigation timed out after 60s');
    expect(store.getByJobId('j2')!.state).toBe('cancelled');
    store.close();
  });

  it('stores and reads meta (used for the in-flight review payload)', async () => {
    const store = await tmpStore();
    expect(store.getMeta('review')).toBeNull();
    store.setMeta('review', JSON.stringify({ jobId: 'j1', fields: [] }));
    expect(JSON.parse(store.getMeta('review')!)).toEqual({ jobId: 'j1', fields: [] });
    store.close();
  });
});
