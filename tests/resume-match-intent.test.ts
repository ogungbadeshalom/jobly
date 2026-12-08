import { describe, it, expect } from 'vitest';
import { detectJobIntent } from '../src/main/intent-router';
import { resumeStudyNarration } from '../src/main/job-search';

/**
 * Bug 2: "find me roles that match my resume" must be a resume-MATCH intent:
 * (a) narrate a resume study in chat, (b) search JobPond scored against the
 * resume, (c) no apply flow. Plain searches unchanged.
 */

describe('resume-match intent routing', () => {
  it('routes resume-match phrasings to match, not plain search', () => {
    expect(detectJobIntent('find me roles that match my resume')).toBe('match');
    expect(detectJobIntent('jobs matching my CV')).toBe('match');
    expect(detectJobIntent('find jobs based on my resume')).toBe('match');
  });

  it('plain searches stay search', () => {
    expect(detectJobIntent('find me remote TypeScript roles')).toBe('search');
    expect(detectJobIntent('any openings?')).toBe('search');
  });
});

describe('resumeStudyNarration', () => {
  it('narrates title, skills and seniority from the parsed resume', () => {
    const line = resumeStudyNarration({
      title: 'Senior Software Engineer',
      skills: ['TypeScript', 'React', 'Node.js'],
      summary: '8 years building web apps'
    });
    expect(line).toContain('Studying your resume');
    expect(line).toContain('Senior Software Engineer');
    expect(line).toContain('TypeScript');
  });

  it('handles a resume with no title/skills gracefully', () => {
    const line = resumeStudyNarration({ skills: [] });
    expect(line).toContain('Studying your resume');
  });

  it('returns null when there is no resume to study', () => {
    expect(resumeStudyNarration(null)).toBeNull();
  });
});
