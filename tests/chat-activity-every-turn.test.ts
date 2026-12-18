// Fix 1: every chat turn emits real agent-activity events through the
// AgentActivityTracker — including short conversational replies ("hi"),
// not just apply/job flows. Events come from the actual chat pipeline.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';
import { AgentActivityTracker } from '../src/main/agent-activity';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (_messages, onDelta) => {
    onDelta('Hello!');
    return 'Hello!';
  })
}));

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-chat-activity-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

if (dirs.length) {
  // cleaned up by vitest teardown below
}
import { afterEach } from 'vitest';
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('chat turn activity (fix 1)', () => {
  it('emits Understanding→Thinking→Composing activity for a plain "hi"', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const tracker = new AgentActivityTracker();
    const events: Array<{ executionId: string; type: string; operation: string; status: string }> = [];
    tracker.onEmit = (e) => events.push(e as never);

    await handleChatSend(store, conv.id, 'hi', {
      onDelta: () => {},
      // dependency-injected activity emitter: production wiring passes the
      // shell's tracker-backed emit (see src/main/index.ts chat:send)
      onActivity: (event) => tracker.emit(event as never)
    } as never);

    expect(events.length).toBeGreaterThanOrEqual(3);
    const ops = events.map((e) => e.operation);
    expect(ops.some((o) => /understand/i.test(o))).toBe(true);
    expect(ops.some((o) => /think/i.test(o))).toBe(true);
    expect(ops.some((o) => /compos|repl/i.test(o))).toBe(true);
    expect(events[events.length - 1].status).toBe('completed');
    expect(new Set(events.map((e) => e.executionId)).size).toBe(1);
    // paired rows collapse: exactly one completed thinking row
    expect(events.filter((e) => e.operation === 'thinking' && e.status === 'completed').length).toBe(1);
  });

  it('still emits pipeline activity for job-intent turns (unchanged path)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const tracker = new AgentActivityTracker();
    const events: unknown[] = [];
    tracker.onEmit = (e) => events.push(e);
    const result = await handleChatSend(store, conv.id, 'find me remote TypeScript roles', {
      onDelta: () => {},
      onActivity: (event) => tracker.emit(event as never),
      jobSearch: async (_t, onStatus) => {
        onStatus('Searching job feeds…');
        return { jobs: [{ id: '1', title: 'TS dev' }] };
      }
    } as never);
    expect(result.jobSearch).not.toBeNull();
    expect(events.length).toBeGreaterThanOrEqual(2);
  });
});
