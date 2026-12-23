// Issue #390 (HIGH — regression of #381/#383 by #387): exclusion-scope apply
// intents never plan. "apply to the queued jobs excluding Acme Corp" (and the
// except / without / "but do not include" phrasings) gets the #385
// unmatched-specific-reference canned reply instead of an APPLY plan.
//
// Root cause: #387's specific-reference detection in matchDisplayedReference
// runs BEFORE exclusion scoping is considered. The exclusion noun ("Acme
// Corp") is a company to LEAVE OUT, not a job to plan:
//  - when the excluded company IS displayed, the named-reference filter
//    "matches" it and the plan is scoped to the excluded job itself;
//  - when it is NOT displayed, the proper-noun candidate path flags the
//    message as an unmatched specific reference → noMatchedJob canned reply.
// Contract: a message with a parsed exclusion scope is NEVER a specific
// reference — the plan is the queue (or displayed set) minus the exclusions.
import { describe, it, expect, vi } from 'vitest';
import { matchDisplayedReference, selectDisplayedJobsForApply } from '../src/main/apply-bridge';
import { parseJobScope } from '../src/main/intent-router';
import { buildPlanCard } from '../src/main/apply-plan';
import { applyStartNarration } from '../src/main/chat';

vi.mock('../src/main/llm', () => ({
  streamChat: vi.fn(async () => '')
}));

const DISPLAYED = [
  {
    id: 'job-frontend-pixelworks',
    title: 'Frontend Engineer',
    company: 'Pixel Works',
    url: 'https://jobs.example/pixel-works/frontend-engineer',
    source: 'jobpond',
    fit: { score: 91, matchedKeywords: ['react'] }
  },
  {
    id: 'job-backend-acme',
    title: 'Backend Engineer',
    company: 'Acme Corp',
    url: 'https://jobs.example/acme/backend-engineer',
    source: 'jobpond',
    fit: { score: 84 }
  },
  {
    id: 'job-fullstack-globex',
    title: 'Full Stack Developer',
    company: 'Globex',
    url: 'https://jobs.example/globex/full-stack-developer',
    source: 'jobpond',
    fit: { score: 77 }
  }
];

const PHRASINGS = [
  'apply to the queued jobs excluding Acme Corp',
  'apply to the queued jobs but do not include Acme Corp',
  'apply to the queued jobs except Acme Corp',
  'apply to the queued jobs without Acme Corp'
];

describe('#390: exclusion-clause apply intents are not specific-reference lookups', () => {
  it.each(PHRASINGS)('%s is not a specific reference (excluded company displayed)', (msg) => {
    expect(parseJobScope(msg)?.excluded).toContain('acme corp');
    const ref = matchDisplayedReference(DISPLAYED, msg);
    expect(ref.referenced).toBe(false);
    expect(ref.unmatched).toBe(false);
    expect(ref.matched).toEqual([]);
  });

  it.each(PHRASINGS)('%s is not flagged unmatched (excluded company NOT displayed)', (msg) => {
    const withoutAcme = DISPLAYED.filter((j) => j.company !== 'Acme Corp');
    const ref = matchDisplayedReference(withoutAcme, msg);
    expect(ref.referenced).toBe(false);
    expect(ref.unmatched).toBe(false);
  });
});

describe('#390: the exclusion-clause apply plans the queue minus the excluded company', () => {
  const queuedRows = DISPLAYED.map((j) => ({
    job_id: j.id,
    title: j.title,
    company: j.company,
    fit_score: j.fit?.score ?? null,
    state: 'queued',
    excluded: 0
  }));

  it.each(PHRASINGS)('%s plans exactly 2 jobs', (msg) => {
    const scope = parseJobScope(msg);
    const plan = buildPlanCard(queuedRows, 'guided', { excludedCompanies: scope!.excluded });
    expect(plan.jobs.map((j) => j.company).sort()).toEqual(['Globex', 'Pixel Works']);
  });

  it.each(PHRASINGS)(
    '%s bridges the displayed set minus the exclusion when nothing is queued yet',
    (msg) => {
      const selected = selectDisplayedJobsForApply(DISPLAYED, {
        message: msg,
        scope: parseJobScope(msg)
      });
      expect(selected.map((j) => j.company).sort()).toEqual(['Globex', 'Pixel Works']);
    }
  );
});

describe('#390: regressions', () => {
  it('#387: "apply to that one" still scopes to the top-fit referenced job', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['job-frontend-pixelworks']);
  });

  it('#387: a genuine unmatched named reference is still flagged unmatched', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'I like the Data Scientist at Initech — apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.unmatched).toBe(true);
    expect(ref.matched).toEqual([]);
  });

  it('#385: an unmatched specific reference still narrates the plain explanation', () => {
    const text = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      noMatchedJob: true,
      pendingConfirmation: false
    });
    expect(text).toMatch(/couldn't find/i);
  });

  it('an inclusion-only scope ("apply to Acme Corp only") is still a specific reference', () => {
    const msg = 'apply to Acme Corp only';
    expect(parseJobScope(msg)?.companies).toContain('acme corp');
    const ref = matchDisplayedReference(DISPLAYED, msg);
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['job-backend-acme']);
  });

});
