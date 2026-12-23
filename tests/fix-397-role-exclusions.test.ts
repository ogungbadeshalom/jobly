// Issue #397 (CRITICAL — fail-open exclusion, #369 guarantee violated in a
// new shape): "apply to all jobs except the barista role" PLANS the excluded
// job. #383/#390 added exclusion parsing for COMPANY-name shapes only;
// ROLE/keyword exclusions ("except the barista role") are not parsed at all —
// no exclusion is registered and the plan includes everything, including the
// role the user explicitly excluded.
//
// Fix contract (fail-CLOSED per #369):
//  1. Role/title exclusion shapes parse to title terms matched against job
//     titles in the plan set (case-insensitive substring).
//  2. If an exclusion clause is DETECTED (any exclusion marker present) but
//     cannot be parsed to a concrete match against the plan set, the caller
//     must NOT plan — ask the user to clarify instead.
//  3. The fail-closed rule applies to ALL exclusion shapes.
import { describe, it, expect } from 'vitest';
import {
  parseJobScope,
  exclusionClarificationNeeded,
  detectJobIntent,
  hasAdviceShape
} from '../src/main/intent-router';
import { buildPlanCard } from '../src/main/apply-plan';
import { matchDisplayedReference } from '../src/main/apply-bridge';

const QUEUED_ROWS = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Barista', company: 'Brew & Co', fit_score: 71, state: 'queued', excluded: 0 },
  { job_id: 'j3', title: 'Senior Barista', company: 'Coffee House', fit_score: 68, state: 'queued', excluded: 0 },
  { job_id: 'j4', title: 'Frontend Engineer', company: 'Pixel Works', fit_score: 88, state: 'queued', excluded: 0 }
];

const ROLE_PHRASINGS = [
  'apply to all jobs except the barista role',
  'apply to the queued jobs except barista roles',
  'apply to everything except the barista role',
  'apply to the queued jobs but not the barista role',
  'apply to all jobs except barista'
];

describe('#397: role exclusions parse to title terms', () => {
  it.each(ROLE_PHRASINGS)('%s parses a barista title exclusion', (msg) => {
    const scope = parseJobScope(msg);
    expect(scope).not.toBeNull();
    expect(scope!.excludedTitles).toContain('barista');
  });

  it.each(ROLE_PHRASINGS)('%s still routes as an apply intent', (msg) => {
    expect(detectJobIntent(msg)).toBe('apply');
  });
});

describe('#397: the plan excludes Barista-titled jobs', () => {
  it.each(ROLE_PHRASINGS)('%s plans only non-barista jobs', (msg) => {
    const scope = parseJobScope(msg)!;
    const plan = buildPlanCard(QUEUED_ROWS, 'guided', { excludedTitles: scope.excludedTitles });
    expect(plan.jobs.map((j) => j.company).sort()).toEqual(['Acme Corp', 'Pixel Works']);
  });
});

describe('#397: fail-closed — detected but unparsable exclusion asks, never plans', () => {
  it('an exclusion marker with nothing parseable needs clarification', () => {
    expect(exclusionClarificationNeeded('apply to the queued jobs except whatever else is there', QUEUED_ROWS)).toBe(true);
  });

  it('a parsed role exclusion matching NO queued title needs clarification (fail-closed)', () => {
    const withoutBarista = QUEUED_ROWS.filter((r) => !/barista/i.test(r.title));
    expect(exclusionClarificationNeeded('apply to all jobs except the barista role', withoutBarista)).toBe(true);
  });

  it('a parsed company exclusion matching NO queued company needs clarification (fail-closed, all shapes)', () => {
    const withoutAcme = QUEUED_ROWS.filter((r) => r.company !== 'Acme Corp');
    expect(exclusionClarificationNeeded('apply to the queued jobs excluding Acme Corp', withoutAcme)).toBe(true);
  });

  it('a parsed exclusion that DOES match rows does not need clarification', () => {
    expect(exclusionClarificationNeeded('apply to all jobs except the barista role', QUEUED_ROWS)).toBe(false);
    expect(exclusionClarificationNeeded('apply to the queued jobs excluding Acme Corp', QUEUED_ROWS)).toBe(false);
  });

  it('an ordinary apply with no exclusion marker never needs clarification', () => {
    expect(exclusionClarificationNeeded('apply to the best ones', QUEUED_ROWS)).toBe(false);
  });
});

describe('#397: role-exclusion messages are never specific-reference lookups', () => {
  const DISPLAYED = [
    { id: 'job-barista', title: 'Barista', company: 'Brew & Co', url: 'https://jobs.example/brew/barista', source: 'jobpond', fit: { score: 71 } },
    { id: 'job-frontend', title: 'Frontend Engineer', company: 'Pixel Works', url: 'https://jobs.example/pixel/frontend', source: 'jobpond', fit: { score: 88 } }
  ];

  it.each(ROLE_PHRASINGS)('%s does not scope the plan TO the excluded job', (msg) => {
    const ref = matchDisplayedReference(DISPLAYED, msg);
    expect(ref.referenced).toBe(false);
    expect(ref.matched).toEqual([]);
  });
});

describe('#397: regressions', () => {
  it('#383: "excluding Acme Corp" still parses as a company exclusion', () => {
    expect(parseJobScope('apply to the queued jobs excluding Acme Corp')?.excluded).toContain('acme corp');
    const plan = buildPlanCard(QUEUED_ROWS, 'guided', { excludedCompanies: ['acme corp'] });
    expect(plan.jobs.map((j) => j.company).sort()).toEqual(['Brew & Co', 'Coffee House', 'Pixel Works']);
  });

  it('#387: "apply to that one" is still a specific reference', () => {
    const DISPLAYED = [
      { id: 'a', title: 'Frontend Engineer', company: 'Pixel Works', url: 'https://x/a', source: 'jobpond', fit: { score: 91 } },
      { id: 'b', title: 'Backend Engineer', company: 'Acme Corp', url: 'https://x/b', source: 'jobpond', fit: { score: 84 } }
    ];
    const ref = matchDisplayedReference(DISPLAYED, 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['a']);
  });

  it('#375: advice repros still ASK (no search routing)', () => {
    const msg = 'give me a list of tips for staying organized during a job search';
    expect(hasAdviceShape(msg)).toBe(true);
    expect(detectJobIntent(msg)).toBeNull();
  });

  it('plain search still routes search', () => {
    expect(detectJobIntent('find me frontend jobs')).toBe('search');
  });
});
