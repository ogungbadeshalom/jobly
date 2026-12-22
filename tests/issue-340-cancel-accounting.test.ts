import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * Issue #340 defect B (accounting): cancelAllApplications returned
 * {cancelled: 0} while 285 excluded rows showed state 'queued' (excluded=1)
 * — the response said "nothing happened" while the panel showed a wall of
 * skipped rows. The stop response must distinguish cancelled (rows STOP
 * actually moved) from skipped (excluded this stop) from alreadyExcluded
 * (queued rows excluded by an EARLIER stop — the zombie-overlay case).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function seededStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-340-acct-'));
  dirs.push(dir);
  const store = await ApplyStore.create(join(dir, 'apply.db'));
  for (const id of ['a', 'b', 'c', 'd', 'e']) {
    store.enqueue({ id, title: `T ${id}`, company: 'Co', url: `https://x/${id}`, source: 'gh' });
  }
  return store;
}

describe('issue #340: stop accounting distinguishes cancelled vs already-excluded', () => {
  it('excludedQueuedCount() counts queued rows excluded by an earlier stop', async () => {
    const store = await seededStore();
    expect(store.excludedQueuedCount()).toBe(0);
    // First stop: excludes all queued rows (skipped) — cancelled 0, no live row.
    store.excludePendingForStop();
    store.stop();
    expect(store.excludedQueuedCount()).toBe(5);
    // A second stop (the zombie-overlay relaunch case) reports them, so the
    // UI can say "285 already excluded" instead of a bare {cancelled: 0}.
    expect(store.excludePendingForStop()).toHaveLength(0);
  });

  it('terminal rows are never counted as already-excluded', async () => {
    const store = await seededStore();
    store.excludePendingForStop();
    store.setState('a', 'failed', 'x');
    expect(store.excludedQueuedCount()).toBe(4);
  });
});
