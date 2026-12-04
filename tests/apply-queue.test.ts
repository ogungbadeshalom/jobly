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
      'failed'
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

  it('stores and reads meta (used for the in-flight review payload)', async () => {
    const store = await tmpStore();
    expect(store.getMeta('review')).toBeNull();
    store.setMeta('review', JSON.stringify({ jobId: 'j1', fields: [] }));
    expect(JSON.parse(store.getMeta('review')!)).toEqual({ jobId: 'j1', fields: [] });
    store.close();
  });
});
