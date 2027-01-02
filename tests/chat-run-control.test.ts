import { describe, expect, it, vi } from 'vitest';
import { runControlNarration } from '../src/main/run-control';
import { handleChatSend } from '../src/main/chat';
import { ChatStore } from '../src/main/db';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Issue #560 angle 4: mid-run natural-language control. "stop" already owns
// its queue-manager route; the new verbs are "skip this one" (the row the run
// is working) and "not that company" (the whole company of the current row).
// They only route while a run is actually mid-row — with nothing running the
// phrases stay ordinary chat.

const currentRow = { jobId: 'j2', title: 'Platform Engineer', company: 'Google LLC' };

describe('runControlNarration — plain words for the run control actions', () => {
  it('a skipped row names what was skipped and that the run continues', () => {
    const narration = runControlNarration({
      action: 'skipped',
      row: currentRow
    });
    expect(narration).toMatch(/Google LLC/i);
    expect(narration).toMatch(/skipped/i);
    expect(narration).toMatch(/next job|continues/i);
  });

  it('a skipped company names the company and what happens to its rows', () => {
    const narration = runControlNarration({
      action: 'company-skipped',
      company: 'Google LLC',
      cancelled: 3
    });
    expect(narration).toMatch(/Google LLC/i);
    expect(narration).toMatch(/3/i);
    expect(narration).toMatch(/cancelled|won't fire|no more/i);
  });

  it('a skip with no row to act on stays honest', () => {
    const narration = runControlNarration({ action: 'skipped', row: null });
    expect(narration).toMatch(/nothing (is|was) running|no job to skip/i);
  });
});

describe('chat routing: mid-run control reaches the run', () => {
  async function tmpStore() {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-run-control-'));
    const store = await ChatStore.create(join(dir, 'test.db'));
    return { store, conv: store.createConversation() };
  }

  it('"skip this one" during a run skips the current row', async () => {
    const { store, conv } = await tmpStore();
    const skipCurrentJob = vi.fn(async () => ({
      message: 'Skipped — I moved past Platform Engineer at Google LLC. The run continues with the next job.'
    }));
    await handleChatSend(store, conv.id, 'skip this one', {
      onDelta: () => {},
      skipCurrentJob,
      intentContext: () => ({ current: currentRow, queue: [currentRow] })
    } as never);
    expect(skipCurrentJob).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('"not that company" during a run skips the whole company', async () => {
    const { store, conv } = await tmpStore();
    const skipCompanyJobs = vi.fn(async () => ({
      message: 'Skipped — nothing more will fire for Google LLC; its 3 queued rows are cancelled.'
    }));
    await handleChatSend(store, conv.id, 'not that company', {
      onDelta: () => {},
      skipCompanyJobs,
      intentContext: () => ({ current: currentRow, queue: [currentRow] })
    } as never);
    expect(skipCompanyJobs).toHaveBeenCalledWith('Google LLC');
    store.close();
  });

  it('with nothing running the skip phrases stay ordinary chat', async () => {
    const { store, conv } = await tmpStore();
    const skipCurrentJob = vi.fn(async () => ({ message: 'unused' }));
    await handleChatSend(store, conv.id, 'skip this one', {
      onDelta: () => {},
      skipCurrentJob,
      intentContext: () => ({ queue: [] })
    } as never);
    expect(skipCurrentJob).not.toHaveBeenCalled();
    store.close();
  });
});
