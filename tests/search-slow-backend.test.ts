// @vitest-environment jsdom
// Issue #293: live GET /pool/search took 21.6s / 31.3s / 59.6s across three
// probes (the app's 25s JOBPOND_FETCH_TIMEOUT_MS always loses that race), so
// every chat keyword search fails with "JobPond request timed out". The
// chat pipeline and the jobpond:search IPC handler share runJobPondSearch
// (src/jobpond/search-route.js), so that is where the user contract lives:
// a keyword search against the live backend must still produce jobs.
//
// This models the measured latency: /pool/search answers at 30s and 60s (the
// 31.3s and 59.6s probes), covering the observed 21-60s range. Fake timers
// keep the test instant.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { runJobPondSearch } from '../src/jobpond/search-route.js';

const searchJob = {
  id: 'https://ats.example/search-1',
  title: 'Software Engineer',
  company: 'Acme',
  location: 'Remote',
  url: 'https://ats.example/search-1',
  source: 'greenhouse',
  description: '',
  fit_score: null
};

const freshJob = {
  id: 'https://ats.example/fresh-1',
  title: 'Backend Engineer',
  company: 'Acme',
  location: 'Remote',
  url: 'https://ats.example/fresh-1',
  source: 'stapply:workday',
  description: '',
  fit_score: null
};

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: () => Promise.resolve(body) } as unknown as Response;
}

/** /pool/search resolves after `searchDelayMs`; /pool/fresh resolves at once. */
function slowSearchFetch(searchDelayMs: number, onSearchStart: () => void): typeof fetch {
  return ((url: string, init?: { signal?: AbortSignal }) => {
    if (new URL(url).pathname.endsWith('/pool/search')) {
      onSearchStart();
      return new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(
          () => resolve(jsonResponse({ jobs: [searchJob] })),
          searchDelayMs
        );
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('The operation was aborted'));
        });
      });
    }
    return Promise.resolve(jsonResponse({ jobs: [freshJob] }));
  }) as unknown as typeof fetch;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('#293 keyword search survives the live /pool/search latency', () => {
  it.each([30_000, 60_000])(
    'a %ims /pool/search answer (live probes: 31.3s, 59.6s) yields jobs, not a timeout',
    async (delayMs) => {
      vi.useFakeTimers();
      // runJobPondSearch loads the client via dynamic import; wait until the
      // request is actually in flight so the deadline timer exists before the
      // fake clock advances.
      let searchStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        searchStarted = resolve;
      });
      // Capture the outcome so the rejection is handled and the assertion
      // failure reads as the user-facing error instead of an unhandled rejection.
      const outcome = runJobPondSearch(
        'http://vps.test:3120',
        { keywords: ['software', 'engineering'] },
        { getResume: () => null, fetchImpl: slowSearchFetch(delayMs, searchStarted) }
      ).then(
        (r) => ({ jobs: r.jobs, error: null as string | null }),
        (err: unknown) => ({ jobs: [] as unknown[], error: String((err as Error)?.message ?? err) })
      );
      await started;
      await vi.advanceTimersByTimeAsync(delayMs + 10_000);
      const r = await outcome;
      expect(r.error).toBeNull();
      expect(r.jobs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: expect.stringMatching(/Software Engineer|Backend Engineer/) })
        ])
      );
    }
  );
});
