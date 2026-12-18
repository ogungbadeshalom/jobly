import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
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

describe('EmailCredentialStore sidecar file permissions (0600)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('writes email-accounts.json with mode 0600', async () => {
    const dir = tmpDir();
    const s = new EmailCredentialStore(dir, new MemorySafeStorage());
    const writeSpy = vi.spyOn(fs, 'writeFileSync');
    await s.saveAccount({ id: 'a1', host: 'h', port: 993, user: 'u@x.com', password: 'p' });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    const [path, data, opts] = writeSpy.mock.calls[0];
    expect(path).toBe(join(dir, 'email-accounts.json'));
    expect(String(data)).toContain('"enc"'); // JSON payload actually written
    expect(opts).toMatchObject({ mode: 0o600 });
  });

  it('chmods an existing sidecar to 0600 (file created by an older build)', async () => {
    const dir = tmpDir();
    const s = new EmailCredentialStore(dir, new MemorySafeStorage());
    // First save creates the file; simulate it being loose by writing a fresh spy run
    await s.saveAccount({ id: 'a1', host: 'h', port: 993, user: 'u@x.com', password: 'p' });
    const chmodSpy = vi.spyOn(fs, 'chmodSync');
    await s.saveAccount({ id: 'a2', host: 'h', port: 993, user: 'v@x.com', password: 'q' });
    expect(chmodSpy).toHaveBeenCalledWith(join(dir, 'email-accounts.json'), 0o600);
  });
});
