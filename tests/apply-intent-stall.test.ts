import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import type { JobSearchOutcome } from '../src/main/chat';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';

/**
 * REPRO (production autonomy bug, v0.3.9): the user typed
 *   "Apply to the 3 best-fit jobs in my queue. Use my saved Chrome profile,
 *    attach my resume, ... Don't auto-submit — I want to check each one."
 * The app showed "jobs found for you" then NOTHING: no run, no error, no
 * question. Dead end.
 *
 * Contract (the fix): the chat agent must ALWAYS either start the requested
 * action or ask a clarifying question — never go silent after an
 * announcement. Specifically:
 *  1. An apply-intent message with an apply handler wired → the handler RUNS
 *     (the run starts) and the narration says what started.
 *  2. An apply-intent message with NO apply handler wired → the reply is a
 *     clarifying question telling the user how to start the run (never
 *     silence, never a false "I'll work through these in order").
 *  3. Search/match intents keep the existing behavior byte-for-byte.
 */

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-apply-stall-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

const APPLY_PROMPT =
  'Apply to the 3 best-fit jobs in my queue. Use my saved Chrome profile, attach my resume, and if there\'s a cover letter field use my cover letter file. If any required field is missing from my profile, list it for me before review instead of guessing. Don\'t auto-submit — I want to check each one.';

// index.ts wires detectIntent as: detectJobIntent(t) !== null || isJobIntent(t)
const detectIntent = (t: string): boolean =>
  detectJobIntent(t) !== null || isJobIntent(t);

const searchPipeline = async (): Promise<JobSearchOutcome> => ({ jobs: [{ title: 'x' }] });

describe('repro — apply intent never goes silent after an announcement', () => {
  it('apply intent with a wired apply handler STARTS the run', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const applyStart = vi.fn(async () => ({ ok: true, started: true, queued: 3 }));

    const { assistant } = await handleChatSend(store, conv.id, APPLY_PROMPT, {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline,
      applyIntent: applyStart
    } as never);

    expect(applyStart).toHaveBeenCalledTimes(1);
    // The narration must confirm the action actually started — not a false
    // "I'll work through these in order" promise with nothing behind it.
    expect(assistant.content).toMatch(/started|starting|working through/i);
    store.close();
  });

  it('apply intent WITHOUT a wired handler asks a clarifying question (never silence)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();

    const { assistant } = await handleChatSend(store, conv.id, 'apply to the 3 best-fit jobs in my queue', {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline
      // NO applyIntent handler
    } as never);

    // The reply must ask/guide — a question or a pointer to chat apply intent.
    expect(assistant.content).toMatch(/\?|apply to the jobs in my queue/i);
    store.close();
  });

  it('search intent keeps the existing search narration', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();

    const { assistant } = await handleChatSend(store, conv.id, 'find me remote TypeScript roles', {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline
    } as never);

    expect(assistant.content).toMatch(/found 1 role/);
    store.close();
  });
});
