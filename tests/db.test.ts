import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ChatStore } from '../src/main/db';

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-test-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('ChatStore', () => {
  it('creates and lists conversations', async () => {
    const store = await tmpStore();
    const c1 = store.createConversation('First');
    const c2 = store.createConversation();
    expect(c1.title).toBe('First');
    expect(c2.title).toBe('New chat');
    const list = store.listConversations();
    expect(list.map((c) => c.id)).toEqual([c2.id, c1.id]);
    store.close();
  });

  it('persists messages across reopen of the same db file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-test-'));
    dirs.push(dir);
    const dbPath = join(dir, 'persist.db');

    const store1 = await ChatStore.create(dbPath);
    const conv = store1.createConversation('T');
    store1.appendMessage(conv.id, 'user', 'hi there');
    store1.appendMessage(conv.id, 'assistant', 'hello');
    store1.close();

    const store2 = await ChatStore.create(dbPath);
    const convs = store2.listConversations();
    expect(convs).toHaveLength(1);
    const msgs = store2.loadMessages(conv.id);
    expect(msgs.map((m) => [m.role, m.content])).toEqual([
      ['user', 'hi there'],
      ['assistant', 'hello']
    ]);
    store2.close();
  });

  it('auto-titles from the first user message', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    store.maybeAutoTitle(conv.id, 'Find me software engineering roles');
    expect(store.getConversation(conv.id)!.title).toBe('Find me software engineering roles');
    store.maybeAutoTitle(conv.id, 'second message should not retitle');
    expect(store.getConversation(conv.id)!.title).toBe('Find me software engineering roles');
    store.close();
  });

  it('loads messages in order', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    for (let i = 0; i < 5; i++) store.appendMessage(conv.id, i % 2 ? 'assistant' : 'user', `m${i}`);
    const msgs = store.loadMessages(conv.id);
    expect(msgs.map((m) => m.content)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    store.close();
  });
});
