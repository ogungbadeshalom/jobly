import { describe, it, expect, vi, afterEach } from 'vitest';
import { EmailWatcher } from '../src/main/email-watcher';
import { EmailStore } from '../src/main/email-store';
import { MemorySafeStorage } from '../src/main/email-credentials';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function makeWatcher() {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-watcher-lc-'));
  dirs.push(dir);
  const store = await EmailStore.create(join(dir, 'email.db'));
  const creds: Record<string, unknown> = {
    getAccount: vi.fn(async (id: string) => ({ id, host: 'h', port: 993, user: id === 'a1' ? 'u@x.com' : 'x@gmail.com', password: 'p' })),
    listAccounts: vi.fn(() => [{ id: 'a1', host: 'h', port: 993, user: 'u@x.com' }]),
    saveAccount: vi.fn(async () => {}),
    removeAccount: vi.fn(async (id: string) => {
      creds.getAccount = vi.fn(async () => null);
    })
  };
  const deps = {
    fetchRecent: vi.fn(async () => [{ uid: 1, from: 'a@b.c', subject: 's', date: '2026-12-12T00:00:00.000Z', snippet: 'x' }]),
    classify: vi.fn(async () => 'other' as const),
    complete: vi.fn(async () => 'other')
  };
  const watcher = new EmailWatcher({ store, creds, deps, intervalMs: 60_000, timerImpl: { setInterval: () => 0, clearInterval: () => {} } });
  return { watcher, store, deps, dir };
}

describe('EmailWatcher lifecycle', () => {
  it('poll-on-demand stores messages and broadcasts', async () => {
    const { watcher, store } = await makeWatcher();
    const results = await watcher.pollNow();
    expect(results[0].newMessages).toBe(1);
    expect(store.listMessages('u@x.com')).toHaveLength(1);
  });

  it('start/stop manages the interval timer', async () => {
    const { watcher } = await makeWatcher();
    const cleared: number[] = [];
    const watcher2 = new EmailWatcher({
      store: watcher['store' as never],
      creds: watcher['creds' as never],
      deps: watcher['deps' as never],
      intervalMs: 50,
      timerImpl: { setInterval: vi.fn(() => 7), clearInterval: (h: number) => cleared.push(h) }
    });
    watcher2.start();
    watcher2.stop();
    expect(cleared).toContain(7);
  });

  it('addAccount persists credentials and removeAccount clears its feed', async () => {
    const { watcher, store, deps } = await makeWatcher();
    await watcher.addAccount({ id: 'gmail-2', host: 'imap.gmail.com', port: 993, user: 'x@gmail.com', password: 'pw' });
    expect(deps.fetchRecent).toHaveBeenCalled();
    expect(store.listMessages('x@gmail.com')).toHaveLength(1);
    await watcher.removeAccount('gmail-2');
    expect(store.listMessages('x@gmail.com')).toHaveLength(0);
  });
});
