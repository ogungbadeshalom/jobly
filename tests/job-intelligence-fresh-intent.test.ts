// Issue #273 — "find me new matches" routes to the fresh-match pipeline,
// never to plain search (which auto-enqueues via the panel) and never to
// apply. Follows the PR #270/#265 intent-router pattern: new intent checked
// BEFORE the broad search patterns.
import { describe, it, expect } from 'vitest';
import { detectJobIntent } from '../src/main/intent-router';
import { isJobIntent } from '../src/main/job-search';
import { freshMatchNarration } from '../src/main/chat';

describe('#273 fresh-match intent routing', () => {
  it.each([
    'find me new matches',
    'any new matches for me?',
    'find new jobs',
    'find me new roles',
    'check for new jobs',
    "what's new for me",
    'any fresh openings?',
    'new matches since last time?'
  ])('routes %j to fresh', (text) => {
    expect(detectJobIntent(text)).toBe('fresh');
  });

  it('does not hijack ordinary searches (they stay search)', () => {
    expect(detectJobIntent('find me software engineering roles')).toBe('search');
    expect(detectJobIntent('find remote TypeScript roles')).toBe('search');
    expect(detectJobIntent('search for jobs in Lagos')).toBe('search');
  });

  it('does not hijack resume-match phrasings (they stay match)', () => {
    expect(detectJobIntent('jobs matching my resume')).toBe('match');
    expect(detectJobIntent('find roles that match my CV')).toBe('match');
  });

  it('does not hijack apply phrasings', () => {
    expect(detectJobIntent('apply to the best-fit jobs in my queue')).toBe('apply');
  });

  it('isJobIntent (legacy boolean) recognizes fresh asks so the pipeline fires', () => {
    expect(isJobIntent('find me new matches')).toBe(true);
    expect(isJobIntent('any new jobs for me?')).toBe(true);
  });

  it('management verbs still beat the fresh patterns (guard order)', () => {
    expect(detectJobIntent('clear all new jobs from the queue')).not.toBe('fresh');
  });
});

describe('#273 freshMatchNarration (act-or-ask)', () => {
  it('presents fresh jobs and asks — never claims anything was queued', () => {
    const text = freshMatchNarration({
      jobs: [
        { title: 'Senior Software Engineer', fit: { score: 82 } },
        { title: 'Frontend Engineer', fit: { score: 71 } }
      ],
      seenSkipped: 5
    });
    expect(text).toContain('2 new');
    expect(text).toContain('5 already seen');
    expect(text).toMatch(/\?$/);
    // No FALSE claims: must not say "I queued/I started applying" — a negated
    // "nothing was queued" is exactly the honest copy we want.
    expect(text).not.toMatch(/\bi('|’)?(have|'ve)?\s*(queued|started)\b/i);
    expect(text).not.toMatch(/\bnow applying\b/i);
    expect(text).toContain('nothing was queued');
  });

  it('no fresh jobs → honest report + question', () => {
    const text = freshMatchNarration({ jobs: [], seenSkipped: 3 });
    expect(text).toMatch(/no new|nothing new/i);
    expect(text).toMatch(/\?$/);
  });

  it('error case → retryable narration ending in a question', () => {
    const text = freshMatchNarration({ jobs: [], seenSkipped: 0, error: 'feed unreachable' });
    expect(text).toContain('feed unreachable');
    expect(text).toMatch(/\?$/);
  });

  it('no resume → prompts to upload, never searches blindly', () => {
    const text = freshMatchNarration({ jobs: [], seenSkipped: 0, noResume: true });
    expect(text).toMatch(/resume/i);
    expect(text).toMatch(/\?$/);
  });
});
