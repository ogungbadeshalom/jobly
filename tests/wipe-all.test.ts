import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { ApplyStore } from '../src/main/apply-queue';
import { ApprovalStore } from '../src/main/approvals';
import { LearnedAnswerStore } from '../src/main/learned-answers';
import { SettingsStore } from '../src/main/settings-store';
import { ResumeStore } from '../src/main/resume-store';
import { EmailStore } from '../src/main/email-store';
import { EmailCredentialStore, MemorySafeStorage } from '../src/main/email-credentials';
import { OutstandingBlockerRegistry } from '../src/main/apply-blockers';
import { appendRunOutcome, runOutcomesFilePath } from '../src/main/apply-run-outcomes';
import { ApplyJobLogBuffer, jobLogsFilePath } from '../src/main/apply-job-logs';
import { MemoryClient } from '../src/main/memory';
import { wipeAllUserData } from '../src/main/wipe-all';

/**
 * Issue #264 — single-click complete reset. "Reset all data" only wiped the
 * settings store (settings.db); chat history, the apply queue/history,
 * approvals, learned answers, the resume, email feed + IMAP credentials and
 * the apply-state/memory files all survived. Contract: wipeAllUserData
 * empties EVERY local user/application store and state file, cancels any
 * live apply rows first, never leaves a store unusable, and is idempotent.
 */

const dirs: string[] = [];
function tmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

describe('per-store clearAll (issue #264)', () => {
  it('ChatStore.clearAll() empties conversations + messages and stays usable', async () => {
    const store = await ChatStore.create(join(tmpDir('jobly-wipe-'), 'test.db'));
    const conv = store.createConversation('hello');
    store.appendMessage(conv.id, 'user', 'hi');
    store.appendMessage(conv.id, 'assistant', 'hey');
    expect(store.listConversations()).toHaveLength(1);

    store.clearAll();

    expect(store.listConversations()).toEqual([]);
    // stays usable: a new conversation works afterwards
    const conv2 = store.createConversation('again');
    expect(store.listConversations()).toHaveLength(1);
    expect(store.getConversation(conv2.id)).toBeDefined();
    store.close();
  });

  it('ApplyStore.clearAll() removes rows in every state and stays usable', async () => {
    const store = await ApplyStore.create(join(tmpDir('jobly-wipe-'), 'apply.db'));
    store.enqueue(JOB);
    store.setState('j1', 'filling');
    store.enqueue({ ...JOB, id: 'j2' });
    store.setState('j2', 'filling');
    store.setState('j2', 'awaiting-review');
    store.setState('j2', 'submitted');
    store.enqueue({ ...JOB, id: 'j3' });
    store.setExcluded('j3', true);
    expect(store.list()).toHaveLength(3);

    store.clearAll();

    expect(store.list()).toEqual([]);
    expect(store.queued()).toEqual([]);
    // stays usable
    store.enqueue({ ...JOB, id: 'j4' });
    expect(store.list()).toHaveLength(1);
    store.close();
  });

  it('ApprovalStore.clearAll() empties approvals', async () => {
    const store = await ApprovalStore.create(join(tmpDir('jobly-wipe-'), 'approvals.db'));
    store.approve(JOB as never);
    expect(store.list()).toHaveLength(1);
    store.clearAll();
    expect(store.list()).toEqual([]);
    store.close();
  });

  it('LearnedAnswerStore.clearAll() empties learned answers', async () => {
    const store = await LearnedAnswerStore.create(join(tmpDir('jobly-wipe-'), 'learned.db'));
    store.save('How many years?', '7');
    expect(store.list()).toHaveLength(1);
    store.clearAll();
    expect(store.list()).toEqual([]);
    store.close();
  });

  it('EmailStore.clearAll() empties the feed', async () => {
    const store = await EmailStore.create(join(tmpDir('jobly-wipe-'), 'email.db'));
    store.upsertMessage({
      accountId: 'a1',
      uid: 5,
      from: 'hr@acme.com',
      subject: 'Interview',
      date: '2026-12-18',
      snippet: 'hi',
      category: 'interview'
    });
    expect(store.listMessages('a1')).toHaveLength(1);
    store.clearAll();
    expect(store.listMessages('a1')).toEqual([]);
    store.close();
  });

  it('EmailCredentialStore.clearAll() leaves an empty accounts file (not deleted-then-broken)', () => {
    const dir = tmpDir('jobly-wipe-');
    const creds = new EmailCredentialStore(dir, new MemorySafeStorage());
    creds.saveAccount({ id: 'a1', host: 'imap.gmail.com', port: 993, user: 'x@y.com', password: 'p' });
    expect(creds.listAccounts()).toHaveLength(1);

    creds.clearAll();

    expect(creds.listAccounts()).toEqual([]);
    const file = JSON.parse(readFileSync(join(dir, 'email-accounts.json'), 'utf8')) as unknown[];
    expect(Array.isArray(file)).toBe(true);
    expect(file).toEqual([]);
  });
});

describe('wipeAllUserData (issue #264)', () => {
  interface Harness {
    userData: string;
    chat: ChatStore;
    apply: ApplyStore;
    approvals: ApprovalStore;
    learned: LearnedAnswerStore;
    settings: SettingsStore;
    resume: ResumeStore;
    email: EmailStore;
    creds: EmailCredentialStore;
    blockers: OutstandingBlockerRegistry;
    runOutcomes: string;
    jobLogs: string;
    memoryFile: string;
    cancelRunning: ReturnType<typeof vi.fn>;
  }

  async function makeHarness(): Promise<Harness> {
    const userData = tmpDir('jobly-wipe-all-');
    mkdirSync(join(userData, 'apply-state'), { recursive: true });
    mkdirSync(join(userData, 'memory'), { recursive: true });
    const chat = await ChatStore.create(join(userData, 'jobly.db'));
    const apply = await ApplyStore.create(join(userData, 'apply.db'));
    const approvals = await ApprovalStore.create(join(userData, 'approvals.db'));
    const learned = await LearnedAnswerStore.create(join(userData, 'learned.db'));
    const settings = await SettingsStore.create(join(userData, 'settings.db'));
    const resume = await ResumeStore.create(join(userData, 'resume.db'));
    const email = await EmailStore.create(join(userData, 'email.db'));
    const creds = new EmailCredentialStore(userData, new MemorySafeStorage());
    const blockers = new OutstandingBlockerRegistry(userData);

    // Seed every store + file.
    const conv = chat.createConversation('seed');
    chat.appendMessage(conv.id, 'user', 'find me a job');
    apply.enqueue(JOB);
    apply.setState('j1', 'filling');
    apply.enqueue({ ...JOB, id: 'j2' });
    apply.setState('j2', 'filling');
    apply.setState('j2', 'awaiting-review');
    apply.enqueue({ ...JOB, id: 'j3' });
    apply.setState('j3', 'filling');
    apply.setState('j3', 'awaiting-review');
    apply.setState('j3', 'submitted');
    approvals.approve({ ...JOB, id: 'j9' } as never);
    learned.save('Sponsorship?', 'No');
    settings.saveAnswer('Notice period?', '2 weeks');
    settings.setPreference('theme', 'dark');
    settings.setEmailConfig({ host: 'imap.gmail.com', port: 993, user: 'x@y.com', password: 'p' });
    resume.save({ title: 'Eng', skills: ['ts'], summary: 's', text: 't' } as never, 'cv.pdf');
    creds.saveAccount({ id: 'a1', host: 'imap.gmail.com', port: 993, user: 'x@y.com', password: 'p' });
    email.upsertMessage({
      accountId: 'a1',
      uid: 1,
      from: 'a@b.c',
      subject: 's',
      date: '2026-12-18',
      snippet: 'x',
      category: 'other'
    });
    writeFileSync(
      join(userData, 'apply-state', 'outstanding_blockers.json'),
      JSON.stringify([{ job_id: 'j1' }])
    );
    writeFileSync(
      join(userData, 'apply-state', 'search_error.json'),
      JSON.stringify({ error: 'e', keywords: ['k'], jobs: [] })
    );
    const runOutcomes = runOutcomesFilePath(userData);
    appendRunOutcome(runOutcomes, {
      jobId: 'j3',
      title: 'Senior Software Engineer',
      company: 'Acme',
      outcome: 'submitted'
    });
    const jobLogs = jobLogsFilePath(userData);
    const logBuffer = new ApplyJobLogBuffer(() => 0, jobLogs);
    logBuffer.append('j1', 'info', 'started');
    const memoryFile = join(userData, 'memory', 'memory.json');
    writeFileSync(memoryFile, JSON.stringify({ episodes: [{ at: 't', group_id: 'g', text: 'x' }], facts: [] }));

    return {
      userData,
      chat,
      apply,
      approvals,
      learned,
      settings,
      resume,
      email,
      creds,
      blockers,
      runOutcomes,
      jobLogs,
      memoryFile,
      cancelRunning: vi.fn()
    };
  }

  it('empties every store and state file; cancelRunning fires for live rows first', async () => {
    const h = await makeHarness();
    const order: string[] = [];
    h.cancelRunning.mockImplementation((jobId: string) => {
      order.push(`cancel:${jobId}`);
    });
    const origClear = h.apply.clearAll.bind(h.apply);
    h.apply.clearAll = () => {
      order.push('clearAll');
      origClear();
    };

    const result = await wipeAllUserData({
      chat: h.chat,
      apply: h.apply,
      approvals: h.approvals,
      learned: h.learned,
      settings: h.settings,
      resume: h.resume,
      email: h.email,
      creds: h.creds,
      blockerRegistry: h.blockers,
      cancelRunning: h.cancelRunning,
      userDataDir: h.userData
    });

    expect(result.ok).toBe(true);

    // chats gone
    expect(h.chat.listConversations()).toEqual([]);
    // apply queue + history gone
    expect(h.apply.list()).toEqual([]);
    // approvals, learned, settings, resume gone
    expect(h.approvals.list()).toEqual([]);
    expect(h.learned.list()).toEqual([]);
    expect(h.settings.listAnswers()).toEqual([]);
    expect(h.settings.getEmailConfig()).toBeNull();
    expect(h.settings.getProfile().name).toBe('');
    expect(h.settings.getPreference('theme')).toBeNull();
    expect(h.resume.get()).toBeNull();
    // email feed + credentials gone
    expect(h.email.listMessages('a1')).toEqual([]);
    expect(h.creds.listAccounts()).toEqual([]);
    // state files gone
    expect(existsSync(join(h.userData, 'apply-state', 'outstanding_blockers.json'))).toBe(false);
    expect(existsSync(join(h.userData, 'apply-state', 'search_error.json'))).toBe(false);
    expect(existsSync(h.runOutcomes)).toBe(false);
    expect(existsSync(h.jobLogs)).toBe(false);
    expect(existsSync(h.memoryFile)).toBe(false);
    // live rows cancelled BEFORE anything was deleted
    expect(h.cancelRunning).toHaveBeenCalledWith('j1');
    expect(h.cancelRunning).toHaveBeenCalledWith('j2');
    expect(order.indexOf('cancel:j1')).toBeLessThan(order.indexOf('clearAll'));

    h.chat.close();
    h.apply.close();
    h.approvals.close();
    h.learned.close();
    h.settings.close();
    h.resume.close();
    h.email.close();
  });

  it('is idempotent — a second wipe still returns ok', async () => {
    const h = await makeHarness();
    const first = await wipeAllUserData({
      chat: h.chat,
      apply: h.apply,
      approvals: h.approvals,
      learned: h.learned,
      settings: h.settings,
      resume: h.resume,
      email: h.email,
      creds: h.creds,
      blockerRegistry: h.blockers,
      cancelRunning: h.cancelRunning,
      userDataDir: h.userData
    });
    expect(first.ok).toBe(true);
    const second = await wipeAllUserData({
      chat: h.chat,
      apply: h.apply,
      approvals: h.approvals,
      learned: h.learned,
      settings: h.settings,
      resume: h.resume,
      email: h.email,
      creds: h.creds,
      blockerRegistry: h.blockers,
      cancelRunning: h.cancelRunning,
      userDataDir: h.userData
    });
    expect(second.ok).toBe(true);
    expect(h.apply.list()).toEqual([]);

    h.chat.close();
    h.apply.close();
    h.approvals.close();
    h.learned.close();
    h.settings.close();
    h.resume.close();
    h.email.close();
  });

  it('MemoryClient has a reset for the local fallback file (memory.json wiped)', async () => {
    // The wipe removes memory/memory.json; MemoryClient must then start a
    // fresh local file instead of appending to a deleted file's ghost.
    const dir = tmpDir('jobly-mem-');
    const client = new MemoryClient({
      baseUrl: '',
      enabled: false,
      localDir: dir
    });
    // writes the local fallback file
    (client as unknown as { writeLocal: (f: unknown) => void }).writeLocal({
      episodes: [{ at: 't', group_id: 'g', text: 'x' }],
      facts: []
    });
    expect(existsSync(join(dir, 'memory.json'))).toBe(true);
    client.resetLocal();
    expect(existsSync(join(dir, 'memory.json'))).toBe(false);
    expect(client.status.localCount).toBe(0);
  });
});
