import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { ApplicationRow } from '../src/main/apply-queue';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #186 — resume attach failure must be loud.
 *
 * When profile.resumePath exists but no file input accepted the resume, the
 * run used to continue silently to review. The fix (fill layer):
 *
 * 1. The job FAILS with an explicit 'resume not attached' reason in queue
 *    state (retryable, not silent).
 * 2. A user-facing activity event narrates the failure.
 * 3. No resume in the profile (resumePath null) is still an expected skip —
 *    the run continues.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-resume-attach-'));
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

function fakePage(opts: { fileInputCount?: number } = {}): Page {
  const n = opts.fileInputCount ?? 0;
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((selector: string) => {
      if (selector === 'input[type="file"]') {
        return {
          count: async () => n,
          nth: () => ({
            // Real Playwright locators resolve evaluate() to a promise even
            // when the element is gone — mirror that contract, or the sync
            // TypeError escapes the call-site's .catch and fakes a failure.
            evaluate: async () => ({ id: '', name: '', aria: '', cls: '' }),
            setInputFiles: async () => {
              throw new Error('strict mode violation / hidden input');
            }
          })
        } as never;
      }
      if (selector === 'form') {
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
        { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: false }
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

function makeAgent(store: ApplyStore, page: Page, profile: Record<string, unknown>) {
  const activities: Array<{ type: string; operation: string; detail?: string }> = [];
  const agent = new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => ({
      firstName: 'A',
      lastName: 'B',
      email: 'a@b.c',
      ...profile
    })) as never,
    learnedLookup: () => null,
    onReview: () => {},
    onStateChange: () => {},
    launchContext: async () => fakeContext(page),
    onActivity: (e) => activities.push({ type: e.type, operation: e.operation, detail: e.detail })
  });
  return { agent, activities };
}

describe('issue #186 — resume attach failure is loud', () => {
  it('profile HAS a resume but no file input accepts it → job fails with resume-not-attached', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage({ fileInputCount: 2 }); // inputs exist but reject
    const { agent, activities } = makeAgent(store, page, {
      resumePath: 'C:/Users/ada/resume.pdf'
    });

    await agent.processJob(JOB.id);

    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('failed');
    expect(row.error).toMatch(/resume.*not.*attached/i);
    expect(
      activities.some((a) => a.operation === 'attachResume' && a.type === 'tool_failed')
    ).toBe(true);
    store.close();
  });

  it('profile has NO resume → still an expected skip, run reaches review', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage({ fileInputCount: 1 });
    const { agent } = makeAgent(store, page, {}); // no resumePath

    await agent.processJob(JOB.id);

    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });

  it('resume attaches fine → run reaches review as before', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage({ fileInputCount: 1 });
    // make the first input accept the file
    (page.locator as unknown as (s: string) => unknown)('input[type="file"]');
    const origLocator = page.locator.bind(page);
    (page as unknown as { locator: unknown }).locator = ((selector: string) => {
      if (selector === 'input[type="file"]') {
        return {
          count: async () => 1,
          nth: () => ({
            evaluate: async () => ({ id: '', name: '', aria: '', cls: '' }),
            setInputFiles: async () => {}
          })
        } as never;
      }
      return (origLocator as (s: string) => unknown)(selector);
    }) as unknown as Page['locator'];
    const { agent } = makeAgent(store, page, {
      resumePath: 'C:/Users/ada/resume.pdf'
    });

    await agent.processJob(JOB.id);

    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    store.close();
  });
});
