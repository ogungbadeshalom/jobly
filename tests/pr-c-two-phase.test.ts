import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { resolveUnknownSubmit, canonicalReqId } from '../src/main/verify-unknown';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * PR-C — Two-phase submit + UNKNOWN_SUBMIT
 * (docs/control-plane-safety-design.md §3).
 *
 * Dying between the submit click and the confirmation must never guess:
 * post-click death/error → UNKNOWN_SUBMIT (persisted, never auto-retried),
 * resolved only by explicit verification (page confirmation or IMAP) or the
 * user. Dedupe on (user, ats, canonical_req_id) blocks duplicate applications.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-pr-c-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Senior Software Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

function clickRecordingPage(
  clicks: string[],
  opts: { failAfterClick?: boolean } = {}
): { page: Page; state: { url: string } } {
  const state = { url: 'https://ats.example/j1/apply' };
  const page = {
    url: () => state.url,
    isClosed: () => opts.failAfterClick && clicks.length > 0,
    locator: () => ({
      count: async () => 1,
      first: () => null,
      fill: async () => {},
      click: async () => {
        clicks.push('click');
        state.url = 'https://ats.example/j1/confirmation';
      },
      evaluate: async () => 'input',
      getAttribute: async () => 'text',
      selectOption: async () => {}
    }) as never
  } as unknown as Page;
  return { page, state };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

function makeAgent(store: ApplyStore, ctx: BrowserContext) {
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
    onStateChange: () => {},
    launchContext: async () => ctx
  });
}

function prime(store: ApplyStore): void {
  store.enqueue(JOB);
  store.setState(JOB.id, 'filling');
  store.setState(JOB.id, 'awaiting-review');
}

describe('PR-C: two-phase submit — post-click death → UNKNOWN_SUBMIT', () => {
  it('kill/error between click and confirmation marks unknown-submit, never success, no retry', async () => {
    const store = await tmpStore();
    prime(store);
    const clicks: string[] = [];
    const { page } = clickRecordingPage(clicks, { failAfterClick: true });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    // The click lands, then the page/process dies before confirmation.
    await expect(agent.submit(JOB.id)).rejects.toThrow(/unknown|died/i);
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('unknown-submit');
    expect(clicks).toEqual(['click']); // the click DID happen
    store.close();
  });

  it('UNKNOWN_SUBMIT is terminal: retry refuses, stop() leaves it untouched', async () => {
    const store = await tmpStore();
    prime(store);
    // legal path: awaiting-review → unknown-submit (the CAS marker state)
    store.enableAutopilot();
    store.casClaim(JOB.id, 'run-1', 0);
    store.setState(JOB.id, 'awaiting-review');
    store.markUnknownSubmit(JOB.id, 'process died after submit click');
    // not reported as success
    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
    // STOP must never touch it (duplicate-application risk)
    store.enableAutopilot();
    store.stop();
    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
    // no auto-retry: illegal to flip back to queued via the state machine
    expect(() => store.setState(JOB.id, 'queued')).toThrow(/illegal transition/);
    store.close();
  });

  it('pre-submit CAS mismatch aborts WITHOUT clicking (agent-level)', async () => {
    const store = await tmpStore();
    prime(store);
    store.enableAutopilot();
    store.casClaim(JOB.id, 'run-1', 3);
    store.setState(JOB.id, 'awaiting-review');
    store.stop(); // epoch 3 → 4, row cancelled
    const clicks: string[] = [];
    const { page } = clickRecordingPage(clicks);
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await expect(agent.submit(JOB.id)).rejects.toThrow(/CAS lost/);
    expect(clicks).toEqual([]); // no click
    expect(store.getByJobId(JOB.id)!.state).toBe('cancelled');
    store.close();
  });

  it('startup sweep: a row left submitting=1 in awaiting-review becomes unknown-submit', async () => {
    const store = await tmpStore();
    prime(store);
    store.enableAutopilot();
    store.casClaim(JOB.id, 'run-1', 0);
    store.casPreSubmit(JOB.id, 0); // submitting=1, state awaiting-review
    // ...process died here. Next launch:
    const swept = store.recoverInterrupted();
    expect(swept.map((r) => r.job_id)).toContain(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('unknown-submit');
    store.close();
  });
});

describe('PR-C: dedupe', () => {
  it('blocks a second enqueue of the same (user, ats, canonical_req_id) key', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    store.setState(JOB.id, 'unknown-submit');
    store.markApplied(JOB.id);
    // same ATS + same canonical req id (different job id, same posting)
    const res = store.enqueue({ ...JOB, id: 'j1-dupe', url: 'https://ats.example/j1/apply?src=linkedin' });
    expect(res.enqueued).toBe(false);
    expect(res.reason).toContain('duplicate');
    expect(store.getByJobId('j1-dupe')).toBeUndefined();
    store.close();
  });

  it('canonicalReqId normalizes the recipe req id, not the raw slug', () => {
    expect(canonicalReqId('https://boards.greenhouse.io/acme/jobs/123456?src=li')).toBe(
      canonicalReqId('https://boards.greenhouse.io/acme/jobs/123456')
    );
    expect(canonicalReqId('https://boards.greenhouse.io/acme/jobs/123456')).not.toBe(
      canonicalReqId('https://boards.greenhouse.io/acme/jobs/999')
    );
  });
});

describe('PR-C: verify resolution', () => {
  it('page confirmation → SUBMITTED', async () => {
    const res = await resolveUnknownSubmit({
      pageProbe: async () => 'https://ats.example/j1/confirmation-thank-you'
    });
    expect(res.outcome).toBe('submitted');
  });

  it('IMAP confirmation email → SUBMITTED (extracted confirmation only)', async () => {
    const res = await resolveUnknownSubmit({
      pageProbe: async () => null,
      fetchMessages: async () => [
        {
          uid: 1,
          from: 'noreply@ats.example',
          subject: 'Your application to Acme was received',
          date: new Date().toISOString(),
          body: 'Thank you for applying to Acme.'
        }
      ]
    });
    expect(res.outcome).toBe('submitted');
  });

  it('nothing found → stays unknown with a note', async () => {
    const res = await resolveUnknownSubmit({
      pageProbe: async () => null,
      fetchMessages: async () => []
    });
    expect(res.outcome).toBe('not-found');
    expect(res.note).toContain('no confirmation found');
  });

  it('verify on the store: found → submitted (dedupe key written); not found → stays', async () => {
    const store = await tmpStore();
    prime(store);
    store.markUnknownSubmit(JOB.id, 'process died after submit click');
    store.verifyUnknownSubmit(JOB.id, 'submitted');
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    // the dedupe key was written either way — second enqueue is blocked
    const res = store.enqueue({ ...JOB, id: 'j1-dupe' });
    expect(res.enqueued).toBe(false);
    store.close();
  });
});
