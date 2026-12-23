import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { buildLlmMessages, SYSTEM_PROMPT, PromptContext } from '../src/main/system-prompt';
import { streamChat } from '../src/main/llm';

/**
 * Issue #406 (HIGH — trust erosion): LLM-routed chat turns asserted FALSE app
 * state ("0 jobs queued, 0 applied, no genuine search run" while the ledger
 * showed 3 rows and a completed run) and made false promises ("I'll search the
 * job feeds now") with no tool behind them.
 *
 * Fix:
 *  (1) INJECT STATE — every LLM turn gets an APP STATE block with the real
 *      queue/search/run numbers, so state claims are grounded.
 *  (2) RESTRICT PROMISES — the system prompt forbids promising actions the
 *      chat LLM cannot take (it has no tools; the deterministic pipeline does
 *      searches/queues/applies) and teaches routing instead.
 */

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (messages: unknown, onDelta: (d: string) => void) => {
    onDelta('Advice reply.');
    return 'Advice reply.';
  })
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
beforeEach(() => {
  vi.mocked(streamChat).mockClear();
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-406-test-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

describe('(1) state injection — APP STATE block is grounded in real data', () => {
  it('unit: 3 queued rows render as "3 queued" in the system message', () => {
    const msgs = buildLlmMessages([], {
      appState: { queueCounts: { queued: 3, submitted: 0, failed: 1 }, excludedCount: 2 }
    } as PromptContext);
    const sys = msgs[0].content;
    expect(sys).toContain('APP STATE');
    expect(sys).toContain('3 queued');
    expect(sys).toContain('0 submitted');
    expect(sys).toContain('1 failed');
    expect(sys).toContain('2 excluded');
  });

  it('unit: last search count and run status render into the block', () => {
    const msgs = buildLlmMessages([], {
      appState: { lastSearch: { resultCount: 12 }, runActive: false }
    } as PromptContext);
    const sys = msgs[0].content;
    expect(sys).toContain('12');
    expect(sys).toMatch(/no (application )?run|idle/i);
  });

  it('E2E repro: a chat turn on a profile with 3 queued rows injects "3 queued" into the LLM context (the model can no longer honestly say 0 queued)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    await handleChatSend(store, conv.id, 'how is my job hunt going?', {
      onDelta: () => {},
      context: {
        appState: { queueCounts: { queued: 3, submitted: 0, failed: 0 }, excludedCount: 0, lastSearch: { resultCount: 5 }, runActive: false }
      } as PromptContext
    } as never);
    expect(streamChat).toHaveBeenCalledTimes(1);
    const msgs = vi.mocked(streamChat).mock.calls[0][0] as Array<{ role: string; content: string }>;
    const sys = msgs.find((m) => m.role === 'system');
    expect(sys?.content).toContain('APP STATE');
    expect(sys?.content).toContain('3 queued');
    store.close();
  });

  it('recent deterministic narrations are included verbatim', () => {
    const msgs = buildLlmMessages([], {
      appState: {
        queueCounts: { queued: 1 },
        recentNarrations: ['I searched the job feeds and found 5 roles for you.']
      }
    } as PromptContext);
    expect(msgs[0].content).toContain('I searched the job feeds and found 5 roles for you.');
  });

  it('no appState → no APP STATE block (back-compat)', () => {
    const msgs = buildLlmMessages([{ role: 'user', content: 'hi' }]);
    expect(msgs[0].content).not.toContain('APP STATE (ground truth');
  });
});

describe('(2) no-action-promises rule in the system prompt', () => {
  it('forbids promising or announcing actions the chat model cannot take', () => {
    expect(SYSTEM_PROMPT).toMatch(/never promise|forbidden from promising|do not promise/i);
    expect(SYSTEM_PROMPT).toMatch(/no tools|cannot (run|execute|perform|search|queue|apply)/i);
  });

  it('teaches routing: point the user at the phrase that triggers the pipeline', () => {
    expect(SYSTEM_PROMPT).toMatch(/say ["']find me/i);
  });

  it('the old false-promise few-shot examples are GONE', () => {
    expect(SYSTEM_PROMPT).not.toContain("I'll search the job feeds");
    expect(SYSTEM_PROMPT).not.toContain('Searching the live job feeds');
    expect(SYSTEM_PROMPT).not.toContain("I'll queue the applications");
    expect(SYSTEM_PROMPT).not.toContain("I'll work through");
  });

  it('grounding rule: state claims must match the APP STATE numbers', () => {
    expect(SYSTEM_PROMPT).toMatch(/APP STATE/i);
    expect(SYSTEM_PROMPT).toMatch(/never claim.*0 queued|never say.*queue is empty|use (only )?these numbers/i);
  });
});

describe('(3) regressions — deterministic path and existing contracts unchanged', () => {
  it('advice repros still reach the LLM (no jobSearch handler needed)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const { assistant } = await handleChatSend(store, conv.id, 'how do I write a good resume summary?', {
      onDelta: () => {}
    } as never);
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(assistant.content).toBe('Advice reply.');
    store.close();
  });

  it('apply intent still routes to the deterministic handler, never the LLM', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const applyIntent = vi.fn(async () => ({ ok: true, started: false, queued: 0 }));
    await handleChatSend(store, conv.id, 'apply to the jobs in my queue', {
      onDelta: () => {},
      applyIntent,
      jobSearch: async () => ({ jobs: [] })
    } as never);
    expect(applyIntent).toHaveBeenCalledTimes(1);
    expect(streamChat).not.toHaveBeenCalled();
    store.close();
  });

  it('OPERATING PROCEDURE (control plane contract) stays embedded verbatim', () => {
    expect(SYSTEM_PROMPT).toContain('# OPERATING PROCEDURE — DETERMINISTIC CONTROL LAYER');
    expect(SYSTEM_PROMPT).toContain('2. STOP MEANS STOP.');
  });

  it('career history and app state blocks coexist', () => {
    const msgs = buildLlmMessages([], {
      careerRoles: [{ company: 'Acme', title: 'Senior Dev' }],
      appState: { queueCounts: { queued: 3 } }
    } as PromptContext);
    const sys = msgs[0].content;
    expect(sys).toContain('Career history');
    expect(sys).toContain('Senior Dev at Acme');
    expect(sys).toContain('3 queued');
  });
});
