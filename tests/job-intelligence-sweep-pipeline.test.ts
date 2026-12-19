// Issue #273 — the sweep pipeline: fetch fresh (keyword-less, days-bounded),
// score against the resume, diff against seen, return presentation-only
// result. index.ts wires deps; this module is pure enough to test directly.
import { describe, it, expect } from 'vitest';
import { runFreshMatchSweep } from '../src/main/fresh-sweep-pipeline';

const RESUME = { title: 'Software Engineer', skills: ['TypeScript', 'React'], summary: '', text: '' };

const job = (id: string, title: string) => ({
  id,
  title,
  company: 'Acme',
  location: 'Remote',
  url: `https://ats.example/${id}`,
  source: 'greenhouse',
  description: 'TypeScript work.',
  fit_score: null
});

function fakeFetch(bodies: { fresh?: unknown[] }) {
  const calls: string[] = [];
  const impl = ((url: string) => {
    calls.push(url);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ jobs: bodies.fresh ?? [] }) });
  }) as unknown as typeof fetch;
  (impl as unknown as { calls: string[] }).calls = calls;
  return impl;
}

describe('#273 runFreshMatchSweep', () => {
  it('fetches /pool/fresh (never /pool/search — no keywords in a sweep) and scores jobs locally', async () => {
    const fetchImpl = fakeFetch({ fresh: [job('a', 'Senior Software Engineer'), job('b', 'Barista')] });
    const r = await runFreshMatchSweep({
      baseUrl: 'http://vps.test:3120',
      resume: RESUME,
      seenIds: [],
      fetchImpl
    });
    const calls = (fetchImpl as unknown as { calls: string[] }).calls;
    expect(calls.some((u) => u.includes('/pool/fresh'))).toBe(true);
    expect(calls.some((u) => u.includes('/pool/search'))).toBe(false);
    expect(r.jobs).toHaveLength(2);
    expect((r.jobs[0] as { fit?: { score: number } }).fit!.score).toBeGreaterThanOrEqual(0);
  });

  it('returns only never-seen jobs and reports how many were skipped', async () => {
    const fetchImpl = fakeFetch({ fresh: [job('a', 'New'), job('b', 'Old'), job('c', 'Older')] });
    const r = await runFreshMatchSweep({
      baseUrl: 'http://vps.test:3120',
      resume: RESUME,
      seenIds: ['https://ats.example/b', 'https://ats.example/c'],
      fetchImpl
    });
    expect(r.jobs.map((j) => (j as { id: string }).id)).toEqual(['https://ats.example/a']);
    expect(r.seenSkipped).toBe(2);
  });

  it('sorts fresh jobs best-fit first (calibrated scores)', async () => {
    const fetchImpl = fakeFetch({
      fresh: [job('weak', 'Barista'), job('strong', 'Senior Software Engineer TypeScript React')]
    });
    const r = await runFreshMatchSweep({ baseUrl: 'http://vps.test:3120', resume: RESUME, seenIds: [], fetchImpl });
    expect((r.jobs[0] as { id: string }).id).toBe('https://ats.example/strong');
  });

  it('no resume → noResume result, no network scoring claims', async () => {
    const fetchImpl = fakeFetch({ fresh: [job('a', 'Engineer')] });
    const r = await runFreshMatchSweep({ baseUrl: 'http://vps.test:3120', resume: null, seenIds: [], fetchImpl });
    expect(r.noResume).toBe(true);
    expect(r.jobs).toHaveLength(1);
  });

  it('fetch failure → error result (never a silent empty)', async () => {
    const fetchImpl = (() => Promise.reject(new Error('feed unreachable'))) as unknown as typeof fetch;
    const r = await runFreshMatchSweep({ baseUrl: 'http://vps.test:3120', resume: RESUME, seenIds: [], fetchImpl });
    expect(r.error).toMatch(/unreachable/);
  });
});
