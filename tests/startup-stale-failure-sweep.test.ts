// Issue #112 defect 4: failed/cancelled queue rows from a previous session
// persist forever and mix into new runs. On startup they should be cleared
// so a fresh session starts with a clean queue.
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

const dirs: string[] = [];
function newDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-stale-sweep-'));
  dirs.push(dir);
  return join(dir, 'apply.db');
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = (id: string) => ({
  id,
  title: `Role ${id}`,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse'
});

describe('startup sweep of stale failed/cancelled rows (issue #112 defect 4)', () => {
  it('clears failed and cancelled rows on the next session start', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('j1'));
    first.enqueue(JOB('j2'));
    first.enqueue(JOB('j3'));
    first.setState('j1', 'filling');
    first.setState('j1', 'failed', 'some playwright error');
    first.setState('j2', 'filling');
    first.setState('j2', 'awaiting-review');
    first.setState('j2', 'cancelled');
    first.close();

    // next session: startup sweep drops the stale failed/cancelled rows
    const second = await ApplyStore.create(dbPath);
    const cleared = second.clearStaleFailures();
    expect(cleared.sort()).toEqual(['j1', 'j2']);
    expect(second.list().map((r) => r.job_id)).toEqual(['j3']);
  });

  it('never touches submitted rows (history) or active queued rows', async () => {
    const dbPath = newDbPath();
    const first = await ApplyStore.create(dbPath);
    first.enqueue(JOB('j1'));
    first.enqueue(JOB('j2'));
    first.setState('j1', 'filling');
    first.setState('j1', 'awaiting-review');
    first.setState('j1', 'submitted');
    first.close();

    const second = await ApplyStore.create(dbPath);
    expect(second.clearStaleFailures()).toEqual([]);
    expect(second.list().map((r) => r.state)).toEqual(['submitted', 'queued']);
  });

  it('is a no-op on an already-clean queue', async () => {
    const store = await ApplyStore.create(newDbPath());
    store.enqueue(JOB('j1'));
    expect(store.clearStaleFailures()).toHaveLength(0);
    expect(store.list()).toHaveLength(1);
  });
});
