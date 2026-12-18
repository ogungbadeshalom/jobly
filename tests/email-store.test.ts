import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmailStore } from '../src/main/email-store';

const dirs: string[] = [];
async function tmpStore(): Promise<EmailStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-email-test-'));
  dirs.push(dir);
  return EmailStore.create(join(dir, 'email.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const msg = {
  accountId: 'a@b.c',
  uid: 42,
  from: 'hr@example.com',
  subject: 'Interview invitation',
  date: '2026-12-12T10:00:00.000Z',
  snippet: 'Can you do a call Tuesday?',
  category: 'interview_invite' as const
};

describe('EmailStore', () => {
  it('starts with an empty feed', async () => {
    const s = await tmpStore();
    expect(s.listMessages('a@b.c')).toEqual([]);
  });

  it('upserts a message and lists newest first', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    s.upsertMessage({ ...msg, uid: 41, subject: 'Older', category: 'other' });
    const list = s.listMessages('a@b.c');
    expect(list).toHaveLength(2);
    expect(list[0].subject).toBe('Interview invitation');
    expect(list[0].category).toBe('interview_invite');
  });

  it('same account+uid updates in place (no duplicates)', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    s.upsertMessage({ ...msg, category: 'rejection' });
    expect(s.listMessages('a@b.c')).toHaveLength(1);
    expect(s.listMessages('a@b.c')[0].category).toBe('rejection');
  });

  it('isolates messages per account', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    expect(s.listMessages('other@b.c')).toHaveLength(0);
  });

  it('persists across reopen', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    const dir = dirs[dirs.length - 1];
    const fresh = await EmailStore.create(join(dir, 'email.db'));
    expect(fresh.listMessages('a@b.c')).toHaveLength(1);
  });

  it('marks messages seen and reports unread count', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    expect(s.unreadCount('a@b.c')).toBe(1);
    const id = s.listMessages('a@b.c')[0].id;
    s.markSeen(id);
    expect(s.unreadCount('a@b.c')).toBe(0);
  });

  it('knows the last-seen UID watermark per account', async () => {
    const s = await tmpStore();
    expect(s.lastSeenUid('a@b.c')).toBe(0);
    s.upsertMessage({ ...msg });
    expect(s.lastSeenUid('a@b.c')).toBe(42);
  });

  it('removes an account and its feed', async () => {
    const s = await tmpStore();
    s.upsertMessage({ ...msg });
    s.removeAccount('a@b.c');
    expect(s.listMessages('a@b.c')).toHaveLength(0);
    expect(s.lastSeenUid('a@b.c')).toBe(0);
  });
});
