import { describe, it, expect, vi, afterEach } from 'vitest';
import { pollAccount, PollState } from '../src/main/email-watch';
import { EmailStore } from '../src/main/email-store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
async function tmpStore(): Promise<EmailStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-watch-test-'));
  dirs.push(dir);
  return EmailStore.create(join(dir, 'email.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fetched = [
  { uid: 5, from: 'hr@x.com', subject: 'Interview invite', date: '2026-12-12T10:00:00.000Z', snippet: 'call tuesday' },
  { uid: 4, from: 'jobs@x.com', subject: 'We received your application', date: '2026-12-11T10:00:00.000Z', snippet: 'thanks' }
];

describe('pollAccount', () => {
  it('fetches, classifies and stores new messages', async () => {
    const store = await tmpStore();
    const classify = vi.fn(async () => 'interview_invite');
    const result = await pollAccount(
      { accountId: 'a@b.c', config: { host: 'h', port: 993, user: 'u', password: 'p' } },
      store,
      {
        fetchRecent: async () => fetched.map((m) => ({ ...m })),
        classify,
        complete: async () => 'interview_invite'
      }
    );
    expect(result.fetched).toBe(2);
    expect(result.newMessages).toBe(2);
    expect(classify).toHaveBeenCalledTimes(2);
    const feed = store.listMessages('a@b.c');
    expect(feed).toHaveLength(2);
    expect(feed[0].category).toBe('interview_invite');
  });

  it('skips UIDs at or below the watermark (incremental)', async () => {
    const store = await tmpStore();
    store.upsertMessage({ accountId: 'a@b.c', uid: 4, from: 'x', subject: 'old', date: '2026-12-10T10:00:00.000Z', snippet: '', category: 'other' });
    const classify = vi.fn(async () => 'other');
    const result = await pollAccount(
      { accountId: 'a@b.c', config: { host: 'h', port: 993, user: 'u', password: 'p' } },
      store,
      { fetchRecent: async () => fetched.map((m) => ({ ...m })), classify, complete: async () => '' }
    );
    expect(result.newMessages).toBe(1); // only uid 5
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('classification failure marks the message "other", feed still updates', async () => {
    const store = await tmpStore();
    const result = await pollAccount(
      { accountId: 'a@b.c', config: { host: 'h', port: 993, user: 'u', password: 'p' } },
      store,
      { fetchRecent: async () => [fetched[0]], classify: async () => { throw new Error('llm down'); }, complete: async () => '' }
    );
    expect(result.errors).toHaveLength(1);
    expect(store.listMessages('a@b.c')[0].category).toBe('other');
  });

  it('returns error result when IMAP fails (no throw)', async () => {
    const store = await tmpStore();
    const result = await pollAccount(
      { accountId: 'a@b.c', config: { host: 'h', port: 993, user: 'u', password: 'p' } },
      store,
      { fetchRecent: async () => { throw new Error('connection refused'); }, classify: async () => 'other', complete: async () => '' }
    );
    expect(result.fetched).toBe(0);
    expect(result.error).toContain('connection refused');
  });
});

describe('PollState', () => {
  it('tracks last poll time and consecutive failures', () => {
    const s = new PollState(15 * 60 * 1000);
    expect(s.due()).toBe(true);
    s.recordSuccess();
    expect(s.due()).toBe(false);
    s.recordFailure(new Error('x'));
    expect(s.failures).toBe(1);
  });
});
