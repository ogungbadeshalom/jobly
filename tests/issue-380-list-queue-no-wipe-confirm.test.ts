// Issue #380: "list the queued jobs" returned wipe-confirmation gibberish —
// "The queue is empty. After the clear is confirmed, I'll proceed with the
// ACT part: 'queued jobs' — say 'confirm'…". Two defects:
//  1. The mixed-instruction narration in chat.ts hardcodes destructive
//     wipe-confirmation copy for ANY MANAGE turn with an ACT verb — including
//     read-only listings (control-status/control-tally).
//  2. "queued" in the noun phrase "the queued jobs" matched the ACT verb
//     queue(d), making a pure listing classify as "mixed".
// Read-only manage actions must produce a plain listing — never confirmation
// vocabulary — and a pending wipe must neither leak into nor be consumed by
// an unrelated listing turn.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyIntent } from '../src/main/intent-router';
import { handleChatSend } from '../src/main/chat';
import type { ControlToolName } from '../src/main/control-tools';
import { ChatStore } from '../src/main/db';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const dirs: string[] = [];
async function tmpStore(): Promise<ChatStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-380-'));
  dirs.push(dir);
  return ChatStore.create(join(dir, 'test.db'));
}

// Mirrors the index.ts wiring shape: controlTool returns the control-status
// listing; queueManage emulates the armed two-step wipe window.
function makeHandlers(opts: { armed?: boolean } = {}) {
  let armed = opts.armed ?? false;
  return {
    armed: () => armed,
    controlTool: vi.fn(async (tool: ControlToolName) => {
      if (tool === 'control-status') return { ok: true, message: 'The queue is empty.' };
      return { ok: true, message: `ran ${tool}` };
    }),
    // Mirrors the index.ts wiring: destructive intents arm the two-step wipe
    // (the arm message carries the confirmation ask); armed window closes on
    // any non-confirm message.
    queueManage: vi.fn(async (_text: string, intent: string) => {
      if (armed) {
        armed = false; // any non-confirm message closes the armed window
        return { ok: true, message: 'Wipe cancelled — the queue is untouched.' };
      }
      if (intent === 'queue-clear') {
        armed = true;
        return {
          ok: true,
          message:
            'That clears the apply queue — 2 queued jobs would be removed (submitted applications stay as history). Reply "confirm" to go ahead, or tell me to leave things as they are.'
        };
      }
      return null;
    })
  };
}

describe('#380 read-only listings never use wipe-confirmation vocabulary', () => {
  it.each(['list the queued jobs', 'show the queued jobs', 'list my queue'])(
    'classifyIntent(%s) is pure MANAGE, not mixed',
    (text) => {
      const cls = classifyIntent(text);
      expect(cls.intent).toBe('MANAGE');
      expect(cls.mixed).toBe(false);
    }
  );

  it('"list the queued jobs" (no pending confirmation) → plain listing, no confirm copy', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const h = makeHandlers();
    const { assistant } = await handleChatSend(store, conv.id, 'list the queued jobs', {
      onDelta: () => {},
      controlTool: h.controlTool,
      queueManage: h.queueManage
    } as never);
    expect(h.controlTool).toHaveBeenCalledWith('control-status', 'list the queued jobs');
    expect(assistant.content).toMatch(/queue is empty/i);
    expect(assistant.content).not.toMatch(/confirm/i);
    expect(assistant.content).not.toMatch(/clear is confirmed/i);
    expect(assistant.content).not.toMatch(/ACT part/i);
    store.close();
  });

  it('a pending wipe does not leak into (nor get consumed by) a listing turn', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    // A wipe was armed earlier ("wipe the queue" → two-step confirmation).
    const h = makeHandlers({ armed: true });
    const { assistant } = await handleChatSend(store, conv.id, 'list the queued jobs', {
      onDelta: () => {},
      controlTool: h.controlTool,
      queueManage: h.queueManage
    } as never);
    // The listing is still a plain listing — no inherited confirmation copy.
    expect(assistant.content).toMatch(/queue is empty/i);
    expect(assistant.content).not.toMatch(/confirm/i);
    expect(assistant.content).not.toMatch(/ACT part/i);
    // The wipe was NOT executed by the listing turn.
    expect(assistant.content).not.toMatch(/wiped/i);
    store.close();
  });

  it('regression guard: destructive mixed instructions keep the two-step confirmation (queueManager arm path)', async () => {
    const store = await tmpStore();
    const conv = store.createConversation();
    const h = makeHandlers();
    // 'wipe the queue then apply to 5 jobs' routes to the queue manager
    // (control-clear is queueManager-owned, chat.ts:367) — the two-step
    // confirmation ask must survive there.
    const { assistant } = await handleChatSend(store, conv.id, 'wipe the queue then apply to 5 jobs', {
      onDelta: () => {},
      controlTool: h.controlTool,
      queueManage: h.queueManage
    } as never);
    expect(h.queueManage).toHaveBeenCalled();
    expect(assistant.content).toMatch(/confirm/i);
    store.close();
  });

  it('regression guard: the wipe two-step copy itself is untouched (queue-manage.ts)', async () => {
    // armWipe's confirmation ask is the destructive path's copy — it must not
    // have been loosened by the read-only fix.
    const { QueueManager } = await import('../src/main/queue-manage');
    const qm = new QueueManager({
      rows: () => [{ state: 'queued', excluded: false }]
    } as never);
    expect(qm.armWipe().message).toMatch(/confirm/i);
  });
});
