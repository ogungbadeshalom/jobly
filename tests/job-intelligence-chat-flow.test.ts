// Issue #273 end-to-end (chat layer): "find me new matches" routes through
// the fresh-sweep handler — never the keyword-search pipeline (which would
// auto-enqueue via jobs:results), never apply. Narration is present-only.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleChatSend, freshMatchNarration, type JobSearchOutcome } from '../src/main/chat';
import { ChatStore } from '../src/main/db';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-fresh-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

const detectIntent = (t: string): boolean => detectJobIntent(t) !== null || isJobIntent(t);

describe('#273 chat routes fresh asks to the sweep handler', () => {
  it.each(['find me new matches', 'any new jobs for me?'])('%s → sweep handler, narration present-only', async (text) => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const jobSearch = vi.fn(async (input: string): Promise<JobSearchOutcome> => {
      // The main-process pipeline tags sweep outcomes; simulate it.
      expect(detectJobIntent(input)).toBe('fresh');
      return { jobs: [{ title: 'Dev', fit: { score: 80 } }], freshSweep: true, seenSkipped: 2 } as never;
    });
    const applyIntent = vi.fn();
    const { assistant } = await handleChatSend(store, conv.id, text, {
      onDelta: () => {},
      detectIntent,
      jobSearch,
      applyIntent
    } as never);
    expect(jobSearch).toHaveBeenCalledTimes(1);
    expect(applyIntent).not.toHaveBeenCalled();
    // Present-only narration — no auto-queue claims, ends in a question.
    expect(assistant.content).toMatch(/new match/i);
    expect(assistant.content).not.toMatch(/i'll work through these/i);
    expect(assistant.content).toMatch(/\?$/);
    store.close();
  });

  it('plain searches keep the SEARCH narration (regression guard)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const { assistant } = await handleChatSend(store, conv.id, 'find me software engineering roles', {
      onDelta: () => {},
      detectIntent,
      jobSearch: async () => ({ jobs: [{ title: 'Dev', fit: { score: 90 } }] })
    } as never);
    expect(assistant.content).toMatch(/searched the job feeds/i);
    store.close();
  });
});

describe('#273 freshMatchNarration vs jobSearchNarration split', () => {
  it('the sweep narration never borrows search copy', () => {
    const fresh = freshMatchNarration({ jobs: [{ title: 'Dev', fit: { score: 80 } }] });
    expect(fresh).not.toMatch(/work through these/i);
    expect(fresh).toMatch(/nothing was queued/i);
  });
});
