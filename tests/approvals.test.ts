import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApprovalStore } from '../src/main/approvals';

const dirs: string[] = [];
async function tmpStore(): Promise<ApprovalStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-approvals-test-'));
  dirs.push(dir);
  return ApprovalStore.create(join(dir, 'approvals.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  location: 'Remote',
  url: 'https://ats.example/j1',
  source: 'greenhouse',
  fit: { score: 72, matchedKeywords: ['typescript', 'node.js'] }
};

describe('ApprovalStore', () => {
  it('starts empty', async () => {
    const store = await tmpStore();
    expect(store.list()).toEqual([]);
    store.close();
  });

  it('approves a job with fit score and matched keywords', async () => {
    const store = await tmpStore();
    store.approve(JOB as never);
    const rows = store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0].job_id).toBe('j1');
    expect(rows[0].fit_score).toBe(72);
    expect(JSON.parse(rows[0].matched_keywords)).toEqual(['typescript', 'node.js']);
    store.close();
  });

  it('re-approving the same job is a no-op', async () => {
    const store = await tmpStore();
    store.approve(JOB as never);
    store.approve(JOB as never);
    expect(store.list()).toHaveLength(1);
    store.close();
  });

  it('has() reflects queue membership', async () => {
    const store = await tmpStore();
    expect(store.has('j1')).toBe(false);
    store.approve(JOB as never);
    expect(store.has('j1')).toBe(true);
    store.close();
  });

  it('remove() takes a job back out of the queue', async () => {
    const store = await tmpStore();
    store.approve(JOB as never);
    store.remove('j1');
    expect(store.list()).toHaveLength(0);
    store.close();
  });

  it('persists across reopen of the same db file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-approvals-test-'));
    dirs.push(dir);
    const dbPath = join(dir, 'approvals.db');
    const s1 = await ApprovalStore.create(dbPath);
    s1.approve(JOB as never);
    s1.close();
    const s2 = await ApprovalStore.create(dbPath);
    expect(s2.list()[0].title).toBe('Senior Software Engineer');
    s2.close();
  });

  it('stores jobs without fit data (score null)', async () => {
    const store = await tmpStore();
    store.approve({ ...JOB, fit: null } as never);
    expect(store.list()[0].fit_score).toBeNull();
    store.close();
  });
});
