import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore, ReviewPayload } from '../src/main/apply-queue';
import { ApplyAgent } from '../src/main/apply-agent';
import { conflictingSavedAnswer } from '../src/main/answer-draft';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * Issue #515 — the phone source bug (r510 links 5/7/9).
 *
 * The AI draft sourced a phone number from the RESUME text (08145092705) and
 * the wrong value got LEARNED into learned.db — poisoning every future run.
 * Three rules:
 *   1. With the library holding the phone, no form ever fills the
 *      resume-sourced number (the r510 regression).
 *   2. AI-inferred contact facts (drafted from the resume when the profile is
 *      silent) fill but are NEVER auto-learned — and the card marks them.
 *   3. A draft whose value conflicts with the owner's saved answer for the
 *      same question is never learned silently — a source-conflict flag.
 */

const dirs: string[] = [];
async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-fill-515-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const JOB = {
  id: 'j515',
  title: 'Coordinator',
  company: 'Cambridge Dental',
  url: 'https://ats.example/j515/apply',
  source: 'breezy'
};

/** The privacy guard keeps settings_profile.phone CLEARED — the profile the
 * pipeline sees has NO phone. */
const PROFILE = { name: 'Ogungbade Shalom', email: 'badeshalom@gmail.com' };

const RESUME_PROFILE = {
  title: 'Treatment Coordinator',
  skills: [],
  summary: 'Front-desk coordinator.',
  text: 'Ogungbade Shalom — Treatment Coordinator. Phone: 08145092705. Fluent English.',
  contactLine: 'Ogungbade Shalom · badeshalom@gmail.com'
};

const PHONE_FIELD = [
  { id: 'phone_number', label: 'Phone Number', nameAttr: 'phone_number', type: 'tel', required: true }
];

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
            type: 'tel',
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

function agentFor(
  store: ApplyStore,
  page: Page,
  reviews: ReviewPayload[],
  opts: {
    libraryPhone?: string;
    savedPhone?: string;
    persist?: (q: string, a: string) => void;
    llm?: (p: string) => Promise<string>;
  } = {}
) {
  return new ApplyAgent({
    applyStore: store,
    profileDir: 'X:\\irrelevant',
    getProfile: (() => PROFILE) as never,
    getResumeProfile: async () => RESUME_PROFILE,
    learnedLookup: (q) => (opts.libraryPhone !== undefined && /phone/i.test(q) ? opts.libraryPhone : null),
    settingsLookup:
      opts.savedPhone !== undefined ? (q) => (/phone/i.test(q) ? opts.savedPhone : null) : undefined,
    persistAnswer: opts.persist,
    onReview: (p) => reviews.push(p),
    onStateChange: () => {},
    llmCall: opts.llm,
    launchContext: async () => fakeContext(page)
  });
}

/** The tier-2 closed-vocab call refuses everything (ASK_USER); the draft call
 * answers from the resume (the PROFILE FACTS prompt). */
function draftReply(answer: string) {
  return async (prompt: string) => {
    if (prompt.includes('PROFILE FACTS')) {
      return JSON.stringify([{ id: 'phone_number', answer, evidence: ['resume: Phone: 08145092705'] }]);
    }
    return '{"mappings":{}}';
  };
}

describe('issue #515 — the phone never comes from the resume when the library holds it', () => {
  it('REGRESSION: with the library holding the phone, the fill is the library value — never the resume number', async () => {    const store = await tmpStore();
    store.enqueue(JOB);
    const st = { values: {} as Record<string, string> };
    const { page, fills } = fakePage(PHONE_FIELD, st);
    const reviews: ReviewPayload[] = [];
    const llm = vi.fn(draftReply('08145092705'));
    const agent = agentFor(store, page, reviews, {
      libraryPhone: '+1 555 010 7788',
      llm: llm as unknown as (p: string) => Promise<string>
    });

    await agent.processJob(JOB.id);

    // the fill carried the LIBRARY number
    expect(fills).toHaveLength(1);
    expect(fills[0].value).toBe('+1 555 010 7788');
    expect(fills[0].value).not.toContain('08145092705');
    // the library preempts — no AI draft call ran at all
    expect(llm).not.toHaveBeenCalled();
    store.close();
  });

  it('AI-INFERRED: a contact fact drafted from the resume fills but is NEVER auto-learned, and the card marks it', async () => {
    const store = await tmpStore();
    store.enqueue(JOB);
    const st = { values: {} as Record<string, string> };
    const { page } = fakePage(PHONE_FIELD, st);
    const reviews: ReviewPayload[] = [];
    const persist = vi.fn();
    const agent = agentFor(store, page, reviews, {
      persist,
      llm: draftReply('08145092705')
    });

    await agent.processJob(JOB.id);

    // the draft still FILLS (best-effort, flagged)…
    expect(st.values['[name="phone_number"], [id="phone_number"]']).toBe('08145092705');
    // …but the poisoned pair is never written
    expect(persist).not.toHaveBeenCalled();
    // and the review card marks the draft as AI-inferred from the resume
    expect(reviews[0].drafted).toHaveLength(1);
    expect(reviews[0].drafted?.[0]?.aiInferred).toBe(true);
    store.close();
  });

describe('issue #515 — the persist-seam conflict guard', () => {
  it('a draft differing from the owner\u2019s saved answer is a CONFLICT (never learned silently)', () => {
    expect(conflictingSavedAnswer('+1 555 010 7788', '08145092705')).toBe('+1 555 010 7788');
  });

  it('identical values and empty hits are not conflicts', () => {
    expect(conflictingSavedAnswer('+1 555 010 7788', '+1 555 010 7788')).toBeNull();
    expect(conflictingSavedAnswer(null, '08145092705')).toBeNull();
    expect(conflictingSavedAnswer('', '08145092705')).toBeNull();
    expect(conflictingSavedAnswer('+1 555 010 7788', '')).toBeNull();
  });
});
});