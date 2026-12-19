import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';

// mock llm.ts so no network or key is needed
vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async (messages, onDelta) => {
    for (const t of ['Hel', 'lo ', 'there']) onDelta(t);
    return 'Hello there';
  })
}));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-chat-test-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

describe('handleChatSend', () => {
  it('streams deltas and persists both messages', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();

    const deltas: string[] = [];
    const { assistant, user } = await handleChatSend(store, conv.id, 'hi', {
      onDelta: (_id, d) => deltas.push(d)
    });

    // BUG-3: deltas are now coalesced by the incremental privacy scrubber —
    // the stream may arrive as one chunk; the CONTRACT is that the deltas
    // concatenate to the full reply (and both messages persist).
    expect(deltas.join('')).toEqual('Hello there');
    expect(user.role).toBe('user');
    expect(user.content).toBe('hi');
    expect(assistant.role).toBe('assistant');
    expect(assistant.content).toBe('Hello there');

    const persisted = store.loadMessages(conv.id);
    expect(persisted).toHaveLength(2);
    expect(persisted[0].role).toBe('user');
    expect(persisted[1].role).toBe('assistant');
    store.close();
  });

  it('includes prior history when persisting', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    store.appendMessage(conv.id, 'user', 'first');
    store.appendMessage(conv.id, 'assistant', 'first reply');

    await handleChatSend(store, conv.id, 'second', { onDelta: () => {} });

    const msgs = store.loadMessages(conv.id);
    expect(msgs).toHaveLength(4);
    expect(msgs.map((m) => m.content)).toEqual(['first', 'first reply', 'second', 'Hello there']);
    store.close();
  });

  it('propagates llm errors without persisting assistant message', async () => {
    const { streamChat } = await import('../src/main/llm');
    (streamChat as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('boom'));
    const store = await tmpStore();
    const conv = store.createConversation();
    await expect(
      handleChatSend(store, conv.id, 'hi', { onDelta: () => {} })
    ).rejects.toThrow('boom');
    const msgs = store.loadMessages(conv.id);
    expect(msgs).toHaveLength(1); // only the user message
    store.close();
  });
});
