// Issue #112 defect 1: search takes minutes with zero feedback — staged,
// streamed progress. fetchFreshJobsBySource fetches one source at a time and
// reports progress after each, so the UI can show "checking adp… 30 jobs"
// instead of silence.
import { describe, it, expect } from 'vitest';
import { fetchFreshJobsBySource } from '../src/jobpond/client.js';

type FetchLike = (url: string) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>;

function fakeFetch(responses: Record<string, { jobs: Array<Record<string, string>> }>): FetchLike {
  const calls: string[] = [];
  const impl: FetchLike = (url) => {
    calls.push(url);
    const source = new URL(url).searchParams.get('source');
    const body = responses[source ?? '*'] ?? { jobs: [] };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  };
  (impl as unknown as { calls: string[] }).calls = calls;
  return impl;
}


const job = (i: number, url: string) => ({
  title: `Engineer ${i}`,
  company: 'Acme',
  location: 'Remote',
  url,
  source: 'greenhouse',
  description: ''
});

describe('fetchFreshJobsBySource streams staged progress', () => {
  it('reports each source in order with the running job count', async () => {
    const fetchImpl = fakeFetch({
      'greenhouse:a': { jobs: [job(1, 'https://g/1'), job(2, 'https://g/2')] },
      'stapply:adp': { jobs: [job(3, 'https://a/1')] }
    });
    const progress: Array<[string | null, number]> = [];
    const jobs = await fetchFreshJobsBySource(
      'http://vps.test:3120',
      ['greenhouse:a', 'stapply:adp'],
      { limit: 50 },
      (source, countSoFar) => progress.push([source, countSoFar]),
      fetchImpl as unknown as typeof fetch
    );
    expect(jobs).toHaveLength(3);
    expect(progress).toEqual([
      ['greenhouse:a', 2],
      ['stapply:adp', 3]
    ]);
    // each source was requested individually
    const calls = (fetchImpl as unknown as { calls: string[] }).calls;
    expect(calls.filter((u) => u.includes('/pool/fresh')).length).toBe(2);
  });

  it('keeps going when one source fails and reports progress for the rest', async () => {
    const fetchImpl: FetchLike = (url) => {
      const src = new URL(url).searchParams.get('source');
      if (src === 'stapply:workday') {
        return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ jobs: [job(1, 'https://g/1')] })
      });
    };
    const progress: Array<[string | null, number]> = [];
    const jobs = await fetchFreshJobsBySource(
      'http://vps.test:3120',
      ['stapply:workday', 'greenhouse:a'],
      {},
      (source, countSoFar) => progress.push([source, countSoFar]),
      fetchImpl as unknown as typeof fetch
    );
    expect(jobs).toHaveLength(1);
    // the failed source still reports (with its 0) so the user sees it was tried
    expect(progress).toEqual([
      ['stapply:workday', 0],
      ['greenhouse:a', 1]
    ]);
  });

  it('falls back to a single unfiltered fetch when no sources given (progress reported once)', async () => {
    const fetchImpl = fakeFetch({ '*': { jobs: [job(1, 'https://g/1')] } });
    const progress: Array<[string | null, number]> = [];
    const jobs = await fetchFreshJobsBySource(
      'http://vps.test:3120',
      [],
      {},
      (source, countSoFar) => progress.push([source, countSoFar]),
      fetchImpl as unknown as typeof fetch
    );
    expect(jobs).toHaveLength(1);
    expect(progress).toEqual([[null, 1]]);
  });
});
