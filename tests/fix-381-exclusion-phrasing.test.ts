import { describe, it, expect } from 'vitest';
import { detectJobIntent, parseJobScope, hasAdviceShape } from '../src/main/intent-router';

/**
 * Issue #381: exclusion phrasing gaps.
 *
 * Repro A: "apply to the queued jobs but do not include Acme Corp" — the
 * "apply … not" span of APPLY_NEGATION_PATTERNS reads the exclusion clause as
 * a declined apply, so the message never routes to APPLY (it falls through to
 * null/search). An explicit apply request with an exclusion clause must route
 * APPLY with scope.excluded.
 *
 * Repro B: "apply to the queued jobs excluding Acme Corp" — parseJobScope
 * matches "do not include / don't apply to / exclude / skip / omit" but not
 * "excluding" (nor except/without/but not/no), so the exclusion silently
 * drops and the plan covers the whole queue.
 */
describe('issue #381 — exclusion phrasing gaps', () => {
  it('Repro A: explicit apply with a "do not include" clause routes APPLY', () => {
    const msg = 'apply to the queued jobs but do not include Acme Corp';
    expect(detectJobIntent(msg)).toBe('apply');
    expect(parseJobScope(msg)?.excluded).toEqual(['acme corp']);
  });

  it('Repro B: "excluding" is parsed as an exclusion', () => {
    const msg = 'apply to the queued jobs excluding Acme Corp';
    expect(detectJobIntent(msg)).toBe('apply');
    expect(parseJobScope(msg)?.excluded).toEqual(['acme corp']);
  });

  it.each([
    ['excluding', 'apply to the queued jobs excluding Acme Corp'],
    ['except', 'apply to the queued jobs except Acme Corp'],
    ['without', 'apply to the queued jobs without Acme Corp'],
    ['but not', 'apply to the queued jobs but not Acme Corp'],
    ['no', 'apply to the queued jobs, no Acme Corp']
  ])('%s extracts the company into the exclusion list', (_label, msg) => {
    expect(parseJobScope(msg)?.excluded).toContain('acme corp');
  });

  it('extracts multi-company exclusion lists with each new phrasing', () => {
    expect(parseJobScope('apply to the queued jobs excluding Acme Corp and Pixel Works')?.excluded).toEqual([
      'acme corp',
      'pixel works'
    ]);
    expect(parseJobScope('apply to the queued jobs except Acme Corp or Pixel Works')?.excluded).toEqual([
      'acme corp',
      'pixel works'
    ]);
  });

  it('regression: true refusals stay negated', () => {
    expect(detectJobIntent("don't apply to these jobs")).not.toBe('apply');
    expect(detectJobIntent('do not apply to the jobs in my queue')).not.toBe('apply');
    expect(detectJobIntent('stop applying to jobs')).not.toBe('apply');
    expect(detectJobIntent("don't apply for me today")).not.toBe('apply');
  });

  it('regression: positive intents unchanged', () => {
    expect(detectJobIntent('apply to the queued jobs')).toBe('apply');
    expect(detectJobIntent('apply to the 3 best-fit jobs in my queue')).toBe('apply');
    expect(detectJobIntent('find me frontend jobs')).toBe('search');
    expect(detectJobIntent('jobs matching my resume')).toBe('match');
  });

  it('regression: #375 advice repros still reach the LLM (no job intent)', () => {
    expect(hasAdviceShape('give me a list of tips for staying organized during a job search')).toBe(true);
    expect(detectJobIntent('give me a list of tips for staying organized during a job search')).toBeNull();
    expect(hasAdviceShape('how do I prepare for interviews')).toBe(true);
    expect(detectJobIntent('how do I prepare for interviews')).toBeNull();
  });
});
