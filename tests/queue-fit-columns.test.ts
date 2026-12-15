import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * Issue #155 — queue persistence for fit ranking: fit_percent + pinned
 * columns, queuedBestFirst() run order. Surgical additions — all pre-existing
 * queue behavior (state machine, excluded, recovery) untouched.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-fit-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = (id: string) => ({
  id,
  title: `Role ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}/apply`,
  source: 'greenhouse'
});

describe('fit columns (issue #155)', () => {
  it('fresh dbs carry fit_percent and pinned columns', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    const row = store.getByJobId('a')!;
    expect(row.fit_percent).toBeNull();
    expect(row.pinned).toBe(0);
  });

  it('setFitPercent clamps and persists; null resets', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    expect(store.setFitPercent('a', 150).fit_percent).toBe(100);
    expect(store.setFitPercent('a', -3).fit_percent).toBe(0);
    expect(store.setFitPercent('a', 72.4).fit_percent).toBe(72);
    expect(store.setFitPercent('a', null).fit_percent).toBeNull();
  });

  it('setPinned toggles the override flag', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    expect(store.setPinned('a', true).pinned).toBe(1);
    expect(store.setPinned('a', false).pinned).toBe(0);
  });

  it('throws on unknown job ids', async () => {
    const store = await tmpStore();
    expect(() => store.setFitPercent('ghost', 50)).toThrow(/unknown/);
    expect(() => store.setPinned('ghost', true)).toThrow(/unknown/);
  });
});

describe('queuedBestFirst — the run order (issue #155 #3)', () => {
  it('orders: pinned first, then best-fit DESC, then arrival', async () => {
    const store = await tmpStore();
    // Arrival order: a(30) b(90) c(90, later) d(unpinned, unscored) e(pinned, low)
    store.enqueue(JOB('a'));
    store.enqueue(JOB('b'));
    store.enqueue(JOB('c'));
    store.enqueue(JOB('d'));
    store.enqueue(JOB('e'));
    store.setFitPercent('a', 30);
    store.setFitPercent('b', 90);
    store.setFitPercent('c', 90);
    store.setFitPercent('e', 10);
    store.setPinned('e', true);
    const order = store.queuedBestFirst().map((r) => r.job_id);
    // pinned 'e' first; then 90s by arrival (b, c); then 30 (a); unscored (d) last.
    expect(order).toEqual(['e', 'b', 'c', 'a', 'd']);
  });

  it('falls back to arrival order when nothing is scored', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    store.enqueue(JOB('b'));
    expect(store.queuedBestFirst().map((r) => r.job_id)).toEqual(['a', 'b']);
  });

  it('skips excluded rows exactly like queued()', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    store.enqueue(JOB('b'));
    store.setExcluded('a', true);
    expect(store.queuedBestFirst().map((r) => r.job_id)).toEqual(['b']);
  });

  it('queued() is unchanged (still arrival order) — no regression', async () => {
    const store = await tmpStore();
    store.enqueue(JOB('a'));
    store.enqueue(JOB('b'));
    store.setFitPercent('a', 5);
    store.setFitPercent('b', 95);
    expect(store.queued().map((r) => r.job_id)).toEqual(['a', 'b']);
  });
});
