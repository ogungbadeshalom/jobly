import { describe, it, expect } from 'vitest';
import {
  fetchRecentMessages,
  testConnection
} from '../src/main/email-imap';
import { MockImapServer } from './fixtures/mock-imap';

describe('IMAP client (read-only)', () => {
  const server = new MockImapServer({
    messages: [
      {
        uid: 10,
        from: 'hr@example.com',
        subject: 'Interview invitation — Senior Dev',
        date: new Date('2026-12-11T09:00:00Z'),
        body: 'Can you join a call Tuesday at 3pm?'
      },
      {
        uid: 11,
        from: 'noreply@jobs.example.com',
        subject: 'Application received',
        date: new Date('2026-12-12T10:00:00Z'),
        body: 'Thank you for applying.'
      }
    ]
  });

  it('testConnection returns ok on valid credentials', async () => {
    const result = await testConnection(server.config, server.open());
    expect(result.ok).toBe(true);
  });

  it('testConnection surfaces auth failure without throwing', async () => {
    const result = await testConnection(
      { ...server.config, user: 'wrong@x.com', password: 'bad' },
      server.open()
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
  });

  // Issue #235: imapflow rejects failed LOGIN with a bare `Error('Command failed')`
  // and puts the real reason in err.responseText / err.responseStatus. The UI must
  // never show the opaque "Command failed" — it must show a user-fixable message.
  it('translates imapflow NO/BAD "Command failed" errors into a user-fixable message', async () => {
    const factory = () => {
      const err = new Error('Command failed');
      (err as unknown as Record<string, unknown>).responseStatus = 'NO';
      (err as unknown as Record<string, unknown>).responseText =
        '[AUTHENTICATIONFAILED] Invalid credentials (failure)';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/login failed/i);
    expect(result.error).not.toContain('Command failed');
  });

  it('translates DNS failures into a user-fixable message', async () => {
    const factory = () => {
      const err = new Error('getaddrinfo ENOTFOUND imap.gmial.com');
      (err as unknown as Record<string, unknown>).code = 'ENOTFOUND';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/server/i);
    expect(result.error).toContain('mock.test');
    expect(result.error).not.toBe('getaddrinfo ENOTFOUND imap.gmial.com');
  });

  it('translates connection-refused failures into a user-fixable message', async () => {
    const factory = () => {
      const err = new Error('connect ECONNREFUSED 127.0.0.1:993');
      (err as unknown as Record<string, unknown>).code = 'ECONNREFUSED';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/refused|wrong host|port/i);
    expect(result.error).not.toContain('ECONNREFUSED');
  });

  it('translates connection timeouts into a user-fixable message', async () => {
    const factory = () => {
      const err = new Error('Failed to establish connection in required time');
      (err as unknown as Record<string, unknown>).code = 'CONNECT_TIMEOUT';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/timed out/i);
    expect(result.error).not.toContain('CONNECT_TIMEOUT');
  });

  it('issue #315: caps testConnection at ~30s when connect() never resolves (unroutable host)', async () => {
    const factory = () =>
      ({
        connect: () => new Promise(() => {}),
        logout: () => Promise.resolve()
      }) as never;
    const result = await testConnection(server.config, factory, 50);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/timed out/i);
  }, 2000);

  it('translates TLS certificate failures into a user-fixable message', async () => {
    const factory = () => {
      const err = new Error('unable to verify the first certificate');
      (err as unknown as Record<string, unknown>).code = 'ERR_TLS_CERT_ALTNAME_INVALID';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/secure connection|certificate|TLS/i);
  });

  it('keeps the raw server detail available for the log', async () => {
    const factory = () => {
      const err = new Error('Command failed');
      (err as unknown as Record<string, unknown>).responseStatus = 'NO';
      (err as unknown as Record<string, unknown>).responseText =
        '[AUTHENTICATIONFAILED] Invalid credentials (failure)';
      return {
        connect: () => Promise.reject(err),
        logout: () => Promise.resolve()
      } as never;
    };
    const result = await testConnection(server.config, factory);
    expect(result.detail).toContain('AUTHENTICATIONFAILED');
  });

  it('fetchRecentMessages returns newest-first summaries with snippets', async () => {
    const msgs = await fetchRecentMessages(server.config, 2, server.open());
    expect(msgs).toHaveLength(2);
    expect(msgs[0].uid).toBe(11);
    expect(msgs[0].subject).toBe('Application received');
    expect(msgs[1].snippet).toContain('Tuesday');
  });

  it('respects the limit', async () => {
    const msgs = await fetchRecentMessages(server.config, 1, server.open());
    expect(msgs).toHaveLength(1);
    expect(msgs[0].uid).toBe(11);
  });

  it('never issues write commands (STORE/EXPUNGE absent from protocol log)', async () => {
    const log = server.open();
    await fetchRecentMessages(server.config, 5, log);
    const cmds = server.commandLog();
    for (const c of cmds) {
      expect(c).not.toMatch(/^\s*(STORE|EXPUNGE|DELETE|MOVE|CLOSE)\b/i);
    }
    expect(cmds.some((c) => /FETCH/i.test(c))).toBe(true);
  });
});
