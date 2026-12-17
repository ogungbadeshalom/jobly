import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ensureActOrAsk,
  isActOrAskCompliant,
  handlerNarrationCorpus,
  handleChatSend,
  type JobSearchOutcome
} from '../src/main/chat';
import { ChatStore } from '../src/main/db';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { buildPlanCard } from '../src/main/apply-plan';
import { streamChat } from '../src/main/llm';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-act-ask-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}
const detectIntent = (t: string): boolean =>
  detectJobIntent(t) !== null || isJobIntent(t);

/**
 * Act-or-ask contract (v0.4.0): every deterministic handler narration must
 * either report an action taken/in progress, or end with a question / an
 * explicit next-step option. An announcement that stops dead is a bug class.
 */
describe('chat never announces then stops', () => {
  it('every handler narration in the corpus satisfies act-or-ask', () => {
    const corpus = handlerNarrationCorpus();
    expect(corpus.length).toBeGreaterThanOrEqual(6);
    for (const item of corpus) {
      expect(isActOrAskCompliant(item.text, item.result), `${item.name}: ${item.text}`).toBe(true);
    }
  });

  it('lints catch a bare announcement and ensureActOrAsk appends a follow-up', () => {
    const bare = 'I searched the job feeds and found 3 roles for you.';
    expect(isActOrAskCompliant(bare)).toBe(false);
    const fixed = ensureActOrAsk(bare);
    expect(isActOrAskCompliant(fixed)).toBe(true);
    expect(fixed.startsWith(bare)).toBe(true);
  });

  it.each<{
    name: string;
    text: string;
    handlers: Record<string, unknown>;
  }>([
    {
      name: 'search success',
      text: 'find me remote TypeScript roles',
      handlers: { jobSearch: async (): Promise<JobSearchOutcome> => ({ jobs: [{ title: 'Dev' }] }) }
    },
    {
      name: 'search empty',
      text: 'find me remote TypeScript roles',
      handlers: { jobSearch: async (): Promise<JobSearchOutcome> => ({ jobs: [] }) }
    },
    {
      name: 'search error',
      text: 'find me remote TypeScript roles',
      handlers: { jobSearch: async (): Promise<JobSearchOutcome> => ({ error: 'feed down' }) }
    },
    {
      name: 'apply started',
      text: 'apply to the best-fit jobs in my queue',
      handlers: {
        applyIntent: async () => ({
          ok: true,
          started: true,
          queued: 2,
          plan: buildPlanCard(
            [
              { job_id: 'j1', title: 'Dev', company: 'Acme', fit_score: 90, state: 'queued', excluded: 0 },
              { job_id: 'j2', title: 'Dev', company: 'Globex', fit_score: 80, state: 'queued', excluded: 0 }
            ],
            'guided'
          )
        })
      }
    },
    {
      name: 'apply plan offer',
      text: 'apply to the best-fit jobs in my queue',
      handlers: {
        applyIntent: async () => ({
          ok: true,
          started: false,
          queued: 1,
          pendingConfirmation: true,
          plan: buildPlanCard(
            [{ job_id: 'j1', title: 'Dev', company: 'Acme', fit_score: 90, state: 'queued', excluded: 0 }],
            'ask-first'
          )
        })
      }
    },
    {
      name: 'apply blocked',
      text: 'apply to the best-fit jobs in my queue',
      handlers: { applyIntent: async () => ({ ok: false, blocked: ['profile'], error: 'missing' }) }
    }
  ])('handleChatSend preserves act-or-ask: $name', async ({ text, handlers }) => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const { assistant } = await handleChatSend(store, conv.id, text, {
      onDelta: () => {},
      detectIntent,
      jobSearch: async (): Promise<JobSearchOutcome> => ({ jobs: [] }),
      ...handlers
    } as never);
    expect(isActOrAskCompliant(assistant.content)).toBe(true);
    store.close();
  });

  it('gateway-busy fallback asks the user to retry (act-or-ask)', async () => {
    (streamChat as unknown as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('AI gateway busy (429) — rate limited, retry shortly')
    );
    const store = await tmpStore();
    const conv = store.createConversation();
    const { assistant } = await handleChatSend(store, conv.id, 'hello', { onDelta: () => {} });
    expect(assistant.content).toMatch(/try again/i);
    expect(isActOrAskCompliant(assistant.content)).toBe(true);
    store.close();
  });
});
