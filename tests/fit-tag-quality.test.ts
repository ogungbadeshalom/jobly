// Issue #112 defect 6: "WHY IT FITS" tags were weak — single stopwords like
// "in", and generic words like "skills" / "daily" showed as fit reasons.
// scoreJob must filter matched keywords to meaningful tokens only.
import { describe, it, expect } from 'vitest';
import { scoreJob, isTagWorthyKeyword } from '../src/jobpond/fit-score.js';

const RESUME = {
  title: 'Software Engineer',
  skills: ['TypeScript', 'React', 'Node.js'],
  text: ''
};

describe('fit tag quality (issue #112 defect 6)', () => {
  // the qa-06 examples as fixtures
  it.each(['in', 'daily', 'skills', 'and', 'the', 'a', 'of', 'with'])(
    'rejects bare stopword/generic token %j as a tag',
    (token) => {
      expect(isTagWorthyKeyword(token)).toBe(false);
    }
  );

  it.each(['typescript', 'react', 'node.js', 'analytics', 'dashboard'])(
    'accepts meaningful token %j as a tag',
    (token) => {
      expect(isTagWorthyKeyword(token)).toBe(true);
    }
  );

  it('excludes weak tokens from matchedKeywords for a job full of filler', () => {
    const job = {
      title: 'Skills Manager',
      description:
        'Daily work in the office. Skills and the ability to work in teams. TypeScript and React a plus.'
    };
    const { matchedKeywords } = scoreJob(RESUME, job);
    for (const k of matchedKeywords) {
      expect(isTagWorthyKeyword(k)).toBe(true);
    }
    expect(matchedKeywords).toContain('typescript');
    expect(matchedKeywords).not.toContain('in');
    expect(matchedKeywords).not.toContain('skills');
    expect(matchedKeywords).not.toContain('daily');
  });

  it('still scores with weak tokens present — matching itself is unaffected', () => {
    const job = { title: 'Engineer', description: 'TypeScript' };
    const { score, matchedKeywords } = scoreJob(RESUME, job);
    expect(score).toBeGreaterThan(0);
    expect(matchedKeywords).toContain('typescript');
  });
});
