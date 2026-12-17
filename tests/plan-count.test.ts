import { describe, it, expect } from 'vitest';
import { parseJobCount } from '../src/main/intent-router';
import { buildPlanCard } from '../src/main/apply-plan';

// Defect 1 (v0.4.0): "Apply to the 3 best-fit jobs in my queue" planned ALL
// queued rows. The fix: parse the explicit count and plan top-N by fit score
// (buildPlanCard's source rows arrive fit-ranked from applyStore.queued()).

const rows = [
  { job_id: 'j1', title: 'Senior Engineer', company: 'Acme Corp', fit_score: 92, state: 'queued', excluded: 0 },
  { job_id: 'j2', title: 'Frontend Engineer', company: 'Globex', fit_score: 88, state: 'queued', excluded: 0 },
  { job_id: 'j3', title: 'Full-stack', company: 'Initech', fit_score: 70, state: 'queued', excluded: 0 },
  { job_id: 'j4', title: 'Backend', company: 'Umbrella', fit_score: null, state: 'queued', excluded: 0 }
];

describe('parseJobCount', () => {
  it('parses numerals before the job noun', () => {
    expect(parseJobCount('Apply to the 3 best-fit jobs in my queue')).toBe(3);
    expect(parseJobCount('apply to 5 roles for me')).toBe(5);
  });

  it('parses numerals after "top"', () => {
    expect(parseJobCount('apply to my top 4 openings')).toBe(4);
  });

  it('parses word numbers (nice-to-have)', () => {
    expect(parseJobCount('apply to the three best ones')).toBe(3);
    expect(parseJobCount('apply to two jobs')).toBe(2);
  });

  it('returns null when no explicit count is present', () => {
    expect(parseJobCount('apply to the best-fit jobs in my queue')).toBeNull();
    expect(parseJobCount('apply to jobs for me')).toBeNull();
  });

  it('does NOT count numbers that are not adjacent to a job noun', () => {
    expect(parseJobCount('apply to jobs posted in the last 3 days')).toBeNull();
    expect(parseJobCount('apply to jobs at these 5 companies')).toBeNull();
  });

  it('tolerates garbage input', () => {
    expect(parseJobCount(null as unknown as string)).toBeNull();
    expect(parseJobCount('')).toBeNull();
  });
});

describe('buildPlanCard count limiting', () => {
  it('limits the plan to top-N by fit score, highest first', () => {
    const plan = buildPlanCard(rows, 'guided', { count: 3 });
    expect(plan.jobs).toHaveLength(3);
    expect(plan.jobs.map((j) => j.jobId)).toEqual(['j1', 'j2', 'j3']);
    expect(plan.title).toMatch(/Apply to 3 best-fit jobs/i);
  });

  it('no count = all queued rows', () => {
    const plan = buildPlanCard(rows, 'guided');
    expect(plan.jobs).toHaveLength(4);
  });

  it('a count larger than the queue plans everything', () => {
    const plan = buildPlanCard(rows, 'guided', { count: 99 });
    expect(plan.jobs).toHaveLength(4);
  });

  it('count 0 or null plans everything (never an empty plan from bad input)', () => {
    expect(buildPlanCard(rows, 'guided', { count: 0 }).jobs).toHaveLength(4);
    expect(buildPlanCard(rows, 'guided', { count: null }).jobs).toHaveLength(4);
  });
});
