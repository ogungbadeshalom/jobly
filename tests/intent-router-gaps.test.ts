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
});
