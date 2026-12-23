import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { handleChatSend, type JobSearchOutcome } from '../src/main/chat';
import { ChatStore } from '../src/main/db';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (_messages: unknown, onDelta: (delta: string) => void) => {
    onDelta('ADVICE_REPLY');
  })
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-advice-route-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

// Mirrors index.ts: detectIntent is the OR of the router and legacy check.
const detectIntent = (t: string): boolean =>
  detectJobIntent(t) !== null || isJobIntent(t);

const ADVICE_PROMPTS = [
  'give me a long list of tips for staying organized during a job search',
  'Write a detailed guide of at least 600 words explaining how I should stay organized during a job search: tracking applications, follow-ups, interview prep, and weekly reviews'
];

describe('issue #375 — long-form advice prompts with "job search" reach the LLM', () => {
  it.each(ADVICE_PROMPTS)('does not classify %j as a job-search request', (prompt) => {
    expect(detectJobIntent(prompt)).toBeNull();
    expect(isJobIntent(prompt)).toBe(false);
  });

  it.each(ADVICE_PROMPTS)('routes %j to the LLM, not the job-search pipeline', async (prompt) => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn(async (): Promise<JobSearchOutcome> => ({
      jobs: [{ title: 'Mock role' }]
    }));
    const res = await handleChatSend(store, conv.id, prompt, {
      onDelta: () => {},
      detectIntent,
      jobSearch
    } as never);

    expect(jobSearch).not.toHaveBeenCalled();
    expect(res.assistant.content).toBe('ADVICE_REPLY');
    expect(res.jobSearch).toBeNull();
    store.close();
  });
});
