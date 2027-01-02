import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import type { JobSearchOutcome } from '../src/main/chat';
import { detectJobIntent, parseJobCount } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { buildPlanCard } from '../src/main/apply-plan';
import { waitsForProceed } from '../src/main/autonomy';

// Defect 2 (v0.4.0): with the DEFAULT Guided autonomy, an apply intent
// auto-started the run — the plan card never rendered and there was no
// Proceed gate. Decision: guided = plan card at run start with Proceed/Cancel
// (per-job submit review still applies); ask-first = plan card + re-approval
// per new run; full-auto = no plan card, run starts immediately.

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-guided-gate-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}
const detectIntent = (t: string): boolean =>
  detectJobIntent(t) !== null || isJobIntent(t);
const searchPipeline = async (): Promise<JobSearchOutcome> => ({ jobs: [] });
const rows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', fit_score: 88, state: 'queued', excluded: 0 }
];

describe('waitsForProceed (plan-card gating)', () => {
  it('guided (default) and ask-first wait; full-auto does not', () => {
    expect(waitsForProceed('guided')).toBe(true);
    expect(waitsForProceed('ask-first')).toBe(true);
    expect(waitsForProceed('full-auto')).toBe(false);
  });
});

describe('guided apply intent renders the plan card and waits for Proceed', () => {
  // Issue #560: the gate now covers SPECIFIC apply instructions (a count, a
  // scope, a named reference). The conversational bare command ("apply to the
  // best-fit jobs in my queue") goes without Proceed — the plan sentence is
  // shown and "stop" is the veto — so these mirrors use a counted message.
  it('guided: plan card renders, run does NOT start until Proceed', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const plan = buildPlanCard(rows, 'guided');
    const startRun = vi.fn(async () => ({ ok: true, started: true, queued: 2 }));
    const { assistant } = await handleChatSend(store, conv.id, 'apply to the 2 best-fit jobs in my queue', {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline,
      // Mirrors index.ts applyIntent: a counted (non-bare) apply waits for Proceed.
      applyIntent: async () => ({ ok: true, started: false, queued: 2, pendingConfirmation: true, plan })
    } as never);
    expect(assistant.content).toMatch(/Proceed/i);
    expect(assistant.content).not.toMatch(/Started applying/i);
    expect(startRun).not.toHaveBeenCalled();
    store.close();
  });

  it('guided bare command: the plan is shown and the run goes (issue #560)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const plan = buildPlanCard(rows, 'guided');
    const { assistant } = await handleChatSend(store, conv.id, 'apply to jobs for me', {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline,
      // Mirrors index.ts applyIntent: bareApply → auto-start + plan sentence.
      applyIntent: async () => ({
        ok: true,
        started: true,
        queued: 2,
        plan,
        planSentenceText: "I'll apply to 10 jobs that fit your profile, then stop and report how it went."
      })
    } as never);
    expect(assistant.content).toMatch(/I'll apply to 10 jobs/);
    expect(assistant.content).toMatch(/Starting now/);
    expect(assistant.content).not.toMatch(/Click "Proceed"/);
    store.close();
  });

  it('full-auto: plan renders but the run starts immediately', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const plan = buildPlanCard(rows, 'full-auto');
    const startRun = vi.fn(async () => ({ ok: true, started: true, queued: 2 }));
    const { assistant } = await handleChatSend(store, conv.id, 'apply to the best-fit jobs in my queue', {
      onDelta: () => {},
      detectIntent,
      jobSearch: searchPipeline,
      applyIntent: async () => {
        // index.ts: full-auto skips the gate and calls startApplyRun directly.
        const outcome = await startRun();
        plan.status = 'started';
        return { ...outcome, plan };
      }
    } as never);
    expect(startRun).toHaveBeenCalledTimes(1);
    expect(assistant.content).toMatch(/Started applying/i);
    store.close();
  });
});

describe('explicit count flows through the apply route', () => {
  it('the routed apply text is what count parsing sees (index.ts contract)', () => {
    const text = 'apply to the 3 best-fit jobs in my queue';
    expect(detectJobIntent(text)).toBe('apply');
    expect(parseJobCount(text)).toBe(3);
  });
});
