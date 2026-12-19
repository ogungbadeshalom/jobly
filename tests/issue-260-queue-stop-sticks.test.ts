import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #260 repro (BUG-2): "Queue stop doesn't stick — applying resumes on
 * its own, Chrome window pops up repeatedly."
 *
 * The shell's cancel-all handler (src/main/index.ts, 'apply:cancel-all')
 * sweeps rows one at a time: the filling/awaiting-review row goes through
 * agent.cancel(), which fires onStateChange — and the shell's onStateChange
 * calls agent.processNextQueued() (issue #23 bugs-8 chain). When the run is
 * parked at awaiting-review the single-flight guard is FREE, so that chain
 * call picks the first queued row and STARTS it — before the sweep reaches
 * the queued rows to exclude them. The stop therefore re-starts applying by
 * itself: the excluded flag lands only after the job is already filling, and
 * setExcluded never cancels an in-flight run. The rogue job's pageForJob()
 * then launches/reattaches Chrome — the "Chrome window pops up" symptom.
 *
 * Shell wiring mirrored from src/main/index.ts (same pattern as
 * tests/apply-plan-scope.test.ts):
 *   cancel-all: for each row → agent.cancel() | setExcluded(true)
 *   onStateChange: → agent.processNextQueued()
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-stop-sticks-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/apply',
  source: 'greenhouse'
};

interface FakePageState {
  url: string;
}

function fakePage(): { page: Page; state: FakePageState } {
  const state: FakePageState = { url: JOB.url };
  const mk = () => ({
    count: async () => 1,
    first: () => null,
    fill: async () => {},
    click: async () => {},
    evaluate: async () => 'input',
    getAttribute: async () => 'text',
    selectOption: async () => {}
  });
  const page: Partial<Page> = {
    goto: (async (url: string) => {
      state.url = url;
    }) as unknown as Page['goto'],
    url: () => state.url,
    isClosed: () => false,
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png')
  };
  // clickSubmit routes through locator('form')
  (page as { locator: unknown }).locator = ((_selector: string) => {
    const btn = mk();
    const formStub = { count: async () => 1, locator: () => btn, first: () => formStub };
    return formStub;
  }) as unknown as Page['locator'];
  return { page: page as Page, state };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

function makeAgent(
  store: ApplyStore,
  ctx: BrowserContext,
  handlers: { onStateChange: () => void },
  launchTracker: { launches: number }
) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: () => ({
      title: 'Engineer',
      skills: ['js'],
      summary: '',
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.c'
    }),
    learnedLookup: () => null,
    onReview: () => {},
    // Count every browser launch/attach — the agent launches Chrome lazily in
    // pageForJob(), so a launch after the stop means applying resumed.
    launchContext: async () => {
      launchTracker.launches += 1;
      return ctx;
    },
    onStateChange: handlers.onStateChange
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Wait until the row reaches one of the given states (or timeout). */
async function waitForState(store: ApplyStore, jobId: string, states: string[], ms = 2000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const row = store.getByJobId(jobId);
    if (row && states.includes(row.state)) return row;
    await wait(10);
  }
  return store.getByJobId(jobId);
}

/** Mirror of the shell's 'apply:cancel-all' handler (index.ts), post-fix:
 * the run-stop latch is armed BEFORE the sweep. */
function cancelAll(store: ApplyStore, agent: ApplyAgent): number {
  agent.stopRun(); // Issue #260: hard stop armed before any row is touched
  let n = 0;
  for (const row of store.list()) {
    if (row.state === 'filling' || row.state === 'awaiting-review') {
      try {
        agent.cancel(row.job_id);
        n++;
      } catch {
        // already terminal — leave it as history
      }
    } else if (row.state === 'queued' && !row.excluded) {
      store.setExcluded(row.job_id, true);
      n++;
    }
  }
  return n;
}

describe('issue #260 — a stopped queue must stay stopped', () => {
  it('stopping while parked at awaiting-review does NOT auto-start the next queued job', async () => {
    const store = await tmpStore();
    const rows = ['j1', 'j2', 'j3'].map((job_id) => ({
      id: job_id,
      ...JOB,
      url: `https://ats.example/${job_id}/apply`
    }));
    for (const r of rows) store.enqueue(r);
    // The run processed j1 and paused for review: queued → filling →
    // awaiting-review. The single-flight guard is free (processJob resolved).
    store.setState('j1', 'filling');
    store.setState('j1', 'awaiting-review');

    const tracker = { launches: 0 };
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page), {
      // Shell wiring: every state change tries to advance the queue.
      onStateChange: () => {
        agent.processNextQueued();
      }
    }, tracker);

    // User: "Stop entire run" (confirm already happened in the modal).
    cancelAll(store, agent);
    // Give every deferred auto-advance (setImmediate after guard release)
    // every chance to misbehave.
    await wait(150);

    // j1 stopped...
    expect(store.getByJobId('j1')!.state).toBe('cancelled');
    // ...and the queue must STAY stopped: j2/j3 stay queued (excluded), no
    // rogue fill, no Chrome launch/attach after the stop.
    const j2 = await waitForState(store, 'j2', ['filling', 'awaiting-review'], 500);
    expect(j2?.state).toBe('queued');
    expect(store.getByJobId('j2')!.excluded).toBe(1);
    expect(store.getByJobId('j3')!.excluded).toBe(1);
    expect(tracker.launches).toBe(0);
    store.close();
  });

  it('an explicit restart (resumeRun) re-enables the auto-advance after a stop', async () => {
    const store = await tmpStore();
    const rows = ['j1', 'j2'].map((job_id) => ({
      id: job_id,
      ...JOB,
      url: `https://ats.example/${job_id}/apply`
    }));
    for (const r of rows) store.enqueue(r);
    store.setState('j1', 'filling');
    store.setState('j1', 'awaiting-review');

    const tracker = { launches: 0 };
    const { page } = fakePage();
    const agent = makeAgent(store, fakeContext(page), {
      onStateChange: () => {
        agent.processNextQueued();
      }
    }, tracker);

    // Stop (arms the latch, excludes the queued row)…
    cancelAll(store, agent);
    await wait(50);
    expect(store.getByJobId('j2')!.state).toBe('queued');

    // …then the user restarts: startApplyRun clears the exclusion (fresh run)
    // and calls resumeRun — the auto-advance picks the row up again.
    agent.resumeRun();
    store.setExcluded('j2', false);
    agent.processNextQueued();
    const j2 = await waitForState(store, 'j2', ['awaiting-review']);
    expect(j2?.state).toBe('awaiting-review');
    store.close();
  });

  it('the real cancel-all IPC handler arms the latch before the sweep (source contract)', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
    // Issue #265 moved the cancel-all mechanics into stopAllApplyRows; the
    // IPC registration delegates to it. The contract follows the mechanics.
    const handler = src.slice(src.indexOf('const stopAllApplyRows'));
    expect(handler.indexOf('agent!.stopRun()')).toBeGreaterThan(-1);
    // The latch must be armed BEFORE the first agent.cancel/setExcluded call
    // inside the handler — the sweep order is the bug.
    expect(handler.indexOf('agent!.stopRun()')).toBeLessThan(handler.indexOf('agent!.cancel('));
    // The real registration still wires 'apply:cancel-all' to those mechanics.
    const registration = src.slice(src.indexOf("'apply:cancel-all'"));
    expect(registration.indexOf('stopAllApplyRows()')).toBeGreaterThan(-1);
    // Explicit restarts clear it.
    expect(src.indexOf('agent!.resumeRun()')).toBeGreaterThan(-1);
  });

  it('stopping while a job is filling stays stopped (guard busy — regression guard)', async () => {
    const store = await tmpStore();
    const rows = ['j1', 'j2', 'j3'].map((job_id) => ({
      id: job_id,
      ...JOB,
      url: `https://ats.example/${job_id}/apply`
    }));
    for (const r of rows) store.enqueue(r);

    // Hold j1's run mid-flight at the navigation so the stop lands while the
    // single-flight guard is held.
    let releaseGoto: () => void = () => {};
    const gate = new Promise<void>((r) => {
      releaseGoto = r;
    });
    const { page } = fakePage();
    (page as { goto: unknown }).goto = (async () => {
      await gate;
    }) as unknown as Page['goto'];
    const tracker = { launches: 0 };
    const agent = makeAgent(store, fakeContext(page), {
      onStateChange: () => {
        agent.processNextQueued();
      }
    }, tracker);

    const run1 = agent.processJob('j1');
    await waitForState(store, 'j1', ['filling']);
    expect(tracker.launches).toBe(1); // j1's own launch — legitimate

    cancelAll(store, agent);
    expect(store.getByJobId('j1')!.state).toBe('cancelled');

    // Release the navigation; the cooperative cancel must abandon the run at
    // the safe point and nothing may auto-start afterwards.
    releaseGoto();
    await run1;
    await wait(150);

    expect(store.getByJobId('j2')!.state).toBe('queued');
    expect(store.getByJobId('j2')!.excluded).toBe(1);
    expect(store.getByJobId('j3')!.excluded).toBe(1);
    expect(tracker.launches).toBe(1); // no SECOND launch after the stop
    store.close();
  });
});
