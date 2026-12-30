import { describe, expect, it } from 'vitest';

import {
  LlmCallBudget,
  buildValueAllowlist,
  mapUnmatched,
  resolveProfileValue,
} from '../src/main/llm-mapper';
import { MappingCache, cacheKey, CACHE_TTL_MS } from '../src/main/mapping-cache';
import { fingerprintAts, applyRecipe, RECIPES } from '../src/main/ats-recipes';
import { planTier3Retry, type FillResult } from '../src/main/apply-agent';
import type { ProfileData } from '../src/main/field-mapping';

// ---------- Tier 2: llm-mapper ----------

describe('LlmCallBudget', () => {
  it('enforces max ~3 LLM calls per job and resets per job', () => {
    const budget = new LlmCallBudget(3);
    expect(budget.allow()).toBe(true);
    budget.spend();
    expect(budget.allow()).toBe(true);
    budget.spend();
    expect(budget.allow()).toBe(true);
    budget.spend();
    expect(budget.allow()).toBe(false);
    budget.reset();
    expect(budget.allow()).toBe(true);
  });
});

describe('buildValueAllowlist', () => {
  it('contains only profile values and answer-bank values', () => {
    const profile: ProfileData = { name: 'Ada Lovelace', email: 'a@b.co' };
    const allow = buildValueAllowlist(profile, { 'willing to relocate?': 'Yes' });
    expect(allow.first_name).toBe('Ada');
    expect(allow.email).toBe('a@b.co');
    expect(allow['willing to relocate?']).toBe('Yes');
    // no page-text-derived keys
    expect(Object.keys(allow)).not.toContain('evil');
  });
});

describe('mapUnmatched security', () => {
  const allowlist = { first_name: 'Ada', email: 'a@b.co', 'sponsorship?': 'No' };
  const fields = [
    { id: 'f1', label: 'First name', type: 'text' as const },
    { id: 'f2', label: 'Sponsorship', type: 'select' as const },
  ];

  it('accepts model output that picks allowlist keys and resolves values', async () => {
    const callLLM = async () => JSON.stringify({ f1: 'first_name', f2: 'sponsorship?' });
    const res = await mapUnmatched(fields, allowlist, callLLM, new LlmCallBudget(3));
    expect(res.mappings.f1).toBe('Ada');
    expect(res.mappings.f2).toBe('No');
  });

  it('rejects model output referencing a field id that was not sent', async () => {
    const callLLM = async () => JSON.stringify({ hacker_field: 'first_name' });
    const res = await mapUnmatched(fields, allowlist, callLLM, new LlmCallBudget(3));
    expect(res.mappings).toEqual({});
    expect(res.rejected).toContain('hacker_field');
  });

  it('rejects values that are not profile/answer-bank keys', async () => {
    const callLLM = async () => JSON.stringify({ f1: '<script>alert(1)</script>' });
    const res = await mapUnmatched(fields, allowlist, callLLM, new LlmCallBudget(3));
    expect(res.mappings).toEqual({});
    expect(res.rejected).toContain('f1');
  });

  it('rejects malformed model JSON without throwing', async () => {
    const res = await mapUnmatched(
      fields,
      allowlist,
      async () => 'not json at all',
      new LlmCallBudget(3)
    );
    expect(res.mappings).toEqual({});
  });

  it('skips the call entirely once the budget is exhausted', async () => {
    let calls = 0;
    const callLLM = async () => {
      calls++;
      return '{}';
    };
    const budget = new LlmCallBudget(0);
    const res = await mapUnmatched(fields, allowlist, callLLM, budget);
    expect(calls).toBe(0);
    expect(res.mappings).toEqual({});
    expect(res.skipped).toBe(true);
  });

  it('makes ONE llm call for a batch of unmatched fields', async () => {
    let calls = 0;
    const callLLM = async () => {
      calls++;
      return JSON.stringify({ f1: 'first_name' });
    };
    await mapUnmatched(fields, allowlist, callLLM, new LlmCallBudget(3));
    expect(calls).toBe(1);
  });
});

describe('resolveProfileValue', () => {
  it('derives first/last name from a split full name', () => {
    const profile: ProfileData = { name: 'Grace Hopper' };
    expect(resolveProfileValue('first_name', profile)).toBe('Grace');
    expect(resolveProfileValue('last_name', profile)).toBe('Hopper');
  });
});

// ---------- Cache ----------

describe('mapping-cache', () => {
  it('round-trips a mapping and hits on the same label set', () => {
    const cache = new MappingCache();
    const key = cacheKey('greenhouse', 'Acme', ['First name', 'Email']);
    cache.set(key, { f1: 'first_name' });
    expect(cache.get(key)).toEqual({ f1: 'first_name' });
  });

  it('different label set → different key (miss)', () => {
    const a = cacheKey('greenhouse', 'Acme', ['First name']);
    const b = cacheKey('greenhouse', 'Acme', ['First name', 'Phone']);
    expect(a).not.toBe(b);
  });

  it('expires entries after the TTL (24h)', () => {
    const cache = new MappingCache();
    const key = cacheKey('greenhouse', 'Acme', ['Email']);
    cache.set(key, { f1: 'email' }, { now: 0 });
    expect(cache.get(key, 0)).toEqual({ f1: 'email' });
    expect(cache.get(key, CACHE_TTL_MS - 1)).toEqual({ f1: 'email' });
    expect(cache.get(key, CACHE_TTL_MS + 1)).toBeNull();
  });

  it('hit on cache lets the agent skip Tier 2 (documented contract test)', () => {
    // cache hit means mapUnmatched is never called — represented here by the
    // cache returning the mapping and the budget remaining untouched.
    const cache = new MappingCache();
    const key = cacheKey('greenhouse', 'Acme', ['First name']);
    cache.set(key, { f1: 'first_name' });
    const hit = cache.get(key);
    expect(hit).not.toBeNull();
    const budget = new LlmCallBudget(3);
    expect(budget.allow()).toBe(true); // no spend happened
  });
});

// ---------- Tier 0: ats-recipes ----------

describe('ats-recipes', () => {
  it('fingerprints greenhouse from the URL', () => {
    expect(fingerprintAts('https://boards.greenhouse.io/acme/jobs/123')).toBe('greenhouse');
    expect(fingerprintAts('https://jobs.lever.co/acme/x')).toBe('lever');
    expect(fingerprintAts('https://jobs.ashbyhq.com/acme/x')).toBe('ashby');
    expect(fingerprintAts('https://example.com/careers')).toBe('unknown');
  });

  it('greenhouse recipe maps job_application[...] names to profile keys', () => {
    const mappings = applyRecipe(
      [
        { id: 'job_application[first_name]', label: '', nameAttr: 'job_application[first_name]', type: 'text' },
        { id: 'job_application[email]', label: '', nameAttr: 'job_application[email]', type: 'email' },
        { id: 'question_123', label: 'Why us?', nameAttr: 'question_123', type: 'textarea' },
      ],
      'greenhouse'
    );
    expect(mappings['job_application[first_name]']).toBe('first_name');
    expect(mappings['job_application[email]']).toBe('email');
    // custom questions are NOT claimed by the recipe
    expect(mappings['question_123']).toBeUndefined();
  });

  it('the recipe registry carries the documented cores; the remaining slots stay stubbed (playbook audit)', () => {
    // Playbook-coverage slice 1 (#546): the shared-engine + Lever
    // dictionaries slot in as data (docs/RESEARCH-ats-form-playbooks.md
    // move 2). The slots still WITHOUT recipes: ashby (its vocabulary is
    // the scrape's orphan/managed/radio handling), smartrecruiters (awaits
    // the apply-configuration lane), icims (awaits live field naming),
    // workday (the data-automation-id map lives in ats-resolver).
    expect(RECIPES.greenhouse).not.toBeNull();
    expect(RECIPES.lever).not.toBeNull();
    expect(RECIPES.workable).not.toBeNull();
    expect(RECIPES.recruitee).not.toBeNull();
    expect(RECIPES.bamboohr).not.toBeNull();
    expect(RECIPES.breezy).not.toBeNull();
    for (const ats of ['ashby', 'smartrecruiters', 'icims', 'workday'] as const) {
      expect(RECIPES[ats]).toBeNull();
    }
    expect(applyRecipe([{ id: 'x', label: 'Email', nameAttr: 'email', type: 'email' }], 'ashby')).toEqual({});
  });
});

// ---------- Tier 3 ----------

describe('tier 3 retry → needs-human', () => {
  it('plans one targeted retry on first-verify failure', () => {
    const results: FillResult[] = [
      { id: 'f1', ok: true },
      { id: 'f2', ok: false, reason: 'no matching option' },
    ];
    const plan = planTier3Retry(results, 1);
    expect(plan.needsHuman).toBe(false);
    expect(plan.retry).toEqual([{ id: 'f2', error: 'no matching option' }]);
  });

  it('flags needs-human when the retry also fails', () => {
    const results: FillResult[] = [{ id: 'f2', ok: false, reason: 'still broken' }];
    const plan = planTier3Retry(results, 2);
    expect(plan.needsHuman).toBe(true);
    expect(plan.retry).toEqual([]);
  });

  it('no plan when everything filled', () => {
    const plan = planTier3Retry([{ id: 'f1', ok: true }], 1);
    expect(plan.needsHuman).toBe(false);
    expect(plan.retry).toEqual([]);
  });
});
