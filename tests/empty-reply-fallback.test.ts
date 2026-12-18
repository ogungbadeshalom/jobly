// Bug: user sends "hi" → activity runs and completes → NO reply appears.
// Root cause: the gateway's reasoning model sometimes streams ONLY reasoning
// tokens — zero content deltas — so streamChat resolves with '' and chat.ts
// persists/renders an empty assistant message. Activity completes, chat stays
// silent. Fix: an empty reply must degrade to a friendly fallback narration
// (never an empty persisted message).
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { ChatStore } from '../src/main/db';
import { handleChatSend } from '../src/main/chat';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn()
}));

import { streamChat } from '../src/main/llm';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.mocked(streamChat).mockReset();
});

async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-empty-reply-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

describe('empty LLM reply (bug 1: activity completes, no chat reply)', () => {
  it('persists a fallback narration when the stream yields zero content', async () => {
    vi.mocked(streamChat).mockImplementation(async (_messages, onDelta) => {
      // reasoning-only gateway response: no onDelta calls, empty result
      void onDelta;
      return '';
    });
    const store = await tmpStore();
    const conv = store.createConversation();
    const result = await handleChatSend(store, conv.id, 'hi', {
      onDelta: () => {}
    });
    expect(result.assistant.content.trim()).not.toBe('');
    expect(result.assistant.content.length).toBeGreaterThan(0);
  });

  it('keeps real streamed content untouched (no fallback when text arrived)', async () => {
    vi.mocked(streamChat).mockImplementation(async (_messages, onDelta) => {
      onDelta('Hello!');
      return 'Hello!';
    });
    const store = await tmpStore();
    const conv = store.createConversation();
    const result = await handleChatSend(store, conv.id, 'hi', {
      onDelta: () => {}
    });
    expect(result.assistant.content).toBe('Hello!');
  });

  it('fallback mentions trying again so the user has a next action', async () => {
    vi.mocked(streamChat).mockImplementation(async () => '');
    const store = await tmpStore();
    const conv = store.createConversation();
    const result = await handleChatSend(store, conv.id, 'hi', {
      onDelta: () => {}
    });
    expect(result.assistant.content.toLowerCase()).toMatch(/try again|retry/);
  });
});
