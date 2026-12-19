import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleChatSend } from '../src/main/chat';
import { ChatStore } from '../src/main/db';
import { detectJobIntent, matchesQueueConfirm } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { QueueManager, type QueueManagerDeps } from '../src/main/queue-manage';

/**
 * Issue #265 end-to-end: "Can you wipe the queues in the applications
 * panel?" must act on the queue (via the queue manager) — never the search
 * pipeline (it auto-enqueues fetched jobs: "queues MORE jobs") and never the
 * apply pipeline. Covers the reported sentence, the arm→confirm two-step,
 * the armed window closing on an unrelated reply, and search/apply phrasing
 * immunity.
 */

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-q265-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

function makeDeps(): QueueManagerDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    rows: () => [
      { job_id: 'q1', title: 'T', company: 'A', state: 'queued', excluded: 0 },
      { job_id: 'f1', title: 'T', company: 'A', state: 'failed', excluded: 0 }
    ],
    stopAll: () => {
      calls.push('stopAll');
      return { ok: true, cancelled: 0 };
    },
    removeRow: (id) => {
      calls.push(`remove:${id}`);
      return { ok: true };
    },
    setExcluded: (id, ex) => {
      calls.push(`exclude:${id}:${ex}`);
      return { ok: true };
    }
  };
}

// Same wiring shape as index.ts's queueManage handler.
function wireQueueManage(m: QueueManager) {
  return (text: string, intent: ReturnType<typeof detectJobIntent>) => {
    if (m.isArmed() && matchesQueueConfirm(text)) return m.confirmWipe();
    if (m.isArmed()) m.disarm();
    switch (intent) {
      case 'queue-clear':
        return m.armWipe();
      case 'queue-stop':
        return m.stop();
      case 'queue-remove-failed':
        return m.removeFailed();
      case 'queue-include':
        return m.includeAll();
      default:
        return null;
    }
  };
}

describe('issue #265 — chat routes management verbs to the queue manager', () => {
  it.each([
    'Can you wipe the queues in the applications panel?',
    'wipe the queues',
    'clear the jobs in the applications panel',
    'clear all jobs and stop the run'
  ])('%s → queue manager, never search/apply', async (text) => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const jobSearch = vi.fn();
    const applyIntent = vi.fn();
    const { assistant } = await handleChatSend(store, conv.id, text, {
      onDelta: () => {},
      jobSearch,
      applyIntent,
      queueManage: wireQueueManage(m)
    } as never);
    expect(jobSearch).not.toHaveBeenCalled();
    expect(applyIntent).not.toHaveBeenCalled();
    expect(assistant.content).toMatch(/confirm/i); // destructive → armed ask
    expect(m.isArmed()).toBe(true);
    store.close();
  });

  it('arm → "yes, confirm" executes the wipe; search/apply handlers still untouched', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const jobSearch = vi.fn();
    const applyIntent = vi.fn();
    const qm = wireQueueManage(m);
    await handleChatSend(store, conv.id, 'wipe the queues', {
      onDelta: () => {},
      jobSearch,
      applyIntent,
      queueManage: qm
    } as never);
    const { assistant } = await handleChatSend(store, conv.id, 'yes, confirm', {
      onDelta: () => {},
      jobSearch,
      applyIntent,
      queueManage: qm
    } as never);
    expect(jobSearch).not.toHaveBeenCalled();
    expect(applyIntent).not.toHaveBeenCalled();
    expect(assistant.content).toMatch(/queue is cleared/i);
    expect(deps.calls).toContain('exclude:q1:true');
    expect(deps.calls).toContain('remove:f1');
    store.close();
  });

  it('the armed window closes on an unrelated reply — a later "go ahead" does nothing', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const qm = wireQueueManage(m);
    await handleChatSend(store, conv.id, 'wipe the queues', {
      onDelta: () => {},
      queueManage: qm
    } as never);
    expect(m.isArmed()).toBe(true);
    // Unrelated message (routes to LLM path — streamChat mocked to '' → the
    // empty-reply fallback fires; that's fine, we only care about the arm).
    await handleChatSend(store, conv.id, 'actually how is the weather', {
      onDelta: () => {},
      queueManage: qm
    } as never);
    expect(m.isArmed()).toBe(false);
    const r = m.confirmWipe();
    expect(r.message).toMatch(/Nothing is waiting/i);
    expect(deps.calls).toEqual([]);
    store.close();
  });

  it('"stop the run" routes to stop, not apply', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const jobSearch = vi.fn();
    const applyIntent = vi.fn();
    const { assistant } = await handleChatSend(store, conv.id, 'stop the run', {
      onDelta: () => {},
      jobSearch,
      applyIntent,
      queueManage: wireQueueManage(m)
    } as never);
    expect(applyIntent).not.toHaveBeenCalled();
    expect(deps.calls).toEqual(['stopAll']);
    expect(assistant.content).toMatch(/Stopped|Nothing was running/i);
    store.close();
  });

  it('"remove the failed jobs" and "re-include the excluded jobs" route to their actions', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const qm = wireQueueManage(m);
    const r1 = await handleChatSend(store, conv.id, 'remove the failed jobs', {
      onDelta: () => {},
      queueManage: qm
    } as never);
    expect(r1.assistant.content).toMatch(/Removed 1 failed\/cancelled row/);
    expect(deps.calls).toEqual(['remove:f1']);
    const r2 = await handleChatSend(store, conv.id, 're-include the excluded jobs', {
      onDelta: () => {},
      queueManage: qm
    } as never);
    expect(r2.assistant.content).toMatch(/No excluded jobs to re-include/);
    store.close();
  });

  it('positive search/apply phrasings still route to their pipelines (guard immunity)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const deps = makeDeps();
    const m = new QueueManager(deps);
    const jobSearch = vi.fn(async () => ({ jobs: [{ title: 'Dev' }] }));
    const applyIntent = vi.fn(async () => ({ ok: true, started: true, queued: 1 }));
    await handleChatSend(store, conv.id, 'find me software engineering roles', {
      onDelta: () => {},
      jobSearch,
      applyIntent,
      queueManage: wireQueueManage(m)
    } as never);
    expect(jobSearch).toHaveBeenCalledTimes(1);
    await handleChatSend(store, conv.id, 'apply to the best-fit jobs in my queue', {
      onDelta: () => {},
      jobSearch: async () => ({ jobs: [] }),
      applyIntent,
      queueManage: wireQueueManage(m)
    } as never);
    expect(applyIntent).toHaveBeenCalledTimes(1);
    store.close();
  });
});
