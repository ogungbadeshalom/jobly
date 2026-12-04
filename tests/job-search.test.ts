import { describe, it, expect } from 'vitest';
import { isJobIntent, messageKeywords, deriveSearchKeywords } from '../src/main/job-search';

describe('isJobIntent', () => {
  it('detects explicit job requests', () => {
    expect(isJobIntent('find me software engineering roles')).toBe(true);
    expect(isJobIntent('search for jobs in Lagos')).toBe(true);
    expect(isJobIntent("I'm looking for a position as a designer")).toBe(true);
    expect(isJobIntent('show me openings near me')).toBe(true);
  });

  it('rejects ordinary chat messages', () => {
    expect(isJobIntent('hello there, how are you?')).toBe(false);
    expect(isJobIntent('what is a cover letter?')).toBe(false);
    expect(isJobIntent('my previous job was at Acme')).toBe(false);
    expect(isJobIntent('')).toBe(false);
  });
});

describe('messageKeywords', () => {
  it('extracts role phrases and drops stop words', () => {
    const kws = messageKeywords('find me software engineering roles');
    expect(kws).toContain('software engineering');
    expect(kws).not.toContain('the');
    expect(kws).not.toContain('find');
  });

  it('keeps individual meaningful tokens too', () => {
    const kws = messageKeywords('python developer jobs');
    expect(kws).toContain('python');
  });

  it('handles empty input', () => {
    expect(messageKeywords('')).toEqual([]);
  });
});

describe('deriveSearchKeywords', () => {
  it('merges message keywords with resume title and skills', () => {
    const kws = deriveSearchKeywords('find me roles', {
      title: 'Software Engineer',
      skills: ['TypeScript', 'React', 'PostgreSQL', 'Docker']
    });
    expect(kws).toContain('software engineer');
    expect(kws).toContain('typescript'); // only top 3 skills
    expect(kws).not.toContain('docker'); // 4th skill is cut
  });

  it('works without a resume', () => {
    const kws = deriveSearchKeywords('find me software engineering roles', null);
    expect(kws).toContain('software engineering');
  });

  it('deduplicates message vs resume keywords', () => {
    const kws = deriveSearchKeywords('react developer roles', {
      title: 'react developer',
      skills: []
    });
    expect(kws.filter((k) => k === 'react developer')).toHaveLength(1);
  });
});
