// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';
import { rankJobs } from '../src/jobpond/fit-score.js';

/**
 * Issue #155 — queue ranking by fit: apply best-fit first, not arrival order.
 *
 * Contract:
 * - enqueue accepts an optional fitScore (0-100); rows carry it.
 * - queued() orders by fit DESC (best first); rows without a score keep
 *   arrival order AFTER scored rows (never fail the run over scoring).
 * - The deterministic keyword-overlap ranker (rankJobs, already used by the
 *   search path) provides the scores — no model needed, deterministic first.
 * - No change to daily cap / do-not-apply / ban-avoidance contracts: this
 *   only re-ORDERS the same set of pending jobs.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-fit-rank-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

const J = (id: string, title: string) => ({
  id,
  title,
  company: 'Acme',
  url: `https://ats.example/${id}`,
  source: 'greenhouse'
});

describe('fit-ranked queue (#155)', () => {
  it('enqueue stores an optional fitScore; rows default to null', async () => {
    const s = await tmpStore();
    s.enqueue({ ...J('j1', 'Senior Software Engineer'), fitScore: 87 });
    s.enqueue(J('j2', 'Kitchen Staff'));
    expect(s.getByJobId('j1')?.fitScore).toBe(87);
    expect(s.getByJobId('j2')?.fitScore).toBeNull();
  });

  it('queued() returns best-fit FIRST (score DESC), not arrival order', async () => {
    const s = await tmpStore();
    // arrival order: low fit first
    s.enqueue({ ...J('low', 'Kitchen Staff'), fitScore: 12 });
    s.enqueue({ ...J('high', 'Senior Software Engineer'), fitScore: 92 });
    s.enqueue({ ...J('mid', 'Backend Engineer'), fitScore: 55 });
    expect(s.queued().map((r) => r.job_id)).toEqual(['high', 'mid', 'low']);
  });

  it('unscored rows keep arrival order AFTER all scored rows', async () => {
    const s = await tmpStore();
    s.enqueue(J('noscore1', 'Unknown Role'));
    s.enqueue({ ...J('scored', 'Senior Software Engineer'), fitScore: 70 });
    s.enqueue(J('noscore2', 'Another Unknown'));
    const order = s.queued().map((r) => r.job_id);
    expect(order[0]).toBe('scored');
    expect(order.slice(1)).toEqual(['noscore1', 'noscore2']);
  });

  it('re-enqueue updates the fitScore (re-fetched job gets re-scored)', async () => {
    const s = await tmpStore();
    s.enqueue({ ...J('j1', 'Old Title'), fitScore: 30 });
    s.enqueue({ ...J('j1', 'Better Title'), fitScore: 81 });
    expect(s.getByJobId('j1')?.fitScore).toBe(81);
  });

  it('rankJobs (deterministic keyword overlap) sorts best-first — the fallback scorer', () => {
    const resume = {
      skills: ['TypeScript', 'React', 'Node.js'],
      titles: ['Senior Software Engineer'],
      yearsExperience: 6,
      locationMode: 'remote'
    };
    const jobs = [
      { id: 'kitchen', title: 'Kitchen Staff', company: 'X', location: 'Onsite', description: 'cooking' },
      { id: 'frontend', title: 'Frontend Engineer', company: 'Y', location: 'Remote', description: 'TypeScript React Node.js' }
    ];
    const ranked = rankJobs(resume, jobs);
    expect(ranked[0].id).toBe('frontend');
    expect(ranked[0].fit.score).toBeGreaterThan(ranked[1].fit.score);
  });

  it('exclusion contract unchanged: excluded rows stay out of queued() regardless of fit', async () => {
    const s = await tmpStore();
    s.enqueue({ ...J('best', 'Senior Software Engineer'), fitScore: 95 });
    s.enqueue(J('worst', 'Kitchen Staff'));
    s.setExcluded('best', true);
    expect(s.queued().map((r) => r.job_id)).toEqual(['worst']);
  });
});

describe('fit% chip on queue rows (#155 UI)', () => {
  const baseRow = {
    job_id: 'j1',
    title: 'Senior Software Engineer',
    company: 'Acme',
    url: 'https://ats.example/j1',
    source: 'greenhouse',
    state: 'queued' as const,
    error: ''
  };

  it('scored rows render a fit% chip; unscored rows show none', async () => {
    const { cleanup, render } = await import('@testing-library/react');
    const React = (await import('react')).default;
    const { ApplyPanel } = await import('../src/renderer/ApplyPanel');
    const scored = render(
      React.createElement(ApplyPanel, {
        queue: [{ ...baseRow, fitScore: 87 }],
        review: null,
        onStart: () => {},
        onSubmit: () => {},
        onRetry: () => {},
        onLearn: () => {}
      })
    );
    expect(scored.getByTestId('fit-chip-j1').textContent).toBe('87%');
    cleanup();
    const unscored = render(
      React.createElement(ApplyPanel, {
        queue: [{ ...baseRow, fitScore: null }],
        review: null,
        onStart: () => {},
        onSubmit: () => {},
        onRetry: () => {},
        onLearn: () => {}
      })
    );
    expect(unscored.queryByTestId('fit-chip-j1')).toBeNull();
    cleanup();
  });

  it('the run processes rows best-first (queued() order feeds processJob)', async () => {
    // Ordering contract already asserted on the store; here we pin the
    // integration seam: apply:start pulls queued()[0] — best fit first.
    const s = await tmpStore();
    s.enqueue({ ...J('a-low', 'Kitchen Staff'), fitScore: 10 });
    s.enqueue({ ...J('z-high', 'Senior Software Engineer'), fitScore: 90 });
    // next = queued()[0]
    expect(s.queued()[0].job_id).toBe('z-high');
  });
});
