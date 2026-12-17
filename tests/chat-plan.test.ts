import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend, type JobSearchOutcome } from '../src/main/chat';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { buildPlanCard } from '../src/main/apply-plan';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-chat-plan-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}
const detectIntent = (t: string): boolean =>
  detectJobIntent(t) !== null || isJobIntent(t);
const searchPipeline = async (): Promise<JobSearchOutcome> => ({ jobs: [] });
const queueRows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', fit_score: 88, state: 'queued', excluded: 0 }
];

describe('plan card on apply intent', () => {
  it('returns the plan card alongside the narration', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const plan = buildPlanCard(queueRows, 'guided');
    const { assistant, plan: resultPlan } = (await handleChatSend(
      store,
      conv.id,
      'apply to the 2 best-fit jobs in my queue',
      {
        onDelta: () => {},
        detectIntent,
        jobSearch: searchPipeline,
        applyIntent: async () => ({ ok: true, started: true, queued: 2, plan })
      } as never
    )) as { assistant: { content: string }; plan?: unknown };

    expect(resultPlan).toEqual(plan);
    expect(assistant.content).toMatch(/started|working through/i);
    store.close();
  });

  it('ask-first pending plan narrates an offer, not a started run', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const plan = buildPlanCard(queueRows, 'ask-first');
    const applyStart = vi.fn(async () => ({
      ok: true,
      started: false,
      queued: 2,
      pendingConfirmation: true,
      plan
    }));
    const { assistant } = await handleChatSend(
      store,
      conv.id,
      'apply to the 2 best-fit jobs in my queue',
      {
        onDelta: () => {},
        detectIntent,
        jobSearch: searchPipeline,
        applyIntent: applyStart
      } as never
    );
    expect(applyStart).toHaveBeenCalledTimes(1);
    expect(assistant.content).toMatch(/Proceed/i);
    expect(assistant.content).not.toMatch(/Started applying/i);
    store.close();
  });
});
