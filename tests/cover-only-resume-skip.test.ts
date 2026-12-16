import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Regression (issue #185/#186 interaction): a form with ONLY a cover-letter
 * file input, profile has resumePath but NO coverLetterPath.
 *
 * attachResume skips the cover input (isCover, no coverLetterPath), so
 * nothing attaches — and #186's loud-failure path turned that into
 * "Resume not attached — job failed" even though the form never asked for a
 * resume. The #186 failure is only correct when the form actually has a
 * resume-target file input; a cover-only form reaches review with the cover
 * letter surfaced as unanswered.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'jcover',
  title: 'Backend Engineer',
  company: 'Acme',
  url: 'https://ats.example/jcover/apply',
  source: 'greenhouse'
};

function fakePageWithCoverInput(): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((selector: string) => {
      if (selector === 'input[type="file"]') {
        return {
          count: async () => 1,
          nth: () => ({
            evaluate: async () => ({ id: 'cover_letter', name: 'cover_letter', aria: '', cls: '' }),
            // if the agent ever tries, reject — proving it should NOT be required
            setInputFiles: async () => {
              throw new Error('no cover letter to attach');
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
        // scrape sees ONLY the cover-letter file field (required)
        { id: 'cover_letter', label: 'Cover letter', nameAttr: 'cover_letter', type: 'file', required: true }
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

describe('cover-only form with no cover letter must not fail with "Resume not attached"', () => {
  it('a cover-letter-only form reaches review (cover letter surfaced, no resume failure)', { timeout: 20_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-cover-only-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue(JOB);
    const page = fakePageWithCoverInput();
    const reviews: unknown[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => ({
        firstName: 'A',
        lastName: 'B',
        email: 'a@b.c',
        resumePath: 'C:/Users/ada/resume.pdf'
        // NO coverLetterPath
      })) as never,
      learnedLookup: () => null,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    const row = store.getByJobId(JOB.id)!;
    // The run must reach review (the cover letter is surfaced as
    // unanswered/unmapped), NOT fail as a resume-attach problem.
    expect(row.state).toBe('awaiting-review');
    expect(row.error).not.toMatch(/resume/i);
    store.close();
  });
});
