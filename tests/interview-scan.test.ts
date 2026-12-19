import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, canTransition, QUEUE_STATES } from '../src/main/apply-queue';
import { scanInboxForInterviews, type ScanEmail } from '../src/main/interview-scan';
import { MockImapServer } from './fixtures/mock-imap';
import { fetchRecentMessages } from '../src/main/email-imap';

/**
 * Issue #154: IMAP interview-detection → 'interview' status in the apply
 * queue. Fixture: a mock imapflow mailbox with 3 canned interview emails +
 * 3 noise emails. The classifier catches the 3; noise is ignored; matched
 * emails flip the queue row (submitted → interview) with a preview attached;
 * borderline emails land in the review list and never auto-claim.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-interview-test-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function mkJob(store: ApplyStore, id: string, url: string): void {
  store.enqueue({ id, title: 'Senior Software Engineer', company: 'X', url, source: 'greenhouse' });
  store.setState(id, 'filling');
  store.setState(id, 'awaiting-review');
  store.setState(id, 'submitted');
}

const ACME_INTERVIEW: ScanEmail = {
  uid: 1,
  from: 'recruiting@acme.com',
  subject: 'Interview invitation — Senior Software Engineer',
  snippet: 'We would like to invite you to interview. Please pick a time.'
};
const GLOBEX_INTERVIEW: ScanEmail = {
  uid: 2,
  from: 'no-reply@globex.com',
  subject: 'Next steps: schedule a call with our team',
  snippet: 'The hiring team would like to schedule a call with you.'
};
const INITECH_INTERVIEW: ScanEmail = {
  uid: 3,
  from: 'hr@initech.com',
  subject: 'Invitation: chat with our engineering manager',
  body: 'Can we book a 45-minute chat Thursday at 3pm?'
};
const NOISE: ScanEmail[] = [
  { uid: 4, from: 'noreply@jobpond.io', subject: 'Your weekly job digest', snippet: '10 new jobs match.' },
  { uid: 5, from: 'newsletter@techmail.com', subject: 'Ace your next interview', snippet: 'Blog post tips.' },
  { uid: 6, from: 'notifications@linkedin.com', subject: 'You appeared in 12 searches', snippet: 'Profile views.' }
];

describe('interview queue state', () => {
  it('adds "interview" to the queue states', () => {
    expect(QUEUE_STATES).toContain('interview');
  });

  it('only a submitted row can flip to interview (no overreach)', () => {
    expect(canTransition('submitted', 'interview')).toBe(true);
    expect(canTransition('queued', 'interview')).toBe(false);
    expect(canTransition('filling', 'interview')).toBe(false);
    expect(canTransition('awaiting-review', 'interview')).toBe(false);
  });
});

describe('scanInboxForInterviews', () => {
  it('catches the 3 interview emails and ignores the 3 noise emails (real IMAP fixture)', async () => {
    const server = new MockImapServer({
      messages: [ACME_INTERVIEW, GLOBEX_INTERVIEW, INITECH_INTERVIEW, ...NOISE].map((e) => ({
        uid: e.uid,
        from: e.from,
        subject: e.subject,
        date: new Date('2026-12-14T09:00:00Z'),
        body: e.body ?? e.snippet ?? ''
      }))
    });
    const store = await tmpStore();
    mkJob(store, 'acme1', 'https://acme.com/careers/senior-software-engineer');
    mkJob(store, 'globex1', 'https://globex.com/jobs/123');
    mkJob(store, 'initech1', 'https://initech.com/careers/456');
    // A submitted row whose company never emailed us — must stay submitted.
    mkJob(store, 'umbrella1', 'https://umbrella.com/jobs/789');

    const result = await scanInboxForInterviews({
      config: server.config,
      store,
      fetch: (cfg, limit) => fetchRecentMessages(cfg, limit, server.open() as never)
    });

    // Exactly the 3 interview emails classified; the 3 noise ones are not
    // claimed as interviews.
    expect(result.classified).toHaveLength(3);
    expect(result.reviewList).toHaveLength(0);
    for (const m of result.classified) {
      expect(m.verdict.signal).toBe('interview');
    }
    // No flags/write commands on the mailbox — read-only intact.
    for (const c of server.commandLog()) {
      expect(c).not.toMatch(/^\s*(STORE|EXPUNGE|DELETE|MOVE|CLOSE)\b/i);
    }
  });

  it('flips the matching queue row to interview with an email preview attached', async () => {
    const server = new MockImapServer({
      messages: [ACME_INTERVIEW, ...NOISE].map((e) => ({
        uid: e.uid,
        from: e.from,
        subject: e.subject,
        date: new Date('2026-12-14T09:00:00Z'),
        body: e.body ?? e.snippet ?? ''
      }))
    });
    const store = await tmpStore();
    mkJob(store, 'acme1', 'https://acme.com/careers/senior-software-engineer');

    const result = await scanInboxForInterviews({
      config: server.config,
      store,
      fetch: (cfg, limit) => fetchRecentMessages(cfg, limit, server.open() as never)
    });
    expect(result.flipped).toContain('acme1');
    const row = store.getByJobId('acme1')!;
    expect(row.state).toBe('interview');
    expect(row.interview_preview).toContain('Interview invitation');
  });

  it('never auto-claims when the sender domain does not match any applied job', async () => {
    const server = new MockImapServer({
      messages: [
        { uid: 9, from: 'recruiting@unknowncorp.com', subject: 'Interview invitation', date: new Date(), body: 'Please come in for an interview.' }
      ]
    });
    const store = await tmpStore();
    mkJob(store, 'acme1', 'https://acme.com/careers/senior-software-engineer');

    const result = await scanInboxForInterviews({
      config: server.config,
      store,
      fetch: (cfg, limit) => fetchRecentMessages(cfg, limit, server.open() as never)
    });
    expect(result.flipped).toHaveLength(0);
    // The email is real but unclaimed: it sits in the review list.
    expect(result.reviewList).toHaveLength(1);
    expect(result.reviewList[0].verdict.signal).toBe('interview');
    expect(store.getByJobId('acme1')!.state).toBe('submitted');
  });

  it('returns an error result without throwing when IMAP fails', async () => {
    const store = await tmpStore();
    const result = await scanInboxForInterviews({
      config: { host: 'h', port: 993, user: 'u', password: 'p' },
      store,
      fetch: async () => {
        throw new Error('connection refused');
      }
    });
    expect(result.error).toContain('connection refused');
    expect(result.classified).toHaveLength(0);
  });
});
