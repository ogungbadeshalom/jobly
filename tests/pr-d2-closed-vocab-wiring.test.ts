/**
 * PR-D2 — wire the closed vocabulary into the apply-agent (doc §PR-D wiring).
 *
 * a. the agent's Tier-2 mapping path invokes parseClosedVocab
 * b. a forbidden field with a WARM cache entry still resolves ASK_USER
 *    (never filled, lands in the review payload)
 * c. an LLM raw-value response becomes ASK_USER in the real flow
 * d. a profile_key FILL is substituted from the profile and filled
 * e. SKIP leaves the field unmapped (review gate)
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload } from '../src/main/apply-queue';
import { ApplyAgent, fieldCache } from '../src/main/apply-agent';
import * as llmMapper from '../src/main/llm-mapper';
import { fieldCacheKey } from '../src/main/mapping-cache';
import { LLM_MODEL } from '../src/main/config';
import type { BrowserContext, Page } from 'playwright-core';

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-pr-d2-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  fieldCache.clear();
});

const JOB = {
  id: 'j1',
  title: 'Backend Engineer',
  company: 'Acme',
  url: 'https://ats.example/j1/apply',
  source: 'greenhouse'
};

const EMAIL_FIELD = { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true };
const REACH_FIELD = { id: 'q_reach', label: 'Best way to reach you', nameAttr: 'q_reach', type: 'text', required: false };
const RELOC_FIELD = { id: 'q_reloc', label: 'Are you willing to relocate?', nameAttr: 'q_reloc', type: 'text', required: false };

function fakePage(fields: unknown[], fills: { id: string; value: string }[]): Page {
  const page: Partial<Page> = {
    goto: (async () => {}) as unknown as Page['goto'],
    url: () => JOB.url,
    isClosed: () => false,
    waitForLoadState: (async () => {}) as never,
    waitForTimeout: (async () => {}) as never,
    frames: () => [],
    screenshot: async () => Buffer.from('png'),
    locator: ((_s: string) => {
      const m = /name="([^"]+)"/.exec(_s);
      const el = {
        count: async () => 1,
        first: () => el,
        fill: async (v: string) => { if (m) fills.push({ id: m[1], value: v }); },
        pressSequentially: async (v: string) => { if (m) fills.push({ id: m[1], value: v }); },
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return el as never;
    }) as unknown as Page['locator'],
    evaluate: (async (fn: unknown) => {
      if (typeof fn === 'string') {
        return { ok: true, fields, submitText: 'Submit' };
      }
      return '';
    }) as unknown as Page['evaluate']
  };
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

function makeAgent(store: ApplyStore, page: Page, llmRaw: () => Promise<string>, reviews: ReviewPayload[]): ApplyAgent {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => ({ firstName: 'A', lastName: 'B', email: 'a@b.c' })) as never,
    learnedLookup: () => null,
    onReview: (p) => reviews.push(p),
    onStateChange: () => {},
    launchContext: async () => fakeContext(page),
    llmCall: llmRaw
  } as never);
}

describe('PR-D2 — closed vocabulary wired into the agent', () => {
  it('a. the Tier-2 mapping path calls parseClosedVocab', { timeout: 20_000 }, async () => {
    const spy = vi.spyOn(llmMapper, 'parseClosedVocab');
    const store = await tmpStore();
    store.enqueue(JOB);
    const fills: { id: string; value: string }[] = [];
    const reviews: ReviewPayload[] = [];
    const page = fakePage([EMAIL_FIELD, REACH_FIELD], fills);
    const agent = makeAgent(store, page, async () => '{"q_reach":{"kind":"ASK_USER"}}', reviews);
    await agent.processJob(JOB.id);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    store.close();
  });

  it('b. forbidden field with a warm cache entry still resolves ASK_USER', { timeout: 20_000 }, async () => {
    // Warm the NEW FieldMappingCache for the forbidden label (3 verified fills).
    const key = fieldCacheKey('unknown', 'Are you willing to relocate?', 'text', '', '');
    for (let i = 0; i < 3; i++) fieldCache.recordVerified(key, 'location', LLM_MODEL);
    expect(fieldCache.getPromoted(key, LLM_MODEL)).toBe('location');
    const store = await tmpStore();
    store.enqueue(JOB);
    const fills: { id: string; value: string }[] = [];
    const reviews: ReviewPayload[] = [];
    // The model even answers FILL — it must not matter.
    const page = fakePage([EMAIL_FIELD, RELOC_FIELD], fills);
    const agent = makeAgent(
      store,
      page,
      async () => '{"q_reloc":{"kind":"FILL","profile_key":"location"}}',
      reviews
    );
    await agent.processJob(JOB.id);
    expect(fills.find((f) => f.id === 'q_reloc')).toBeUndefined();
    expect(reviews[0]?.unmapped.some((u) => u.id === 'q_reloc')).toBe(true);
    store.close();
  });

  it('c. an LLM raw-value response becomes ASK_USER in the real flow', { timeout: 20_000 }, async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const fills: { id: string; value: string }[] = [];
    const reviews: ReviewPayload[] = [];
    const page = fakePage([EMAIL_FIELD, REACH_FIELD], fills);
    const agent = makeAgent(store, page, async () => '{"q_reach":"call me at 555-1234"}', reviews);
    await agent.processJob(JOB.id);
    expect(fills.find((f) => f.id === 'q_reach')).toBeUndefined();
    expect(reviews[0]?.unmapped.some((u) => u.id === 'q_reach')).toBe(true);
    store.close();
  });

  it('d. a profile_key FILL substitutes from the profile and fills', { timeout: 20_000 }, async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const fills: { id: string; value: string }[] = [];
    const reviews: ReviewPayload[] = [];
    const page = fakePage([EMAIL_FIELD, REACH_FIELD], fills);
    const agent = makeAgent(
      store,
      page,
      async () => '{"q_reach":{"kind":"FILL","profile_key":"email"}}',
      reviews
    );
    await agent.processJob(JOB.id);
    expect(fills).toContainEqual({ id: 'q_reach', value: 'a@b.c' });
    store.close();
  });

  it('e. SKIP leaves the field unmapped for the review gate', { timeout: 20_000 }, async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const fills: { id: string; value: string }[] = [];
    const reviews: ReviewPayload[] = [];
    const page = fakePage([EMAIL_FIELD, REACH_FIELD], fills);
    const agent = makeAgent(store, page, async () => '{"q_reach":{"kind":"SKIP"}}', reviews);
    await agent.processJob(JOB.id);
    expect(fills.find((f) => f.id === 'q_reach')).toBeUndefined();
    expect(reviews[0]?.unmapped.some((u) => u.id === 'q_reach')).toBe(true);
    store.close();
  });
});
