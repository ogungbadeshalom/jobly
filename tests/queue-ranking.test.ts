import { describe, it, expect } from 'vitest';
import {
  preFilter,
  heuristicScore,
  scoreQueue,
  scoreQueueAsync,
  rankForRun,
  type RankableJob,
  type RankProfile
} from '../src/main/queue-ranking';

/**
 * Issue #155 — queue ranking by fit. Deterministic-first: hard mismatches
 * drop/sink BEFORE any scoring; scoring itself is a pure keyword-overlap
 * heuristic with an injectable model scorer seam (People-Search-Job-Ranker
 * cross-encoder). No network, no vision, never fails the run.
 */

const PROFILE: RankProfile = {
  title: 'Senior Frontend Engineer',
  skills: ['react', 'typescript', 'javascript', 'css', 'graphql'],
  summary: 'Frontend engineer building design systems and dashboards. Remote US.',
  locationMode: 'remote'
};

const job = (over: Partial<RankableJob>): RankableJob => ({
  id: 'j',
  title: 'Frontend Engineer',
  company: 'Acme',
  description: 'React TypeScript GraphQL dashboards',
  location: 'Remote',
  ...over
});

describe('deterministic pre-filter (before any scoring)', () => {
  it('passes a normal matching job', () => {
    expect(preFilter(job({}), PROFILE)).toBe('pass');
  });

  it('drops a hard location-mode conflict (onsite-only profile vs distant city)', () => {
    const p: RankProfile = { ...PROFILE, locationMode: 'onsite', location: 'Chicago, IL' };
    expect(preFilter(job({ location: 'Tokyo, Japan' }), p)).toBe('drop');
  });

  it('does not drop remote jobs regardless of profile mode', () => {
    const p: RankProfile = { ...PROFILE, locationMode: 'onsite', location: 'Chicago, IL' };
    expect(preFilter(job({ location: 'Remote (US)' }), p)).toBe('pass');
  });

  it('sinks a seniority way-off job (junior vs senior profile)', () => {
    expect(preFilter(job({ title: 'Junior Frontend Developer' }), PROFILE)).toBe('sink');
  });

  it('sinks a principal-level ask for a junior profile', () => {
    const p: RankProfile = { ...PROFILE, title: 'Junior Frontend Developer' };
    expect(preFilter(job({ title: 'Principal Engineer' }), p)).toBe('sink');
  });

  it('does NOT sink when either title has no explicit level (ambiguous)', () => {
    const p: RankProfile = { ...PROFILE, title: 'Frontend Developer' };
    expect(preFilter(job({ title: 'Principal Engineer' }), p)).toBe('pass');
  });

  it('sinks zero-overlap titles/skills', () => {
    expect(
      preFilter(
        job({ title: 'Dentist', description: 'dental clinic patient care' }),
        PROFILE
      )
    ).toBe('sink');
  });

  it('never drops/sinks when there is not enough signal', () => {
    expect(preFilter(job({ title: '', description: '', location: '' }), { skills: [] })).toBe('pass');
  });
});

describe('heuristic keyword-overlap score', () => {
  it('scores 0-100 and ranks a matching job above an unrelated one', () => {
    const good = heuristicScore(job({}), PROFILE);
    const bad = heuristicScore(
      job({ title: 'Accountant', description: 'ledger tax bookkeeping CPA' }),
      PROFILE
    );
    expect(good).toBeGreaterThanOrEqual(0);
    expect(good).toBeLessThanOrEqual(100);
    expect(good).toBeGreaterThan(bad);
  });

  it('gives a title-hit bonus', () => {
    const withTitle = heuristicScore(
      job({ title: 'Senior Frontend Engineer (React)' }),
      PROFILE
    );
    const noTitle = heuristicScore(job({ title: 'Web Developer' }), PROFILE);
    expect(withTitle).toBeGreaterThan(noTitle);
  });

  it('returns 0 without profile signal, never throws', () => {
    expect(heuristicScore(job({}), { skills: [] })).toBe(0);
    expect(heuristicScore(job({ title: '' }), null as unknown as RankProfile)).toBe(0);
  });
});

describe('scoreQueue — sort + gate', () => {
  it('sorts best-fit first', () => {
    const jobs = [
      job({ id: 'bad', title: 'Accountant', description: 'ledger tax CPA' }),
      job({ id: 'good', title: 'Senior Frontend Engineer', description: 'react typescript graphql design systems' }),
      job({ id: 'mid', title: 'Web Developer', description: 'javascript css' })
    ];
    const ranked = scoreQueue(jobs, PROFILE);
    expect(ranked[0].id).toBe('good');
    expect(ranked[ranked.length - 1].id).toBe('bad');
    expect(ranked.every((r) => r.fitPercent >= 0 && r.fitPercent <= 100)).toBe(true);
  });

  it('excludes hard-mismatch (drop) jobs entirely', () => {
    const jobs = [
      job({ id: 'tokyo', title: 'Frontend Engineer', location: 'Tokyo, Japan' })
    ];
    const p: RankProfile = { ...PROFILE, locationMode: 'onsite', location: 'Chicago, IL' };
    expect(scoreQueue(jobs, p)).toHaveLength(0);
  });

  it('sinks (keeps but orders last) seniority-off jobs', () => {
    const jobs = [
      job({ id: 'jr', title: 'Junior Developer', description: 'learning react' }),
      job({ id: 'sr', title: 'Senior Frontend Engineer', description: 'react typescript' })
    ];
    const ranked = scoreQueue(jobs, PROFILE);
    expect(ranked.map((r) => r.id)).toEqual(['sr', 'jr']);
    expect(ranked[1].sunk).toBe(true);
  });

  it('uses the injected model scorer when available and falls back without one', async () => {
    const jobs = [job({ id: 'a' }), job({ id: 'b', title: 'Accountant' })];
    const model = await scoreQueueAsync(jobs, PROFILE, {
      modelScorer: () => Promise.resolve(88)
    });
    expect(model.map((r) => r.fitPercent)).toEqual([88, 88]);

    // model returns null (unavailable) → heuristic used, run never fails
    const fallback = await Promise.all(
      scoreQueue(jobs, PROFILE, { modelScorer: () => Promise.resolve(null) }).map(
        async (r) => r.fitPercent
      )
    );
    expect(fallback.length).toBe(2);
  });

  it('falls back to the heuristic when the model scorer throws', async () => {
    const jobs = [job({ id: 'a', title: 'Senior Frontend Engineer', description: 'react typescript' })];
    const ranked = await Promise.all(
      scoreQueue(jobs, PROFILE, {
        modelScorer: () => Promise.reject(new Error('model offline'))
      })
    );
    expect(ranked[0].fitPercent).toBeGreaterThan(0);
  });
});

describe('rankForRun — pinned first, then best-fit (the run order)', () => {
  it('runs pinned jobs before better-scoring unpinned ones', async () => {
    const jobs = [
      job({ id: 'low', title: 'Accountant', description: 'tax ledger' }),
      job({ id: 'high', title: 'Senior Frontend Engineer', description: 'react typescript graphql' })
    ];
    const order = await rankForRun(jobs, PROFILE, new Set(['low']));
    expect(order.map((r) => r.id)).toEqual(['low', 'high']);
  });
});
