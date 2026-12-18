// Issue #243: search ignores query terms — every query returned the same
// cached ~200 jobs from /pool/fresh (which accepts no query), re-ranked only
// against the resume. Contract after the fix: when the message yields
// keywords, they must reach the network via GET /pool/search?q=… (and still
// be re-ranked against the locally parsed resume); /pool/fresh stays only for
// keyword-less flows. A query with no matches must come back empty so the
// chat can say so honestly.
import { describe, it, expect } from 'vitest';
import { runJobPondSearch, SEARCH_SOURCES } from '../src/jobpond/search-route.js';
import { registerJobPondHandlers } from '../src/jobpond/ipc.js';

const RESUME = { title: 'Senior Software Engineer', skills: ['typescript', 'react'], summary: '', text: '' };

const job = (i: number, title: string) => ({
  id: `https://ats.example/${i}`,
  title,
  company: 'Acme',
  location: 'Remote',
  url: `https://ats.example/${i}`,
  source: 'greenhouse',
  description: '',
  fit_score: null
});

type Call = { url: string };
function fakeFetch(responses: { q?: Record<string, unknown>; fresh?: unknown }) {
  const calls: Call[] = [];
  const impl = ((url: string) => {
    calls.push({ url });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/pool/search')) {
      const q = parsed.searchParams.get('q') ?? '';
      const body = responses.q?.[q] ?? { jobs: [] };
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
    }
    // /pool/fresh — the pre-fix behaviour served the same 200 jobs for any q
    const body = responses.fresh ?? { jobs: [] };
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
  }) as unknown as typeof fetch;
  (impl as unknown as { calls: Call[] }).calls = calls;
  return impl;
}

describe('#243 runJobPondSearch routes the query terms to the network', () => {
  it('a resume-parsed search with keywords uses /pool/search?q=…, NOT /pool/fresh', async () => {
    const fetchImpl = fakeFetch({
      q: { 'underwater basket weaving': { jobs: [job(1, 'Basket Weaving Instructor')] } },
      fresh: { jobs: [job(2, 'Senior Software Development Engineer'), job(3, 'Backend Engineer')] }
    });
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      { keywords: ['underwater', 'basket', 'weaving'] },
      { getResume: () => RESUME, fetchImpl }
    );
    const calls = (fetchImpl as unknown as { calls: Call[] }).calls;
    expect(calls.some((c) => c.url.includes('/pool/fresh'))).toBe(false);
    const search = calls.find((c) => c.url.includes('/pool/search'));
    expect(search).toBeDefined();
    expect(new URL(search!.url).searchParams.get('q')).toBe('underwater basket weaving');
    // jobs still carry the local resume fit score
    expect(r.jobs[0]).toMatchObject({ title: 'Basket Weaving Instructor' });
    expect((r.jobs[0] as { fit?: { score: number } }).fit).toMatchObject({ score: expect.any(Number) });
  });

  it('two different queries get different results (the issue repro)', async () => {
    const fetchImpl = fakeFetch({
      q: {
        'software engineering': { jobs: [job(1, 'Software Engineer')] },
        'underwater basket weaving': { jobs: [] }
      }
    });
    const deps = { getResume: () => RESUME, fetchImpl };
    const a = await runJobPondSearch('http://vps.test:3120', { keywords: ['software', 'engineering'] }, deps);
    const b = await runJobPondSearch('http://vps.test:3120', { keywords: ['underwater', 'basket', 'weaving'] }, deps);
    expect(a.jobs).toHaveLength(1);
    // an unrelated query honestly returns zero — the chat can say "nothing matched"
    expect(b.jobs).toHaveLength(0);
  });

  it('no keywords → keyword-less ranked flow still uses /pool/fresh (staged progress preserved)', async () => {
    const fetchImpl = fakeFetch({ fresh: { jobs: [job(1, 'Engineer')] } });
    const progress: Array<[string | null, number]> = [];
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      {},
      { getResume: () => RESUME, fetchImpl, onProgress: (s, n) => progress.push([s, n]) }
    );
    const calls = (fetchImpl as unknown as { calls: Call[] }).calls;
    expect(calls.some((c) => c.url.includes('/pool/fresh'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/pool/search'))).toBe(false);
    expect(progress.length).toBeGreaterThan(0);
    // one fetch per SEARCH_SOURCES entry, each carrying the source filter
    expect(progress.map(([s]) => s)).toEqual(SEARCH_SOURCES);
    expect(r.jobs).toHaveLength(SEARCH_SOURCES.length);
  });

  it('no resume + keywords → /pool/search with unscored jobs', async () => {
    const fetchImpl = fakeFetch({ q: { 'react developer': { jobs: [job(1, 'React Developer')] } } });
    const r = await runJobPondSearch(
      'http://vps.test:3120',
      { keywords: ['react', 'developer'] },
      { getResume: () => null, fetchImpl }
    );
    expect(r.jobs[0]).toMatchObject({ title: 'React Developer', fit: null });
  });

  it('exports the same source list the chat pipeline used', () => {
    expect(SEARCH_SOURCES).toEqual(['stapply:workday', 'stapply:greenhouse', 'stapply:icims', 'stapply:adp']);
  });
});

describe('#243 jobpond:search IPC passes query terms through', () => {
  it('the registered handler forwards keywords to /pool/search when a resume exists', async () => {
    const handlers: Record<string, (e: unknown, payload: unknown) => Promise<unknown>> = {};
    const ipcLike = { handle: (ch: string, fn: (e: unknown, p: unknown) => Promise<unknown>) => { handlers[ch] = fn; } };
    const fetchImpl = fakeFetch({
      q: { 'underwater basket weaving': { jobs: [job(1, 'Basket Weaving Instructor')] } }
    });
    registerJobPondHandlers(ipcLike, {
      jobPondBaseUrl: 'http://vps.test:3120',
      getParsedResume: () => RESUME,
      fetchImpl
    });
    const r = (await handlers['jobpond:search'](null, {
      keywords: ['underwater', 'basket', 'weaving']
    })) as { jobs: Array<{ title: string }> };
    const calls = (fetchImpl as unknown as { calls: Call[] }).calls;
    expect(calls.some((c) => c.url.includes('/pool/search'))).toBe(true);
    expect(r.jobs.map((j) => j.title)).toEqual(['Basket Weaving Instructor']);
  });
});
