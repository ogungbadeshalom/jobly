import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Regression (Tier 0 recipes must FILL, not just claim): on a Greenhouse
 * form, a `job_application[full_name]` field whose label is "Your full name"
 * is missed by Tier 1 (mapForm's ^full name$ anchors don't match), then
 * claimed by the Tier 0 recipe — and the claim only EXCLUDED the field from
 * the Tier 0.5 semantic resolver and Tier 2 LLM mapper. Nothing resolved a
 * profile value for it: no fill, and it was absent from the review's
 * unmapped list. The field was silently left empty.
 *
 * Fix: recipe claims resolve to concrete values through the same value
 * allowlist as the other deterministic tiers and join the fill set.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'jt0',
  title: 'Backend Engineer',
  company: 'Acme',
  url: 'https://boards.greenhouse.io/jt0/apply',
  source: 'greenhouse'
};

function fakePage(fills: string[]): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    locator: ((selector: string) => {
      if (selector === 'form') {
        const btn = { count: async () => 1, first: () => btn, click: async () => {} };
        return { count: async () => 1, locator: () => btn, first: () => btn } as never;
      }
      const stub = {
        count: async () => 1,
        first: () => stub,
        fill: async (value: string) => {
          if (value !== '') fills.push(`${selector}=${value}`);
        },
        pressSequentially: async (value: string) => {
          fills.push(`${selector}=${value}`);
        },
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
        {
          id: 'job_application[full_name]',
          label: 'Your full name',
          nameAttr: 'job_application[full_name]',
          type: 'text',
          required: true
        },
        {
          id: 'job_application[email]',
          label: 'Email',
          nameAttr: 'job_application[email]',
          type: 'email',
          required: true
        }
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

describe('Tier 0 recipe claims must produce fills, not suppress lower tiers', { timeout: 20_000 }, () => {
  it('job_application[full_name] claimed by the recipe is filled from the profile', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-tier0-fill-'));
    dirs.push(dir);
    const store = await ApplyStore.create(join(dir, 'apply.db'));
    store.enqueue(JOB);
    const fills: string[] = [];
    const page = fakePage(fills);
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => ({
        name: 'Ada Lovelace',
        email: 'ada@example.com'
      })) as never,
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(fills.some((f) => f.includes('full_name') && f.includes('Ada Lovelace'))).toBe(true);
    store.close();
  });
});
