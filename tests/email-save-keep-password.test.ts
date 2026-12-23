import { describe, it, expect } from 'vitest';
import { resolveEmailSavePassword } from '../src/main/email-credentials';

/**
 * Issue #407: saving the Email access form without retyping the app password
 * must keep the stored credential (blank password = "keep" sentinel), never
 * wipe it.
 */
describe('resolveEmailSavePassword', () => {
  it('a typed password wins (trimmed)', async () => {
    const out = await resolveEmailSavePassword('  new-secret  ', 'a@b.c', async () => null);
    expect(out).toBe('new-secret');
  });

  it('a blank password keeps the stored credential for the same user', async () => {
    const out = await resolveEmailSavePassword('', 'a@b.c', async () => ({
      id: 'a@b.c', host: 'imap.gmail.com', port: 993, user: 'a@b.c', password: 'stored-secret'
    }));
    expect(out).toBe('stored-secret');
  });

  it('a blank password with no stored credential fails the save', async () => {
    const out = await resolveEmailSavePassword('', 'a@b.c', async () => null);
    expect(out).toBeNull();
  });
});
