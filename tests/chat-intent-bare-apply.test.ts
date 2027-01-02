import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isBareApplyCommand } from '../src/main/chat-intent';
import { handleChatSend, applyStartNarration } from '../src/main/chat';
import { quotaExhaustedMessage } from '../src/main/apply-quota';
import { ChatStore } from '../src/main/db';

// Issue #560 angle 1: the bare command ("apply to jobs for me") and its
// natural variants — everything is inferred from the profile, the default
// batch is 10, and the run goes WITHOUT a Proceed gate (the plan sentence is
// shown, "stop" is the veto). A message that names a company, a count, or an
// exclusion is NOT bare — the existing scoped/gated paths keep owning it.

describe('isBareApplyCommand', () => {
  it.each([
    'apply to jobs for me',
    'apply for me',
    'can you apply to jobs for me?',
    'start applying',
    'Apply to jobs for me',
    'I want you to apply to jobs for me',
    'please apply to jobs for me',
    'apply to the best-fit jobs in my queue'
  ])('"%s" is the bare command', async (message) => {
    expect(await isBareApplyCommand(message)).toBe(true);
  });

  it.each([
    'apply to 5 jobs for me',
    'apply to jobs for me but not Amazon',
    'apply to jobs for me, remote only',
    'apply to jobs at Acme Corp',
    'apply to that one',
    'apply to the Google one',
    'did it work?',
    'stop',
    'what is this app?'
  ])('"%s" is not bare — a specific instruction or not an apply command', async (message) => {
    expect(await isBareApplyCommand(message)).toBe(false);
  });
});

// Issue #560: phrasings the legacy router misses ("start applying" has no job
// noun) must still reach the apply pipeline through the new intent layer.
describe('chat routing: the intent layer catches bare phrasings the old router drops', () => {
  it('"start applying" routes to the apply pipeline, not the LLM smalltalk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-bare-route-'));
    const store = await ChatStore.create(join(dir, 'test.db'));
    const conv = store.createConversation();
    const applyIntent = vi.fn(async () => ({
      ok: true,
      started: true,
      queued: 10,
      plan: null
    }));
    await handleChatSend(store, conv.id, 'start applying', {
      onDelta: () => {},
      applyIntent
    } as never);
    expect(applyIntent).toHaveBeenCalledTimes(1);
    store.close();
  });
});

// Issue #560: the bare command's reply leads with the one-sentence plan, and
// the per-job submit review note stays honest for guided mode.
describe('applyStartNarration speaks the plan sentence first for the bare command', () => {
  it('guided mode: plan sentence + started + the review promise', () => {
    const narration = applyStartNarration({
      ok: true,
      started: true,
      queued: 10,
      planSentenceText: 'I\'ll apply to 10 jobs that fit your profile, then stop and report how it went.',
      plan: { autonomyMode: 'guided' } as never
    });
    expect(narration).toMatch(/^I'll apply to 10 jobs that fit your profile/);
    expect(narration).toMatch(/Starting now/);
    expect(narration).toMatch(/pause for your review/);
  });

  it('full-auto: no review promise, the automatic-submit note applies', () => {
    const narration = applyStartNarration({
      ok: true,
      started: true,
      queued: 10,
      planSentenceText: 'I\'ll apply to 10 jobs that fit your profile, then stop and report how it went.',
      plan: { autonomyMode: 'full-auto' } as never
    });
    expect(narration).toMatch(/^I'll apply to 10 jobs/);
    expect(narration).not.toMatch(/pause for your review/);
  });
});

// Issue #560 Feature 2: the exhausted allowance speaks the refill message —
// no plan, no how-to, nothing fired.
describe('the exhausted-quota reply', () => {
  it('the intent-level refusal answers with the refill message', () => {
    const narration = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      quotaExhausted: true,
      quotaMessage: quotaExhaustedMessage(10)
    });
    expect(narration).toMatch(/10 applications/);
    expect(narration).toMatch(/refill/i);
    expect(narration).not.toMatch(/plan/i);
  });

  it('the atomic start refusal speaks the same message', () => {
    const narration = applyStartNarration({
      ok: false,
      blocked: ['quota'],
      error: quotaExhaustedMessage(null)
    });
    expect(narration).toMatch(/no applications left/i);
    expect(narration).toMatch(/refill/i);
  });
});
