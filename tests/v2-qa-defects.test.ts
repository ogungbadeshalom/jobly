import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * v2 final QA regression tests (session 4910f9f0 report):
 * 1. job-intent messages must NOT also hit the LLM (no refusal racing the modal)
 * 2. chat:status lines emitted per pipeline stage, in order, and the stylesheet
 *    carries the modal entrance animation
 * 3. enqueue UPSERTS so a re-approval refreshes a dead loopback URL
 * 4. resume upload persists name/email/phone on the stored profile
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

// ── Defect 1: pipeline instead of LLM ─────────────────────────────────────

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (_messages, onDelta) => {
    onDelta("I can't pull live job listings");
    return "I can't pull live job listings";
  })
}));

import { ChatStore } from '../src/main/db';
import { handleChatSend, jobSearchNarration } from '../src/main/chat';
import { streamChat } from '../src/main/llm';

describe('defect 1: job intent never reaches the LLM', () => {
  it('"find me software engineering roles" runs the pipeline with ZERO LLM calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-d1-'));
    dirs.push(dir);
    const store = await ChatStore.create(join(dir, 't.db'));
    const conv = store.createConversation();
    const statuses: string[] = [];
    const result = await handleChatSend(store, conv.id, 'find me software engineering roles', {
      onDelta: () => {},
      onStatus: (_id, s) => statuses.push(s),
      jobSearch: async (_text, onStatus) => {
        onStatus('Searching job feeds…');
        onStatus('Found 2 matching roles');
        return {
          jobs: [
            { id: 'j1', title: 'Senior Software Engineer', fit: { score: 55 } },
            { id: 'j2', title: 'Frontend Engineer', fit: { score: 27 } }
          ]
        };
      }
    });

    // the LLM was never called — no refusal text anywhere
    expect(streamChat).not.toHaveBeenCalled();
    expect(result.assistant.content).not.toMatch(/can't|cannot|unable/i);
    expect(result.jobSearch).not.toBeNull();

    // the persisted reply is the deterministic narration, not a refusal
    const persisted = store.loadMessages(conv.id);
    expect(persisted).toHaveLength(2);
    expect(persisted[1].content).not.toMatch(/can't pull|cannot access/i);
    store.close();
  });

  it('non-job messages still go through the LLM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-d1b-'));
    dirs.push(dir);
    const store = await ChatStore.create(join(dir, 't.db'));
    const conv = store.createConversation();
    await handleChatSend(store, conv.id, 'hello', { onDelta: () => {} });
    expect(streamChat).toHaveBeenCalled();
    expect(store.loadMessages(conv.id)[1].content).toContain("can't pull");
    store.close();
  });

  it('narration uses queued-model copy, not stale checkbox copy (v15-2)', () => {
    const ok = jobSearchNarration({ jobs: [{ title: 'SE', fit: { score: 80 } }] });
    expect(ok).toContain("use 'Don't apply' on any you want me to skip");
    expect(ok).not.toMatch(/tick the ones/i);
  });

  it('narration describes results and never claims incapacity', () => {
    const ok = jobSearchNarration({ jobs: [{ title: 'SE', fit: { score: 80 } }] });
    expect(ok).toMatch(/found 1 role/i);
    expect(ok).toMatch(/80%/);
    expect(ok).not.toMatch(/can't|cannot|unable/i);
    expect(jobSearchNarration({ jobs: [] })).toMatch(/nothing matched/i);
    expect(jobSearchNarration({ error: 'ECONNREFUSED' })).toMatch(/Try again/i);
  });
});

// ── Defect 2: status transcript + stylesheet animation ────────────────────

describe('defect 2: status stages emit in order and stylesheet animates', () => {
  it('emits chat:status lines per stage, in order, before jobs:results', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-d2-'));
    dirs.push(dir);
    const store = await ChatStore.create(join(dir, 't.db'));
    const conv = store.createConversation();
    const statuses: string[] = [];
    const seen: string[] = [];
    await handleChatSend(store, conv.id, 'find me software engineering roles', {
      onDelta: () => {},
      onStatus: (_id, s) => statuses.push(s),
      jobSearch: async (_text, onStatus) => {
        onStatus('Searching job feeds…');
        onStatus('Found 3 matching roles');
        onStatus('Scoring 3 jobs against your resume…');
        onStatus('Top match: Senior Software Engineer — 55%');
        seen.push('jobs:results');
        return { jobs: [] };
      }
    });
    expect(statuses).toEqual([
      'Searching job feeds…',
      'Found 3 matching roles',
      'Scoring 3 jobs against your resume…',
      'Top match: Senior Software Engineer — 55%'
    ]);
    // the modal opens only after all statuses have been emitted
    expect(seen).toEqual(['jobs:results']);
    store.close();
  });

  it('stylesheet contains the modal entrance animation and status-line animation', () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(css).toContain('@keyframes jobs-modal-in');
    expect(css).toMatch(/\.jobs-modal\s*{[^}]*animation:\s*jobs-modal-in/);
    expect(css).toContain('@keyframes status-line-in');
    expect(css).toMatch(/\.msg\.status-line[^{]*{[^}]*animation:\s*status-line-in/);
  });

  it('App.tsx renders status lines inline in the message list', () => {
    const tsx = readFileSync(join(__dirname, '..', 'src', 'renderer', 'App.tsx'), 'utf8');
    expect(tsx).toContain('onChatStatus');
    expect(tsx).toContain('statusLines.map');
    expect(tsx).toContain('msg status-line');
    expect(tsx).toContain('role="status"');
  });
});

// ── Defect 3: enqueue UPSERT refreshes dead URLs ──────────────────────────

import { ApplyStore } from '../src/main/apply-queue';

describe('defect 3: re-approve refreshes the URL (UPSERT, not DO NOTHING)', () => {
  it('approve → restart with new mock port → re-approve → row URL updates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-d3-'));
    dirs.push(dir);
    const dbPath = join(dir, 'apply.db');

    // session 1: mock server on port 50001
    const s1 = await ApplyStore.create(dbPath);
    s1.enqueue({ id: 'mock-1', title: 'SE', company: 'Acme', url: 'http://127.0.0.1:50001/ats/mock-1', source: 'mock' });
    s1.setState('mock-1', 'filling');
    s1.setState('mock-1', 'failed', 'ERR_CONNECTION_REFUSED');
    s1.close();

    // session 2: mock server rebinds on a new port; the old URL is dead
    const s2 = await ApplyStore.create(dbPath);
    s2.enqueue({ id: 'mock-1', title: 'SE', company: 'Acme', url: 'http://127.0.0.1:62022/ats/mock-1', source: 'mock' });
    const row = s2.getByJobId('mock-1')!;
    expect(row.url).toBe('http://127.0.0.1:62022/ats/mock-1');
    expect(row.state).toBe('queued'); // re-approved → retryable again
    expect(row.error).toBe('');
    // still exactly one row (no duplicate insert)
    expect(s2.list()).toHaveLength(1);
    s2.close();
  });

  it('re-approving an already-queued job refreshes metadata without resetting anything else', async () => {
    const store = await ApplyStore.create(join(mkdtempSync(join(tmpdir(), 'jobly-d3b-')), 'apply.db'));
    store.enqueue({ id: 'j1', title: 'Old Title', company: 'Old', url: 'https://old', source: 'x' });
    store.enqueue({ id: 'j1', title: 'New Title', company: 'New', url: 'https://new', source: 'y' });
    const row = store.getByJobId('j1')!;
    expect(row.title).toBe('New Title');
    expect(row.url).toBe('https://new');
    expect(store.list()).toHaveLength(1);
    store.close();
  });

  it('sweepStaleLoopbackRows still clears stale non-submitted loopback rows at startup', async () => {
    const store = await ApplyStore.create(join(mkdtempSync(join(tmpdir(), 'jobly-d3c-')), 'apply.db'));
    store.enqueue({ id: 'loop', title: 'SE', company: 'Acme', url: 'http://127.0.0.1:9999/ats/loop', source: 'mock' });
    expect(store.sweepStaleLoopbackRows()).toEqual(['loop']);
    expect(store.list()).toHaveLength(0);
    store.close();
  });
});

// ── Defect 4: stored profile carries contacts ─────────────────────────────

import { ResumeStore } from '../src/main/resume-store';
import { deriveProfile } from '../src/main/resume-parse';

const RESUME_TEXT = `Shalom Ogungbade
Software Engineer

SUMMARY
Backend engineer building TypeScript services.

SKILLS
TypeScript, React, Node.js, PostgreSQL

EXPERIENCE
Built APIs at Acme.
Email: shalom@example.com
Phone: +234 801 234 5678`;

describe('defect 4: resume upload persists contact fields', () => {
  it('upload resume with contacts → stored profile has name/email/phone', async () => {
    const store = await ResumeStore.create(join(mkdtempSync(join(tmpdir(), 'jobly-d4-')), 'resume.db'));
    const profile = deriveProfile(RESUME_TEXT);
    expect(profile.email).toBe('shalom@example.com');
    expect(profile.phone).toContain('234');
    expect(profile.name).toBe('Shalom Ogungbade');
    store.save(profile, 'cv.pdf');
    const stored = store.get()!;
    expect(stored.name).toBe('Shalom Ogungbade');
    expect(stored.email).toBe('shalom@example.com');
    expect(stored.phone).toContain('234');
    store.close();
  });

  it('persists contacts across a db reopen (no apply-time re-extraction needed)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-d4b-'));
    dirs.push(dir);
    const dbPath = join(dir, 'resume.db');
    const s1 = await ResumeStore.create(dbPath);
    s1.save(deriveProfile(RESUME_TEXT), 'cv.pdf');
    s1.close();
    const s2 = await ResumeStore.create(dbPath);
    expect(s2.get()!.email).toBe('shalom@example.com');
    s2.close();
  });

  it('updateContacts backfills an older profile saved without contacts', async () => {
    const store = await ResumeStore.create(join(mkdtempSync(join(tmpdir(), 'jobly-d4c-')), 'resume.db'));
    store.save({ ...deriveProfile(RESUME_TEXT), name: '', email: '', phone: '' }, 'old.pdf');
    expect(store.get()!.email).toBeUndefined();
    store.updateContacts(deriveProfile(RESUME_TEXT));
    const stored = store.get()!;
    expect(stored.name).toBe('Shalom Ogungbade');
    expect(stored.email).toBe('shalom@example.com');
    store.close();
  });

  it('index.ts getProfileData persists re-derived contacts back to the store', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(src).toContain('updateContacts');
  });
});

// ── Trivial extra: ATS links open in the real browser ─────────────────────

describe('ATS links open in the system browser (Chrome)', () => {
  it('main registers an http(s)-validated open-external handler', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    expect(src).toContain("ipcMain.handle('open-external'");
    expect(src).toContain('shell.openExternal');
    expect(src).toMatch(/protocol !== 'http:' && parsed\.protocol !== 'https:'/);
  });

  it('preload exposes openExternal', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf8');
    expect(src).toContain("invoke('open-external'");
  });

  it('JobsModal routes link clicks through openExternal', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'JobsModal.tsx'), 'utf8');
    expect(src).toContain('openExternal');
    expect(src).toContain('e.preventDefault()');
  });
});
