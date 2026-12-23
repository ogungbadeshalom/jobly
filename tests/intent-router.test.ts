import { describe, it, expect } from 'vitest';
import { detectJobIntent } from '../src/main/intent-router';
import { SYSTEM_PROMPT } from '../src/main/system-prompt';

describe('detectJobIntent — positives', () => {
  it('routes "find me SE roles" to search', () => {
    expect(detectJobIntent('find me software engineering roles')).toBe('search');
  });

  it('routes "apply to jobs for me" to apply', () => {
    expect(detectJobIntent('apply to jobs for me')).toBe('apply');
  });

  it('routes "jobs matching my resume" to match', () => {
    expect(detectJobIntent('jobs matching my resume')).toBe('match');
  });

  it('routes "any openings?" to search', () => {
    expect(detectJobIntent('any openings?')).toBe('search');
  });

  it('routes "hiring for designers?" to search', () => {
    expect(detectJobIntent('hiring for designers?')).toBe('search');
  });

  it('routes "who is hiring right now" to search', () => {
    expect(detectJobIntent('who is hiring right now')).toBe('search');
  });

  it('routes "search for remote jobs" to search', () => {
    expect(detectJobIntent('search for remote jobs')).toBe('search');
  });

  it('routes "fill the application for me" to apply', () => {
    expect(detectJobIntent('fill the application for the Acme role')).toBe('apply');
  });

  it('routes "show me positions near Lagos" to search', () => {
    expect(detectJobIntent('show me positions near Lagos')).toBe('search');
  });

  it('routes "roles matched against the resume" to match', () => {
    expect(detectJobIntent('show roles matched against my resume')).toBe('match');
  });

  it('routes "find me roles that match my resume" to match (bug 2)', () => {
    expect(detectJobIntent('find me roles that match my resume')).toBe('match');
  });

  it('routes "jobs matching my CV" to match', () => {
    expect(detectJobIntent('jobs matching my CV')).toBe('match');
  });

  it('routes "based on my resume" to match', () => {
    expect(detectJobIntent('find jobs based on my resume')).toBe('match');
  });

  it('routes "roles suitable for my resume" to match', () => {
    expect(detectJobIntent('find me roles suitable for my resume')).toBe('match');
  });

  it('does NOT downgrade resume-match phrasings to plain search', () => {
    for (const m of [
      'roles that match my resume',
      'jobs matching my CV',
      'positions based on my resume',
      'find jobs suited to my resume',
      'what roles fit my resume'
    ]) {
      expect(detectJobIntent(m)).toBe('match');
    }
  });
});

describe('detectJobIntent — negatives', () => {
  it('does not route "hello"', () => {
    expect(detectJobIntent('hello')).toBeNull();
  });

  it('does not route "what is jobly"', () => {
    expect(detectJobIntent('what is jobly')).toBeNull();
  });

  it('does NOT route "how do I write a cover letter" (advice, not a search)', () => {
    expect(detectJobIntent('how do I write a cover letter')).toBeNull();
  });

  it('does not route past-tense job mentions', () => {
    expect(detectJobIntent('my previous job was at Acme')).toBeNull();
  });

  it('does not route empty or non-string input', () => {
    expect(detectJobIntent('')).toBeNull();
    expect(detectJobIntent(null as unknown as string)).toBeNull();
  });
});

describe('system prompt hardening', () => {
  it('declares jobly identity and tools', () => {
    expect(SYSTEM_PROMPT).toContain('You are jobly, a desktop job-application agent');
    expect(SYSTEM_PROMPT).toContain('JobPond');
  });

  it('forbids action promises and external job boards (issue #406)', () => {
    // Issue #406: the old prompt said "You have tools … USE THE TOOLS", which
    // made the chat model promise searches it cannot run ("I'll search the
    // job feeds now"). The model has NO tools — the deterministic pipeline
    // does the actions — so the prompt must forbid action promises and teach
    // routing instead.
    expect(SYSTEM_PROMPT).toContain('NO-ACTION-PROMISES RULE');
    expect(SYSTEM_PROMPT.toLowerCase()).toContain('never suggest external job boards');
    expect(SYSTEM_PROMPT).not.toContain('USE THE TOOLS');
  });

  it('contains 3 few-shot examples (user/assistant pairs)', () => {
    expect((SYSTEM_PROMPT.match(/user: /g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((SYSTEM_PROMPT.match(/assistant: /g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});
