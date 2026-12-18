import { describe, it, expect } from 'vitest';
import { detectJobIntent } from '../src/main/intent-router';

/**
 * Intent-gap regressions (found during the apply-intent audit):
 *  1. GERUND: "start applying to the best-fit jobs" classified null — the
 *     APPLY_PATTERNS require the exact word "apply"; "applying" never matched.
 *  2. NEGATION (critical with the autonomy fix): "don't apply to these jobs"
 *     classified 'apply'. Before the stall fix that harmlessly ran a search;
 *     after it, negation would START a run the user explicitly declined.
 */
describe('intent-router gaps — gerund + negation', () => {
  it('recognizes the gerund "applying" as apply intent', () => {
    expect(detectJobIntent('start applying to the best-fit jobs')).toBe('apply');
    expect(detectJobIntent('keep applying to jobs in my queue')).toBe('apply');
  });

  it('never routes negated apply phrasings to the apply pipeline', () => {
    expect(detectJobIntent("don't apply to these jobs")).not.toBe('apply');
    expect(detectJobIntent('do not apply to the jobs in my queue')).not.toBe('apply');
    expect(detectJobIntent('stop applying to jobs')).not.toBe('apply');
    expect(detectJobIntent("don't apply for me today")).not.toBe('apply');
  });

  it('keeps positive intent intact around the negation guard', () => {
    expect(detectJobIntent('apply to the 3 best-fit jobs in my queue')).toBe('apply');
    expect(detectJobIntent('I want you to apply to jobs for me')).toBe('apply');
    expect(detectJobIntent('find me software engineering roles')).toBe('search');
    expect(detectJobIntent('jobs matching my resume')).toBe('match');
  });

  // E2E release-walk regression: a compound search+apply phrasing routed as
  // plain 'search'. The search narration then announced "I'll work through
  // these in order" with NO plan card and NO run — the announce-then-drop
  // bug. Noun-before-verb ("find roles … and apply") and cross-sentence
  // spans ("… apply to the best match.") must route to the apply pipeline.
  it('routes compound find-and-apply phrasings to the apply pipeline', () => {
    expect(
      detectJobIntent('Find software engineering roles and apply to the best match. Use my saved profile and resume.')
    ).toBe('apply');
    expect(detectJobIntent('find roles and apply to the best ones')).toBe('apply');
    expect(detectJobIntent('find positions and apply for me')).toBe('apply');
    expect(detectJobIntent('search for openings and apply to the top match.')).toBe('apply');
  });

  it('keeps plain search (no apply verb) on the search route', () => {
    expect(detectJobIntent('find software engineering roles in Austin')).toBe('search');
    expect(detectJobIntent('search for openings near me')).toBe('search');
  });
});
