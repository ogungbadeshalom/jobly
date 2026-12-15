import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #187 — end-to-end: the review payload carries the unanswered
 * required fields the agent had no answer for, and the activity feed
 * narrates the count line.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-unanswered-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Backend Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

function fakePage(): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((_s: string) => {
      if (_s === 'form') {
        const btn = { count: async () => 1, first: () => btn, click: async () => {} };
        return { count: async () => 1, locator: () => btn, first: () => btn } as never;
      }
      const stub = {
        count: async () => 1,
        first: () => stub,
        fill: async () => {},
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return stub as never;
    }) as unknown as Page['locator'],
    evaluate: async () => ({
      ok: true,
      fields: [
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
        { id: 'question_uk', label: 'Are you located in the UK?', nameAttr: 'question_uk', type: 'text', required: true },
        { id: 'question_opt', label: 'Anything else?', nameAttr: 'question_opt', type: 'text', required: false }
      ],
      submitText: 'Submit'
    }),
    screenshot: async () => Buffer.from('png'),
    waitForTimeout: async () => {}
  };
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

describe('issue #187 — review payload + narration carry unanswered required fields', () => {
  // The fake page's Tier-2 LLM mapping call + fill retries can exceed vitest's
  // 5s default on a loaded box (same as other agent suites' long tests).
  it('payload.unansweredRequired lists the required miss; the mapped email is not counted', { timeout: 20_000 }, async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage();
    const reviews: ReviewPayload[] = [];
    const activities: Array<{ operation: string; detail?: string }> = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => ({ firstName: 'A', lastName: 'B', email: 'a@b.c' })) as never,
      learnedLookup: () => null,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      launchContext: async () => fakeContext(page),
      onActivity: (e) => activities.push({ operation: e.operation, detail: e.detail })
    });

    await agent.processJob(JOB.id);

    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(reviews).toHaveLength(1);
    expect(reviews[0].unansweredRequired).toEqual(['Are you located in the UK?']);
    expect(
      activities.find((a) => a.operation === 'unansweredRequired')?.detail
    ).toBe('1 required field unanswered: Are you located in the UK?*');
    store.close();
  });
});
