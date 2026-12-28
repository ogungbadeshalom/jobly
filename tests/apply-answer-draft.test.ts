import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload, AnswerSourceEntry } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #506 — the answer library's miss path in the apply pipeline: when no
 * stored answer matches a form question, the AI drafts one (the answer-draft
 * module), the draft FILLS the form (no gate stop), persists into the
 * library after use, and the source of every answer is logged.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-answer-draft-'));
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

const PROFILE = { name: 'Test Candidate', email: 'cand@example.com', location: 'Tokyo, Japan' };
const RESUME_PROFILE = {
  title: 'Backend Engineer',
  skills: ['TypeScript'],
  summary: 'Backend engineer.',
  text: 'Test Candidate — Backend Engineer. 6 years of TypeScript. Fluent in English and Japanese.',
  contactLine: 'Test Candidate · cand@example.com'
};

function fakePage(fields: unknown[]): Page {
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
        click: async () => {},
        evaluate: async () => 'input',
        getAttribute: async () => 'text',
        selectOption: async () => {}
      };
      return stub as never;
    }) as unknown as Page['locator'],
    evaluate: async () => ({ ok: true, fields, submitText: 'Submit' }),
    screenshot: async () => Buffer.from('png'),
    waitForTimeout: async () => {}
  };
  return page as Page;
}

function fakeContext(page: Page): BrowserContext {
  return { newPage: async () => page, close: async () => {} } as unknown as BrowserContext;
}

/** The tier-2 mapping call and the draft call share the llm seam. Tier-2
 * prompts get a refuse-shaped reply (every field ASK_USER); draft prompts
 * (they carry PROFILE FACTS) get the drafted JSON. */
function twoTierLlm(draftReply: string, calls: string[] = []) {
  return async (prompt: string) => {
    calls.push(prompt);
    if (prompt.includes('PROFILE FACTS')) return draftReply;
    return '{"mappings":{}}';
  };
}

const NATIONALITY_DRAFT = JSON.stringify([
  { id: 'question_nat', answer: 'Japanese — based in Tokyo', evidence: ['profile.location: Tokyo, Japan'] },
  { id: 'question_opt', answer: '', evidence: [] }
]);

describe('issue #506 — the draft tier on the answer library miss', () => {
  it('drafts an answer for an unanswered question, fills it, and the gate no longer counts it', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_nat', label: 'What is your nationality?', nameAttr: 'question_nat', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const sourceLogs: AnswerSourceEntry[][] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      getResumeProfile: async () => RESUME_PROFILE,
      learnedLookup: () => null,
      persistAnswer: persist,
      onAnswerSources: (_jobId, entries) => sourceLogs.push(entries),
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: twoTierLlm(NATIONALITY_DRAFT),
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(reviews).toHaveLength(1);
    // the draft joined the fill set — the gate sees NO unanswered required
    expect(reviews[0].unansweredRequired).toEqual([]);
    // the drafted question LEFT the unmapped section: the full-auto gate's
    // askUserLabels no longer includes it (zero gate stops on drafted
    // questions) and the card renders it ONLY in the drafted block
    expect(reviews[0].unmapped).toEqual([]);
    // the draft rides the payload for after-the-fact review
    expect(reviews[0].drafted).toEqual([
      {
        id: 'question_nat',
        label: 'What is your nationality?',
        value: 'Japanese — based in Tokyo',
        options: undefined,
        evidence: ['profile.location: Tokyo, Japan']
      }
    ]);
    // the declined optional question never appears as a draft
    // persisted into the library after use, keyed by the question text
    expect(persist).toHaveBeenCalledWith('What is your nationality?', 'Japanese — based in Tokyo');
    // the source log records the ai-drafted answer + evidence
    expect(sourceLogs).toHaveLength(1);
    expect(sourceLogs[0]).toEqual([
      { question: 'What is your nationality?', answer: 'Japanese — based in Tokyo', source: 'ai-drafted', evidence: ['profile.location: Tokyo, Japan'] }
    ]);
    store.close();
  });

  it('a library hit fills from the library — no AI call for that question, source logged', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_nat', label: 'What is your nationality?', nameAttr: 'question_nat', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const sourceLogs: AnswerSourceEntry[][] = [];
    const llm = vi.fn(twoTierLlm(NATIONALITY_DRAFT));
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: (q) => (q.includes('nationality') ? 'Nigerian' : null),
      persistAnswer: persist,
      onAnswerSources: (_jobId, entries) => sourceLogs.push(entries),
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: llm as unknown as (p: string) => Promise<string>,
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(reviews[0].unansweredRequired).toEqual([]);
    expect(reviews[0].drafted).toEqual([]);
    const nat = reviews[0].fields.find((f) => f.label === 'What is your nationality?');
    expect(nat!.value).toBe('Nigerian');
    expect(nat!.source).toBe('library');
    // the library answer is NOT re-persisted (it is already the library's)
    expect(persist).not.toHaveBeenCalledWith('What is your nationality?', 'Nigerian');
    expect(sourceLogs[0]).toEqual([
      { question: 'What is your nationality?', answer: 'Nigerian', source: 'library', evidence: [] }
    ]);
    // no drafting prompt went out at all
    expect(llm).not.toHaveBeenCalled();
    store.close();
  });

  it('a C.Q store hit logs source store', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_nat', label: 'What is your nationality?', nameAttr: 'question_nat', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const sourceLogs: AnswerSourceEntry[][] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      cqLookup: (q) => (q.includes('nationality') ? 'Nigerian' : null),
      onAnswerSources: (_jobId, entries) => sourceLogs.push(entries),
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: twoTierLlm(NATIONALITY_DRAFT),
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    const nat = reviews[0].fields.find((f) => f.label === 'What is your nationality?');
    expect(nat!.source).toBe('store');
    expect(sourceLogs[0]).toEqual([
      { question: 'What is your nationality?', answer: 'Nigerian', source: 'store', evidence: [] }
    ]);
    store.close();
  });

  it('an LLM failure leaves the question for the review card — no crash, honest gate', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_nat', label: 'What is your nationality?', nameAttr: 'question_nat', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const sourceLogs: AnswerSourceEntry[][] = [];
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      persistAnswer: persist,
      onAnswerSources: (_jobId, entries) => sourceLogs.push(entries),
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: async () => {
        throw new Error('AI gateway unreachable');
      },
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    // graceful degradation: the run reaches review, the question is honestly
    // unanswered, nothing was drafted or persisted
    expect(store.getByJobId(JOB.id)!.state).toBe('awaiting-review');
    expect(reviews[0].unansweredRequired).toEqual(['What is your nationality?']);
    expect(reviews[0].drafted).toEqual([]);
    expect(persist).not.toHaveBeenCalled();
    expect(sourceLogs[0]).toEqual([
      { question: 'What is your nationality?', answer: null, source: 'ai-drafted', evidence: [] }
    ]);
    store.close();
  });

  it('an invented draft is rejected by the no-invention rule and stays for review', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_nat', label: 'What is your nationality?', nameAttr: 'question_nat', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const invented = JSON.stringify([
      { id: 'question_nat', answer: 'Japanese, born in Osaka in 1995', evidence: [] }
    ]);
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      getResumeProfile: async () => RESUME_PROFILE,
      learnedLookup: () => null,
      persistAnswer: persist,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: twoTierLlm(invented),
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(reviews[0].unansweredRequired).toEqual(['What is your nationality?']);
    expect(reviews[0].drafted).toEqual([]);
    expect(persist).not.toHaveBeenCalled();
    store.close();
  });

  it('signature fields are never drafted — they stay for the owner', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_sign', label: 'Signature', nameAttr: 'question_sign', type: 'text', required: true }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      persistAnswer: persist,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: twoTierLlm(JSON.stringify([{ id: 'question_sign', answer: 'Test Candidate', evidence: [] }])),
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(reviews[0].unansweredRequired).toEqual(['Signature']);
    expect(reviews[0].drafted).toEqual([]);
    expect(persist).not.toHaveBeenCalled();
    store.close();
  });

  it('cover-letter fields are never drafted — they have their own flow', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const page = fakePage([
      { id: 'email', label: 'Email Address', nameAttr: 'email', type: 'email', required: true },
      { id: 'question_cl', label: 'Cover letter', nameAttr: 'question_cl', type: 'textarea', required: false }
    ]);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: (() => PROFILE) as never,
      learnedLookup: () => null,
      persistAnswer: persist,
      onReview: (p) => reviews.push(p),
      onStateChange: () => {},
      llmCall: twoTierLlm(JSON.stringify([{ id: 'question_cl', answer: 'Dear hiring team...', evidence: [] }])),
      launchContext: async () => fakeContext(page)
    });

    await agent.processJob(JOB.id);

    expect(reviews[0].drafted).toEqual([]);
    expect(persist).not.toHaveBeenCalled();
    store.close();
  });
});
