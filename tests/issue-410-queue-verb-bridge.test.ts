import { describe, it, expect } from 'vitest';
import {
  detectJobIntent,
  parseJobCount,
  parseJobScope,
  hasAdviceShape
} from '../src/main/intent-router';
import { matchDisplayedReference, selectDisplayedJobsForApply } from '../src/main/apply-bridge';

/**
 * Issue #410 (major): "queue all of them" / "queue them" / "queue all the
 * frontend jobs" / "apply to all of them" never routed to any pipeline —
 * detectJobIntent returned null, and the LLM kept SUGGESTING these phrasings
 * (an unkeepable action promise, the #406 class). The user was sent in a
 * circle: the assistant said "say queue them", the router dropped it, the
 * assistant apologized and suggested it again.
 *
 * Fix direction: these quantifier-reference phrasings must bridge the
 * DISPLAYED search results into a plan exactly like "apply to the best ones"
 * (#379/#382) — routing to the apply pipeline (the bridge approves + enqueues
 * the referenced/whole displayed set).
 */

describe('issue #410 — queue-verb quantifier references route to the apply bridge', () => {
  it.each([
    'queue all of them',
    'queue them',
    'queue them all',
    'queue all the frontend jobs',
    'queue all the junior roles',
    'queue the ones you like',
    'apply to all of them',
    'apply to them'
  ])('"%s" routes APPLY (the displayed-results bridge)', (msg) => {
    expect(detectJobIntent(msg)).toBe('apply');
  });

  it('negated queue phrasings still refuse ("don\'t queue them")', () => {
    expect(detectJobIntent("don't queue them")).toBeNull();
    expect(detectJobIntent('stop queueing them')).toBeNull();
  });

  it('queue MANAGEMENT still beats the queue bridge', () => {
    // Management verbs aimed at queue state must never become plan-building.
    expect(detectJobIntent('wipe the queue')).toBe('queue-clear');
    expect(detectJobIntent('clear my queue')).toBe('queue-clear');
    expect(detectJobIntent('remove the failed jobs')).toBe('queue-remove-failed');
    expect(detectJobIntent('stop the run')).toBe('queue-stop');
  });

  it('REGRESSION: "apply to the best ones" unchanged (#379)', () => {
    expect(detectJobIntent('apply to the best ones')).toBe('apply');
  });

  it('REGRESSION: noun-phrase "queue" is not an apply intent (#380)', () => {
    // "list the queued jobs" is a read-only manage turn, not a plan request.
    expect(detectJobIntent('list the queued jobs')).not.toBe('apply');
  });

  it('REGRESSION: #375 advice asks still never route to apply', () => {
    const msg = 'give me a list of tips for staying organized during a job search';
    expect(hasAdviceShape(msg)).toBe(true);
    expect(detectJobIntent(msg)).toBeNull();
  });

  it('REGRESSION: "find me frontend jobs" still plain search', () => {
    expect(detectJobIntent('find me frontend jobs')).toBe('search');
  });
});

describe('issue #410 — the bridge selects the whole displayed set for quantifier references', () => {
  const displayed = [
    { id: 'j1', title: 'Frontend Engineer', company: 'Acme Corp', url: 'https://acme.example/j1', fit: { score: 88 } },
    { id: 'j2', title: 'Frontend Developer', company: 'Pixel Works', url: 'https://pixel.example/j2', fit: { score: 72 } },
    { id: 'j3', title: 'Barista', company: 'Coffee Co', url: 'https://coffee.example/j3', fit: { score: 40 } }
  ];

  it('"queue all of them" references the WHOLE set (no specific-job scoping)', () => {
    const ref = matchDisplayedReference(displayed, 'queue all of them');
    expect(ref.referenced).toBe(false);
    expect(ref.unmatched).toBe(false);
    const selected = selectDisplayedJobsForApply(displayed, { message: 'queue all of them' });
    expect(selected.map((j) => j.id)).toEqual(['j1', 'j2', 'j3']);
  });

  it('"queue them" behaves identically', () => {
    const ref = matchDisplayedReference(displayed, 'queue them');
    expect(ref.referenced).toBe(false);
    expect(selectDisplayedJobsForApply(displayed, { message: 'queue them' })).toHaveLength(3);
  });

  it('"apply to all of them" behaves identically', () => {
    const ref = matchDisplayedReference(displayed, 'apply to all of them');
    expect(ref.referenced).toBe(false);
    expect(selectDisplayedJobsForApply(displayed, { message: 'apply to all of them' })).toHaveLength(3);
  });

  it('"queue all the frontend jobs" selects the whole displayed set (keyword is narrative, not a filter)', () => {
    const ref = matchDisplayedReference(displayed, 'queue all the frontend jobs');
    expect(ref.referenced).toBe(false);
    const selected = selectDisplayedJobsForApply(displayed, { message: 'queue all the frontend jobs' });
    // No scope machinery for ad-hoc adjectives — same semantics as "the best
    // ones": the displayed set IS the antecedent.
    expect(selected).toHaveLength(3);
  });

  it('an explicit count still scopes the bridged selection ("apply to the top 2 of them")', () => {
    expect(detectJobIntent('apply to the top 2 of them')).toBe('apply');
    expect(parseJobCount('apply to the top 2 of them')).toBe(2);
    const selected = selectDisplayedJobsForApply(displayed, {
      message: 'apply to the top 2 of them',
      count: parseJobCount('apply to the top 2 of them')
    });
    expect(selected.map((j) => j.id)).toEqual(['j1', 'j2']);
  });

  it('exclusion scoping still applies through the queue-verb bridge (#390/#397)', () => {
    const msg = 'queue all of them but not the barista role';
    const scope = parseJobScope(msg);
    expect(scope?.excludedTitles).toEqual(['barista']);
    const selected = selectDisplayedJobsForApply(displayed, { message: msg, scope });
    expect(selected.map((j) => j.id)).toEqual(['j1', 'j2']);
  });

  it('REGRESSION: #387 single-job scoping unchanged — "apply to that one" still picks the top fit', () => {
    const ref = matchDisplayedReference(displayed, 'apply to that one');
    expect(ref.referenced).toBe(true);
    expect(ref.matched.map((j) => j.id)).toEqual(['j1']);
  });
});
