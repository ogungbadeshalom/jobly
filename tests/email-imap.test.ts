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
