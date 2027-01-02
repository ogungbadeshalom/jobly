import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJobCount } from '../src/main/intent-router';
import { routesToApplyIntent } from '../src/main/chat-intent';
import { handleChatSend } from '../src/main/chat';
import { ChatStore } from '../src/main/db';

// Issue #560 angle 2: implied references resolved against the visible queue.
// "the Google one" / "that one" already route through the legacy apply path
// (matchDisplayedReference / matchQueueReference). The gaps this slice fills:
// ordinal references ("the first three") which neither route nor count today,
// and chat routing for reference phrasings the legacy patterns miss.

describe('parseJobCount understands ordinal references', () => {
  it('"the first three" counts as 3', () => {
    expect(parseJobCount('apply to the first three')).toBe(3);
  });

  it('"the first 3" counts as 3 too', () => {
    expect(parseJobCount('apply to the first 3')).toBe(3);
  });

  it('"the first two jobs" counts as 2', () => {
    expect(parseJobCount('apply to the first two jobs')).toBe(2);
  });

  it('a message without an ordinal stays null', () => {
    expect(parseJobCount('apply to jobs for me')).toBeNull();
    expect(parseJobCount('apply to the best-fit jobs in my queue')).toBeNull();
  });
});

describe('routesToApplyIntent — the intent layer\'s apply route', () => {
  const ctx = {
    queue: [
      { jobId: 'f1', title: 'Designer', company: 'Figma' },
      { jobId: 'f2', title: 'Engineer', company: 'Linear' },
      { jobId: 'f3', title: 'Engineer', company: 'Vercel' }
    ]
  };
  it('apply-all and reference intents route', async () => {
    expect(await routesToApplyIntent('apply to jobs for me', ctx)).toBe(true);
    expect(await routesToApplyIntent('apply to the first three', ctx)).toBe(true);
    expect(await routesToApplyIntent('apply to the Figma one', ctx)).toBe(true);
  });

  it('control, status, preference, and chat messages do not route', async () => {
    expect(await routesToApplyIntent('stop', ctx)).toBe(false);
    expect(await routesToApplyIntent('skip this one', ctx)).toBe(false);
    expect(await routesToApplyIntent('did it work?', ctx)).toBe(false);
    expect(await routesToApplyIntent('always remote only', ctx)).toBe(false);
    expect(await routesToApplyIntent('what is this app?', ctx)).toBe(false);
  });
});

describe('chat routing: ordinal references reach the apply pipeline', () => {
  it('"apply to the first three" routes to applyIntent, which counts 3', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-ref-route-'));
    const store = await ChatStore.create(join(dir, 'test.db'));
    const conv = store.createConversation();
    const applyIntent = vi.fn(async () => ({ ok: true, started: false, queued: 3, pendingConfirmation: true, plan: null }));
    await handleChatSend(store, conv.id, 'apply to the first three', {
      onDelta: () => {},
      applyIntent,
      intentContext: () => ({
        queue: [
          { jobId: 'f1', title: 'Engineer', company: 'Linear' },
          { jobId: 'f2', title: 'Engineer', company: 'Vercel' },
          { jobId: 'f3', title: 'Engineer', company: 'Stripe' }
        ]
      })
    } as never);
    expect(applyIntent).toHaveBeenCalledTimes(1);
    expect(parseJobCount('apply to the first three')).toBe(3);
    store.close();
  });
});
