// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { vi } from 'vitest';
import {
  searchJobs,
  fetchFreshJobs,
  JOBPOND_FETCH_TIMEOUT_MS,
  JOBPOND_SEARCH_TIMEOUT_MS
} from '../src/jobpond/client.js';

/**
 * Issue #169 / #160 — eternal 'Searching job feeds…' spinner.
 *
 * The job-feed fetch had NO deadline: a fetch that never settles kept the
 * spinner alive indefinitely. Contract: every JobPond request carries an
 * AbortSignal deadline; a fetch that never resolves → the request settles
 * with a clear error WITHIN the deadline (the chat/UI can narrate "took too
 * long — try again" and reset the spinner). The error is distinguishable
 * from 'no jobs found'.
 *
 * Issue #293: live GET /pool/search takes 21-60s, so keyword search gets its
 * own longer deadline while /pool/fresh keeps the 25s ceiling.
 */

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function neverSettlingFetch(): typeof fetch {
  return ((url: unknown, init?: { signal?: AbortSignal }) =>
    new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new Error('The operation was aborted'))
      );
      // the underlying request never completes on its own
    })) as unknown as typeof fetch;
}

describe('#160 job-feed fetch deadline', () => {
  it('a never-resolving search settles with a timeout error (not silence)', async () => {
    vi.useFakeTimers();
    const p = searchJobs('https://pool.example', { keywords: ['frontend'] }, neverSettlingFetch());
    const assertion = expect(p).rejects.toThrow(/timed out|took too long/i);
    // advance past the search deadline
    await vi.advanceTimersByTimeAsync(JOBPOND_SEARCH_TIMEOUT_MS + 5_000);
    await assertion;
  });

  it('settles BEFORE the search ceiling: error surfaces within JOBPOND_SEARCH_TIMEOUT_MS + margin', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = searchJobs('https://pool.example', {}, neverSettlingFetch())
      .catch((e) => {
        settled = true;
        return e;
      });
    await vi.advanceTimersByTimeAsync(JOBPOND_SEARCH_TIMEOUT_MS + 500);
    expect(settled).toBe(true);
    await p;
  });

  it('does not abort a search before JOBPOND_SEARCH_TIMEOUT_MS', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = searchJobs('https://pool.example', {}, neverSettlingFetch()).catch((e) => {
      settled = true;
      return e;
    });
    await vi.advanceTimersByTimeAsync(JOBPOND_FETCH_TIMEOUT_MS + 500);
    // the old 25s deadline must no longer kill keyword search
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(JOBPOND_SEARCH_TIMEOUT_MS);
    expect(settled).toBe(true);
    await p;
  });

  it('the timeout error is distinct from "no jobs found"', async () => {
    vi.useFakeTimers();
    const p = searchJobs('https://pool.example', {}, neverSettlingFetch()).catch((e) => e);
    await vi.advanceTimersByTimeAsync(JOBPOND_SEARCH_TIMEOUT_MS + 5_000);
    const err = await p;
    expect(String(err.message)).toMatch(/timed out|took too long/i);
    expect(String(err.message)).not.toMatch(/no jobs|zero jobs/i);
  });

  it('/pool/fresh keeps the 25s deadline', async () => {
    vi.useFakeTimers();
    let settled = false;
    const p = fetchFreshJobs('https://pool.example', {}, neverSettlingFetch()).catch((e) => {
      settled = true;
      return e;
    });
    await vi.advanceTimersByTimeAsync(JOBPOND_FETCH_TIMEOUT_MS + 500);
    expect(settled).toBe(true);
    const err = await p;
    expect(String(err.message)).toMatch(/timed out|took too long/i);
  });

  it('a healthy fetch is unaffected (still returns jobs)', async () => {
    const okFetch = ((_url: unknown) =>
      Promise.resolve(new Response(JSON.stringify({ jobs: [{ id: 'j1', title: 'T', company: 'C', url: 'https://ats.example/j1', source: 'greenhouse', description: '' }] }), { status: 200 }))) as unknown as typeof fetch;
    const jobs = await searchJobs('https://pool.example', {}, okFetch);
    expect(jobs.map((j) => j.url)).toEqual(['https://ats.example/j1']);
  });
});
