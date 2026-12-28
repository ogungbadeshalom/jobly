import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { formatSubmitPosts } from '../src/main/driver';
import type { ApplicationRow } from '../src/main/apply-queue';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Round-43 cbs APAC (#463 verification round): the submit click fired, the
 * ledger said unknown-submit, and NOTHING in the pipeline recorded whether
 * the submit POST went out — the evidence ladder had no network facts to
 * read. This suite pins the fix: the submit flow captures POST responses
 * from the click window and (a) surfaces them on the row's terminal detail,
 * (b) formats them through a pure helper. The DOM verdict stays the decider;
 * the network facts ride BESIDE it.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-submit-posts-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j1',
  title: 'Corporate Executive',
  company: 'cbs APAC',
  url: 'https://cbsapac.recruitee.com/o/corporate-executive',
  source: 'recruitee'
};

/** ── pure helper ─────────────────────────────────────────────────────────── */
describe('formatSubmitPosts', () => {
  it('returns an empty string when nothing was captured', () => {
    expect(formatSubmitPosts([])).toBe('');
  });

  it('formats POST responses with method, query-stripped URL and status', () => {
    expect(
      formatSubmitPosts([
        { url: 'https://cbsapac.recruitee.com/o/apply?x=1&token=secret', status: 201 }
      ])
    ).toBe('POST https://cbsapac.recruitee.com/o/apply → 201');
  });

  it('caps at three posts and notes the overflow', () => {
    const posts = [
      { url: 'https://ats.example/a', status: 200 },
      { url: 'https://ats.example/b', status: 302 },
      { url: 'https://ats.example/c', status: 403 },
      { url: 'https://ats.example/d', status: 500 }
    ];
    const out = formatSubmitPosts(posts);
    expect(out).toContain('POST https://ats.example/a → 200');
    expect(out).toContain('POST https://ats.example/c → 403');
    expect(out).not.toContain('ats.example/d');
    expect(out).toContain('(+1 more)');
  });
});

/** ── agent-level capture over the fake page ──────────────────────────────── */

interface EmittedResponse {
  url: string;
  status: number;
  method?: string;
}

function fakePageWithNetwork(opts: {
  evidence: { url: string; formPresent: boolean; success: boolean; errors: string[] };
  emitOnSubmitClick?: EmittedResponse[];
}) {
  const state = { clicks: 0, url: JOB.url, offCalls: 0 };
  const handlers: Record<string, Array<(res: unknown) => void>> = {};
  const page: Partial<Page> = {
    url: () => state.url,
    isClosed: () => false,
    on: ((event: string, handler: (res: unknown) => void) => {
      (handlers[event] ??= []).push(handler);
    }) as unknown as Page['on'],
    off: ((event: string) => {
      state.offCalls += 1;
      delete handlers[event];
    }) as unknown as Page['off'],
    locator: ((_selector: string) => {
      const el = {
        count: async () => 1,
        first: () => el,
        click: async () => {
          state.clicks += 1;
          for (const res of opts.emitOnSubmitClick ?? []) {
            for (const h of handlers['response'] ?? []) {
              h({
                url: () => res.url,
                status: () => res.status,
                request: () => ({ method: () => res.method ?? 'POST' })
              });
            }
          }
        }
      };
      return el as never;
    }) as unknown as Page['locator'],
    evaluate: (async (_fn: unknown) => {
      if (typeof _fn === 'function' && String(_fn).includes('formPresent')) {
        return opts.evidence;
      }
      return [];
    }) as unknown as Page['evaluate']
  };
  return { page: page as Page, state };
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

async function primeUnknownRow(store: ApplyStore): Promise<ApplicationRow> {
  store.enqueue(JOB);
  store.setState(JOB.id, 'filling');
  store.setState(JOB.id, 'awaiting-review');
  return store.getByJobId(JOB.id)!;
}

describe('submit POST capture (round-43 evidence gap)', () => {
  it('unknown verdict + a captured 201 POST → the row detail carries the network fact', async () => {
    const store = await tmpStore();
    await primeUnknownRow(store);
    const { page } = fakePageWithNetwork({
      // the cbs-cycle-2 shape: form still present, no validation errors,
      // no success markers — the DOM alone cannot decide
      evidence: { url: JOB.url, formPresent: true, success: false, errors: [] },
      emitOnSubmitClick: [
        { url: 'https://cbsapac.recruitee.com/o/corporate-executive', status: 200, method: 'GET' },
        { url: 'https://cbsapac.recruitee.com/o/corporate-executive/apply?token=x', status: 201 }
      ]
    });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await expect(agent.submit(JOB.id)).rejects.toThrow(/outcome unknown/);
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('unknown-submit');
    expect(row.error).toContain('network:');
    expect(row.error).toContain('POST https://cbsapac.recruitee.com/o/corporate-executive/apply → 201');
    expect(row.error).not.toContain('token=x');
    expect(row.error).not.toContain('GET');
    store.close();
  });

  it('unknown verdict with NO captured POST → detail unchanged (no network clause)', async () => {
    const store = await tmpStore();
    await primeUnknownRow(store);
    const { page } = fakePageWithNetwork({
      evidence: { url: JOB.url, formPresent: true, success: false, errors: [] }
    });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await expect(agent.submit(JOB.id)).rejects.toThrow(/outcome unknown/);
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('unknown-submit');
    expect(row.error).not.toContain('network:');
    store.close();
  });

  it('the response listener is detached when the flow ends (submitted path)', async () => {
    const store = await tmpStore();
    await primeUnknownRow(store);
    const { page, state } = fakePageWithNetwork({
      evidence: { url: JOB.url, formPresent: true, success: true, errors: [] },
      emitOnSubmitClick: [{ url: 'https://cbsapac.recruitee.com/o/corporate-executive/apply', status: 201 }]
    });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await agent.submit(JOB.id);
    expect(store.getByJobId(JOB.id)!.state).toBe('submitted');
    expect(state.offCalls).toBe(1);
    store.close();
  });

  it('a captured 4xx POST beside client-side validation → failed detail carries the status', async () => {
    const store = await tmpStore();
    await primeUnknownRow(store);
    const { page } = fakePageWithNetwork({
      evidence: { url: JOB.url, formPresent: true, success: false, errors: ['This field is required and can not be left empty.'] },
      emitOnSubmitClick: [{ url: 'https://cbsapac.recruitee.com/o/corporate-executive/apply', status: 422 }]
    });
    const agent = makeAgent(store, fakeContext(page));
    (agent as unknown as { page: Page }).page = page;

    await agent.submit(JOB.id);
    const row = store.getByJobId(JOB.id)!;
    expect(row.state).toBe('failed');
    expect(row.error).toContain('network: POST https://cbsapac.recruitee.com/o/corporate-executive/apply → 422');
    store.close();
  });
});
