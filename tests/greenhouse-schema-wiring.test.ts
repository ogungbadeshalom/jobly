import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Playbook-coverage audit slice 2 — the schema-first PRE-PASS in the agent.
 *
 * On a HOSTED greenhouse board URL the agent fetches ?questions=true BEFORE
 * the page tiers run and joins the pre-resolved plan into the fill set —
 * the page scrape stays the executor/verifier, not the discoverer. A
 * non-hosted URL (no board token) never triggers the fetch. A schema fetch
 * failure degrades gracefully — the page tiers proceed unchanged.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-gh-schema-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'jgh',
  title: 'Staff Engineer',
  company: 'Waymo',
  url: 'https://boards.greenhouse.io/waymo/jobs/7912801',
  source: 'greenhouse'
};

const PROFILE = { name: 'Test Candidate', email: 'cand@example.com' };

const PAGE_FIELDS = [
  { id: 'first_name_field', label: '', nameAttr: 'first_name_field', type: 'text', required: true }
];

const SCHEMA_JSON = {
  questions: [
    { label: 'First Name', required: true, fields: [{ name: 'first_name_field', type: 'input_text' }] }
  ]
};

interface FillAttempt {
  sel: string;
  value: string;
}

function fakePage(fields: unknown[], st: { values: Record<string, string> }) {
  const fills: FillAttempt[] = [];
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
        pressSequentially: async () => {},
        press: async () => {},
        click: async () => {},
        type: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return stub as never;
    }) as unknown as Page['locator'],
    evaluate: (async (_fn: unknown, arg?: { kind?: string; sel?: string; value?: string }) => {
      const kind = arg?.kind ?? '';
      switch (kind) {
        case 'hiddenCheck':
          return { present: true, hidden: false };
        case 'managedMark':
          return { marked: false };
        case 'readback':
          return {
            found: true,
            value: st.values[arg?.sel ?? ''] ?? '',
            type: 'text',
            selectedLabel: null,
            ariaInvalid: false,
            valid: true,
            alertText: null,
            occludedBy: null
          };
        case 'nativeSet':
          st.values[arg?.sel ?? ''] = arg?.value ?? '';
          fills.push({ sel: arg?.sel ?? '', value: arg?.value ?? '' });
          return true;
        default:
          return { ok: true, fields, submitText: 'Submit Application' };
      }
    }) as unknown as Page['evaluate'],
    screenshot: async () => Buffer.from('png'),
    waitForTimeout: async () => {}
  };
  return { page: page as Page, fills };
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

describe('playbook slice 2 — the greenhouse schema-first pre-pass', () => {
  it('on a hosted board URL the schema is fetched and its plan joins the fill set', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const st = { values: {} as Record<string, string> };
    const { page, fills } = fakePage(PAGE_FIELDS, st);
    const schemaFetch = vi.fn(async (url: string) => {
      expect(url).toBe(
        'https://boards-api.greenhouse.io/v1/boards/waymo/jobs/7912801?questions=true'
      );
      return { ok: true, json: SCHEMA_JSON };
    });
    const reviews: ReviewPayload[] = [];
    const activities: { operation: string; detail: string }[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      schemaFetch,
      onActivity: (e) => activities.push({ operation: e.operation, detail: e.detail ?? '' }),
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    } as never);

    await agent.processJob(JOB.id);

    // the schema lane RAN (the pre-pass fetched the documented endpoint)…
    expect(schemaFetch).toHaveBeenCalledTimes(1);
    // …and its plan carried the fill: the first-name value landed from the
    // schema resolution (profile precedence), not from page discovery.
    expect(fills).toHaveLength(1);
    expect(fills[0].value).toBe('Test');
    // playbook slice 3: the captcha plan is narrated BEFORE filling begins
    const captchaPlan = activities.find((a) => a.operation === 'captchaPlan');
    expect(captchaPlan?.detail).toContain('reCAPTCHA');
    store.close();
  });

  it('a non-hosted URL never triggers the schema fetch', async () => {
    const store = await tmpStore();
    store.enqueue({ ...JOB, url: 'https://waymo.com/careers/apply?gh_jid=7912801' });
    const st = { values: {} as Record<string, string> };
    const { page } = fakePage(PAGE_FIELDS, st);
    const schemaFetch = vi.fn(async () => ({ ok: true, json: SCHEMA_JSON }));
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      schemaFetch,
      onReview: () => {},
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    } as never);

    await agent.processJob(JOB.id);

    expect(schemaFetch).not.toHaveBeenCalled();
    store.close();
  });

  it('a schema fetch failure degrades gracefully — the page tiers proceed', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const st = { values: {} as Record<string, string> };
    const { page, fills } = fakePage(PAGE_FIELDS, st);
    const schemaFetch = vi.fn(async () => ({ ok: false }));
    const reviews: ReviewPayload[] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      schemaFetch,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      launchContext: async () => fakeContext(page)
    } as never);

    await agent.processJob(JOB.id);

    expect(schemaFetch).toHaveBeenCalledTimes(1);
    // the row still reaches review (the page tiers filled what they could)
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(reviews).toHaveLength(1);
    void fills;
    store.close();
  });
});