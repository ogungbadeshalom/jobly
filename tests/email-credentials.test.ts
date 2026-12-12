import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EmailCredentialStore, MemorySafeStorage } from '../src/main/email-credentials';

const dirs: string[] = [];
function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'jobly-cred-test-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('EmailCredentialStore (safeStorage at-rest encryption)', () => {
  it('round-trips account config', async () => {
    const dir = tmpDir();
    const s = new EmailCredentialStore(dir, new MemorySafeStorage());
    await s.saveAccount({ id: 'gmail-1', host: 'imap.gmail.com', port: 993, user: 'me@gmail.com', password: 'app-pass' });
    const got = await s.getAccount('gmail-1');
    expect(got).toEqual({ id: 'gmail-1', host: 'imap.gmail.com', port: 993, user: 'me@gmail.com', password: 'app-pass' });
  });

  it('password is NOT plaintext on disk', async () => {
    const dir = tmpDir();
    const s = new EmailCredentialStore(dir, new MemorySafeStorage());
    await s.saveAccount({ id: 'a1', host: 'h', port: 993, user: 'u@x.com', password: 'super-secret-pass' });
    const raw = readFileSync(join(dir, 'email-accounts.json'), 'utf8');
    expect(raw).not.toContain('super-secret-pass');
    expect(raw).toContain('u@x.com'); // non-secret fields stay readable
  });

  it('lists accounts without passwords', async () => {
    const s = new EmailCredentialStore(tmpDir(), new MemorySafeStorage());
    await s.saveAccount({ id: 'a1', host: 'h', port: 993, user: 'u@x.com', password: 'p' });
    expect(s.listAccounts()).toEqual([{ id: 'a1', host: 'h', port: 993, user: 'u@x.com' }]);
  });

  it('removes accounts', async () => {
    const s = new EmailCredentialStore(tmpDir(), new MemorySafeStorage());
    await s.saveAccount({ id: 'a1', host: 'h', port: 993, user: 'u@x.com', password: 'p' });
    await s.removeAccount('a1');
    expect(await s.getAccount('a1')).toBeNull();
    expect(s.listAccounts()).toEqual([]);
  });
});
