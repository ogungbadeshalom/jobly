// Issue #273 — resume-aware scoring calibration (user directive, mid-turn).
//
// Contract:
// 1. GENEROUS scores: a genuinely relevant job (title overlap + a couple of
//    skills) lands in the 60–85 band — not crushed below 50. ~60%+ reads as a
//    solid, encouraging match.
// 2. Seniority awareness: the job's seniority signals (senior/staff/principal/
//    lead/junior/intern) vs the resume's years-of-experience/title seniority
//    become a rank contribution and a reason line — additive, never a filter.
// 3. scoreJob stays pure (repo pattern: pure helpers in their own module) and
//    keeps the existing matchedKeywords/reasons shape.
import { describe, it, expect } from 'vitest';
import { scoreJob, rankJobs, seniorityBand, seniorityMatch } from '../src/jobpond/fit-score.js';

const RESUME = {
  title: 'Software Engineer',
  skills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL'],
  summary: 'Backend-focused engineer building services and APIs.',
  text: 'Software engineer with 5 years of experience building TypeScript services.'
};

const RELEVANT_JOB = {
  title: 'Senior Software Engineer',
  company: 'Acme',
  description: 'Build backend services with TypeScript, React and PostgreSQL.'
};

describe('#273 calibration — generous scores', () => {
  it('title + 2 skills on a normal resume scores at least 60 (never crushed)', () => {
    const { score } = scoreJob(RESUME, {
      title: 'Frontend Engineer',
      description: 'Build UIs with TypeScript and React.'
    });
    expect(score).toBeGreaterThanOrEqual(60);
  });

  it('a strongly relevant job (title match + most skills) lands in the 60-90 band', () => {
    const { score } = scoreJob(RESUME, RELEVANT_JOB);
    expect(score).toBeGreaterThanOrEqual(60);
    expect(score).toBeLessThanOrEqual(90);
  });

  it('score stays bounded 0-100 for any input', () => {
    const { score } = scoreJob(RESUME, { title: 'x', description: 'y' });
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(100);
  });

  it('relevant jobs still outrank unrelated ones (ordering is the point)', () => {
    const good = scoreJob(RESUME, RELEVANT_JOB).score;
    const bad = scoreJob(RESUME, {
      title: 'Barista',
      description: 'Make coffee and pastries.'
    }).score;
    expect(good).toBeGreaterThan(bad);
    expect(bad).toBeLessThan(50);
  });

  it('empty job text still scores 0, never NaN', () => {
    const { score } = scoreJob(RESUME, { title: '', description: '' });
    expect(score).toBe(0);
  });

  it('no resume still yields a defined 0-score fit (callers never branch on null)', () => {
    const r = scoreJob(null as never, RELEVANT_JOB);
    expect(r.score).toBe(0);
    expect(Array.isArray(r.matchedKeywords)).toBe(true);
  });
});

describe('#273 seniority awareness', () => {
  it('seniorityBand maps job titles to a band', () => {
    expect(seniorityBand('Senior Software Engineer')).toBe('senior');
    expect(seniorityBand('Staff Engineer')).toBe('senior');
    expect(seniorityBand('Principal Engineer')).toBe('senior');
    expect(seniorityBand('Lead Engineer')).toBe('senior');
    expect(seniorityBand('Junior Developer')).toBe('junior');
    expect(seniorityBand('Engineering Intern')).toBe('junior');
    expect(seniorityBand('Software Engineer')).toBe('mid');
    expect(seniorityBand('Head of Engineering')).toBe('lead');
  });

  it('seniorityMatch compares resume experience vs job band', () => {
    // 5 years + mid/senior title → 'senior' expectation: senior job matches.
    expect(seniorityMatch({ title: 'Software Engineer', text: '5 years of experience' }, { title: 'Senior Software Engineer' })).toBe('match');
    // 1 year of experience → junior expectation: senior job is a stretch.
    expect(seniorityMatch({ title: 'Software Engineer', text: '1 year of experience' }, { title: 'Senior Software Engineer' })).toBe('stretch');
    // 8 years → senior: junior job is a step down (still shown, never filtered).
    expect(seniorityMatch({ title: 'Software Engineer', text: '8 years of experience' }, { title: 'Junior Developer' })).toBe('step-down');
    // No signals → neutral.
    expect(seniorityMatch({ title: '', text: '' }, { title: 'Engineer' })).toBe('unknown');
  });

  it('seniority adds a reason line but never subtracts below the keyword floor', () => {
    const matched = scoreJob(RESUME, RELEVANT_JOB);
    expect(matched.reasons.some((r) => /seniority|level/i.test(r))).toBe(true);

    // A stretch job keeps its keyword score (seniority never FILTERS results).
    const stretch = scoreJob({ ...RESUME, text: '1 year of experience' }, RELEVANT_JOB);
    expect(stretch.score).toBeGreaterThanOrEqual(60);
  });
});

describe('#273 rankJobs calibration', () => {
  it('ranks relevant first and attaches calibrated fits', () => {
    const ranked = rankJobs(RESUME, [
      { id: 'b', title: 'Barista', description: 'Coffee.' },
      { id: 'g', title: RELEVANT_JOB.title, description: RELEVANT_JOB.description }
    ]);
    expect(ranked[0].id).toBe('g');
    expect(ranked[0].fit!.score).toBeGreaterThanOrEqual(60);
    expect(ranked[1].fit!.score).toBeLessThan(50);
  });
});
