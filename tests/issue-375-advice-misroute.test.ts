// Issue #375 (QA repros): long-form advice prompts misrouted to the job
// search pipeline, which auto-enqueued 3 jobs with zero user confirmation.
// Two halves:
//  1. Classification — informational shapes ("give me a list of tips…",
//     "write a guide…", "how do I…", "advice about…") containing incidental
//     "job search" phrasing must classify CHAT/ASK → LLM, never the search
//     pipeline. Regressions: real search/apply/manage asks still route.
//  2. Auto-enqueue gate — a chat-initiated search is display-only until the
//     plan-card Proceed step; narration never claims "I'll work through
//     these in order" for it.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectJobIntent, classifyIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { handleChatSend, jobSearchNarration, type JobSearchOutcome } from '../src/main/chat';
import { ChatStore } from '../src/main/db';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-375-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

const ADVICE_REPROS = [
  'give me a list of tips for staying organized during a job search',
  'write a guide about staying confident during a job search',
  'how do I stay motivated during a job search?',
  'advice about handling rejection during a job search',
  'what are the best practices for following up during a job search?'
];

describe('#375 advice prompts never classify as search', () => {
  it.each(ADVICE_REPROS)('detectJobIntent(%s) → null', (text) => {
    expect(detectJobIntent(text)).toBeNull();
  });

  it.each(ADVICE_REPROS)('isJobIntent(%s) → false (pipeline gate closed)', (text) => {
    expect(isJobIntent(text)).toBe(false);
  });

  it.each(ADVICE_REPROS)('classifyIntent(%s) → ASK (reaches the LLM)', (text) => {
    expect(classifyIntent(text).intent).toBe('ASK');
  });

  it('the composed detectIntent gate (index.ts wiring) is closed for advice prompts', () => {
    const detectIntent = (t: string): boolean => detectJobIntent(t) !== null || isJobIntent(t);
    for (const text of ADVICE_REPROS) expect(detectIntent(text)).toBe(false);
  });
});

describe('#375 regressions: real intents still route', () => {
  it('search/apply/manage keeps its pipeline', () => {
    expect(detectJobIntent('find me jobs')).toBe('search');
    expect(detectJobIntent('search for frontend roles')).toBe('search');
    expect(detectJobIntent('find me remote TypeScript roles')).toBe('search');
    expect(detectJobIntent('apply to the best-fit jobs in my queue')).toBe('apply');
    expect(detectJobIntent('improve on my resume')).toBeNull();
    expect(detectJobIntent('stop the run')).toBe('queue-stop');
    expect(classifyIntent('stop the run').intent).toBe('MANAGE');
    expect(classifyIntent('list the queued jobs').intent).toBe('MANAGE');
    expect(classifyIntent('pause the run').intent).toBe('MANAGE');
  });

  it('isJobIntent keeps real search gates open', () => {
    expect(isJobIntent('find me jobs')).toBe(true);
    expect(isJobIntent('search for frontend roles')).toBe(true);
    expect(isJobIntent('improve on my resume')).toBe(false);
    expect(isJobIntent('wipe the queues')).toBe(false);
  });
});

describe('#375 auto-enqueue gate: chat search is display-only until Proceed', () => {
  it('chat-initiated search narration never claims auto-queueing and points at the plan flow', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn(async (): Promise<JobSearchOutcome> => {
      // The main-process pipeline tags chat-initiated outcomes; simulate it.
      return {
        jobs: [
          { title: 'Dev A', fit: { score: 91 } },
          { title: 'Dev B', fit: { score: 84 } },
          { title: 'Dev C', fit: { score: 77 } }
        ],
        chatInitiated: true
      };
    });
    const { assistant } = await handleChatSend(store, conv.id, 'find me frontend roles', {
      onDelta: () => {},
      jobSearch
    } as never);
    expect(jobSearch).toHaveBeenCalledTimes(1);
    // Nothing was queued without the plan-card Proceed step.
    expect(assistant.content).toMatch(/nothing has been queued/i);
    expect(assistant.content).not.toMatch(/i'll work through these/i);
    expect(assistant.content).toMatch(/apply to the best ones/i);
    store.close();
  });

  it('panel-style search narration is unchanged (regression guard)', () => {
    const text = jobSearchNarration({ jobs: [{ title: 'Dev', fit: { score: 90 } }] });
    expect(text).toMatch(/i'll work through these/i);
  });

  it('chatInitiated narration stays act-or-ask compliant', () => {
    const text = jobSearchNarration({
      jobs: [{ title: 'Dev', fit: { score: 90 } }],
      chatInitiated: true
    });
    expect(text).toMatch(/\?$/);
    expect(text).not.toMatch(/work through these/i);
  });
});
