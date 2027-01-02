import { describe, it, expect } from 'vitest';
import { fetchFreshJobs, searchJobs } from '../src/jobpond/client.js';
import { runJobPondSearch } from '../src/jobpond/search-route.js';
import { runFreshMatchSweep } from '../src/main/fresh-sweep-pipeline';

/**
 * Issue #558 slice 1 — THE FEED SWITCH.
 *
 * The pond moved to https://jobpond-jobly.pitchr.com.ng (HTTPS only, no
 * plaintext :3120 fallback). Contract of this feed:
 *   - STRICTNESS: asking for 50 and receiving 25-35 rows is CORRECT — the
 *     strict feed filters server-side; the client must neither error nor
 *     re-request in a loop.
 *   - STALE: a response carrying `stale:true` + `cached_age_s` served a cached
 *     snapshot during an outage. The client must SURFACE it (page-level extra
 *     props, same pattern as quarantined/contract_version) so the UI can show
 *     a "stale feed" badge — stale results are never presented as live.
 */

const ROW = {
  title: 'Acme: Dev',
  company: '',
  location: 'Remote (US)',
  url: 'https://jobs.example/1',
  source: 'greenhouse',
  description: '',
  fit_score: null
};

function jsonFetch(payload: unknown, captured: string[] = []): typeof fetch {
  return (async (url: unknown) => {
    captured.push(String(url));
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }) as unknown as typeof fetch;
}

describe('#558 feed switch: strictness contract', () => {
  it('limit 50 answered with 28 rows resolves with 28 jobs, exactly ONE request, no error', async () => {
    const captured: string[] = [];
    const strict = { jobs: Array.from({ length: 28 }, (_, i) => ({ ...ROW, url: `https://jobs.example/${i}` })) };
    const jobs = await fetchFreshJobs('https://jobpond-jobly.pitchr.com.ng', { limit: 50 }, jsonFetch(strict, captured));
    expect(jobs).toHaveLength(28);
    expect(captured).toHaveLength(1); // no retry loop, no re-request
  });

  it('/pool/search is equally tolerant of a short page (no loop, no error)', async () => {
    const captured: string[] = [];
    const strict = { jobs: Array.from({ length: 25 }, (_, i) => ({ ...ROW, url: `https://jobs.example/s${i}` })) };
    const jobs = await searchJobs('https://jobpond-jobly.pitchr.com.ng', { keywords: ['dev'], limit: 50 }, jsonFetch(strict, captured));
    expect(jobs).toHaveLength(25);
    expect(captured).toHaveLength(1);
  });
});

describe('#558 feed switch: stale-flag surfacing (client)', () => {
  it('a stale:true + cached_age_s response rides the page as extra props', async () => {
    const payload = { jobs: [{ ...ROW }], stale: true, cached_age_s: 900 };
    const jobs = await fetchFreshJobs('https://pool.test', {}, jsonFetch(payload));
    expect(jobs.stale).toBe(true);
    expect(jobs.cachedAgeS).toBe(900);
    expect(jobs[0].id).toBeTruthy(); // rows themselves untouched
  });

  it('a live response carries stale:false and cachedAgeS null (never stale-by-accident)', async () => {
    const jobs = await fetchFreshJobs('https://pool.test', {}, jsonFetch({ jobs: [{ ...ROW }] }));
    expect(jobs.stale).toBe(false);
    expect(jobs.cachedAgeS).toBeNull();
  });

  it('garbage stale fields stay false/null (forward-compatible)', async () => {
    const payload = { jobs: [{ ...ROW }], stale: 'yes', cached_age_s: 'old' };
    const jobs = await searchJobs('https://pool.test', { keywords: ['dev'] }, jsonFetch(payload));
    expect(jobs.stale).toBe(false);
    expect(jobs.cachedAgeS).toBeNull();
  });
});

describe('#558 feed switch: stale-flag surfacing (search route + fresh sweep)', () => {
  it('runJobPondSearch passes stale + cachedAgeS through to the result', async () => {
    const payload = { jobs: [{ ...ROW }], stale: true, cached_age_s: 1200 };
    const r = await runJobPondSearch('https://pool.test', { keywords: ['dev'] }, {
      getResume: () => null,
      fetchImpl: jsonFetch(payload)
    });
    expect(r.stale).toBe(true);
    expect(r.cachedAgeS).toBe(1200);
  });

  it('runJobPondSearch reports stale:false on a live page', async () => {
    const r = await runJobPondSearch('https://pool.test', { keywords: ['dev'] }, {
      getResume: () => null,
      fetchImpl: jsonFetch({ jobs: [{ ...ROW }] })
    });
    expect(r.stale).toBe(false);
    expect(r.cachedAgeS).toBeNull();
  });

  it('runFreshMatchSweep passes stale + cachedAgeS through to the sweep result', async () => {
    const payload = { jobs: [{ ...ROW }], stale: true, cached_age_s: 3600 };
    const r = await runFreshMatchSweep({
      baseUrl: 'https://pool.test',
      resume: null,
      seenIds: [],
      fetchImpl: jsonFetch(payload)
    });
    expect(r.stale).toBe(true);
    expect(r.cachedAgeS).toBe(3600);
  });
});
