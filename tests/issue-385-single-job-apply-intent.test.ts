// Issue #385 (medium): a single-job apply intent ("apply to that one" / "I
// like the Frontend Engineer at Pixel Works — apply to that one") reused the
// full 3-job displayed-results plan instead of scoping to the named job.
// Root cause: applyIntent only consulted the #379/#382 displayed-results
// bridge when the plan was EMPTY — once the 3 jobs were queued by the earlier
// "apply to the best ones" turn, the single-job turn rebuilt the FULL plan
// and plannedJobIds stayed null, so the user would confirm a plan that fills
// jobs they explicitly did not select.
//
// Fix contract:
//  1. A SPECIFIC reference (named company/title, or a demonstrative "that
//     one/this one") scopes the plan to the matched job(s) — even when the
//     queue already holds the earlier plan's jobs.
//  2. "the best ones" / unscoped apply intents keep the full displayed set
//     (#382 regression).
//  3. A specific reference matching NO displayed job is answered plainly —
//     no plan card, never the whole set.
//  4. The scoped plan is a NEW plan card (replaces, not reuses, the prior).
//  5. Narration reflects the scoped count ("1 job queued").
import { describe, it, expect, vi } from 'vitest';
import {
  matchDisplayedReference,
  scopePlanToJobIds,
  selectDisplayedJobsForApply
} from '../src/main/apply-bridge';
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

describe('#385: specific apply references are detected against displayed results', () => {
  it('a named company/title is a specific reference matching exactly that job', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'I like the Frontend Engineer at Pixel Works — apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['job-frontend-pixelworks']);
    expect(ref.unmatched).toBe(false);
  });

  it('a bare demonstrative ("apply to that one") is specific and matches the top-fit job', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['job-frontend-pixelworks']);
  });

  it('"the best ones" is NOT a specific reference (full set stays selected)', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'apply to the best ones');
    expect(ref.referenced).toBe(false);
    expect(ref.matched).toEqual([]);
  });

  it('a demonstrative naming a job that is NOT displayed is unmatched, not unscoped', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'apply to the Data Scientist at Initech — that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched).toEqual([]);
    expect(ref.unmatched).toBe(true);
  });

  it('a named reference with no displayed match is unmatched', () => {
    const ref = matchDisplayedReference(DISPLAYED, 'I like the Data Scientist at Initech — apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.unmatched).toBe(true);
    expect(ref.matched).toEqual([]);
  });
});

describe('#385: the plan is scoped to the referenced job, replacing the prior plan', () => {
  it('a 3-job plan built after "apply to the best ones" is re-scoped to the 1 named job', () => {
    // Mimics the QA repro: the earlier "apply to the best ones" turn bridged
    // all 3 displayed jobs into the queue; the single-job turn must NOT reuse
    // the 3-job plan.
    const queuedRows = DISPLAYED.map((j) => ({
      job_id: j.id,
      title: j.title,
      company: j.company,
      fit_score: j.fit?.score ?? null,
      state: 'queued',
      excluded: 0
    }));
    const fullPlan = buildPlanCard(queuedRows, 'guided');
    expect(fullPlan.jobs.length).toBe(3);

    const ref = matchDisplayedReference(DISPLAYED, 'I like the Frontend Engineer at Pixel Works — apply to that one');
    const scoped = scopePlanToJobIds(fullPlan, new Set(ref.matched.map((j) => j.id)));
    expect(scoped).not.toBe(fullPlan); // a NEW plan replaces the prior one
    expect(scoped.jobs.map((j) => j.jobId)).toEqual(['job-frontend-pixelworks']);
    expect(fullPlan.jobs.length).toBe(3); // prior card untouched
  });

  it('selection stays scoped for the run: selectDisplayedJobsForApply returns only the named job', () => {
    const selected = selectDisplayedJobsForApply(DISPLAYED, {
      message: 'I like the Frontend Engineer at Pixel Works — apply to that one'
    });
    expect(selected.map((j) => j.id)).toEqual(['job-frontend-pixelworks']);
  });
});

describe('#385: narration says plainly when no displayed job matches', () => {
  it('an unmatched specific reference produces a plain explanation, never plan copy', () => {
    const text = applyStartNarration({
      ok: true,
      started: false,
      queued: 0,
      noMatchedJob: true,
      pendingConfirmation: false
    });
    expect(text).toMatch(/couldn't find/i);
    expect(text).not.toMatch(/Here's the plan/i);
  });

  it('a scoped 1-job plan is narrated with the scoped count', () => {
    const text = applyStartNarration({
      ok: true,
      started: false,
      queued: 1,
      pendingConfirmation: true,
      bridgedFromSearch: 0
    });
    expect(text).toMatch(/1 job queued/);
    expect(text).not.toMatch(/3 jobs/);
  });
});
