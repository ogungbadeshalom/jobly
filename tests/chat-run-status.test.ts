import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runStatusReply } from '../src/main/run-plain-words';
import { handleChatSend } from '../src/main/chat';
import { ChatStore } from '../src/main/db';
import type { RunOutcomeRecord } from '../src/main/apply-run-outcomes';

// Issue #560 angle 5: plain-words follow-ups. "did it work?" answers with
// the verdict + evidence from the run-outcomes ledger — never a generic
// "everything is fine". Mid-run it reports progress; with no run at all it
// says so honestly.

const rec = (
  jobId: string,
  company: string,
  outcome: RunOutcomeRecord['outcome'],
  reason = ''
): RunOutcomeRecord => ({
  t: 0,
  jobId,
  title: `${company} role`,
  company,
  outcome,
  reason
});

describe('runStatusReply — the "did it work?" answer', () => {
  it('a finished run recites the verdict', () => {
    const records = [
      rec('a', 'Stripe', 'submitted'),
      rec('b', 'Linear', 'submitted'),
      rec('c', 'Amazon', 'failed', 'the page never loaded')
    ];
    const reply = runStatusReply({ records });
    expect(reply).toMatch(/2 of 3 went through/i);
    expect(reply).toMatch(/Amazon/i);
    expect(reply).toMatch(/the page never loaded/i);
  });

  it('a mid-run question reports progress, not a fake finish', () => {
    const records = [rec('a', 'Stripe', 'submitted')];
    const reply = runStatusReply({ records, running: true, planned: 10 });
    expect(reply).toMatch(/still working/i);
    expect(reply).toMatch(/1 (job|application) (is )?through|1 of 10/i);
  });

  it('no run at all stays honest', () => {
    const reply = runStatusReply({ records: [] });
    expect(reply).toMatch(/haven't (started|applied)|no (recent )?run|nothing has run/i);
  });

  it('a run with zero outcomes so far says so without inventing results', () => {
    const reply = runStatusReply({ records: [], running: true, planned: 10 });
    expect(reply).toMatch(/still working/i);
    expect(reply).toMatch(/nothing has (landed|gone through|finished)|no results yet/i);
  });
});

describe('chat routing: follow-ups reach the run-status handler', () => {
  it('"did it work?" routes to runStatus, not the LLM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-run-status-'));
    const store = await ChatStore.create(join(dir, 'test.db'));
    const conv = store.createConversation();
    const runStatus = vi.fn(async () => ({
      message: 'Done — 2 of 3 went through. Amazon failed (the page never loaded). Every attempt is logged in the Applications panel.'
    }));
    await handleChatSend(store, conv.id, 'did it work?', {
      onDelta: () => {},
      runStatus
    } as never);
    expect(runStatus).toHaveBeenCalledTimes(1);
    store.close();
  });
});
