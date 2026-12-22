// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * Issue #353 — JobPond HTTPS search fails intermittently in-app ("fetch
 * failed") while https://jobpond.pitchr.com.ng is healthy. Root cause: Node's
 * default undici connect timeout is 10s and the Cloudflare-fronted TLS
 * handshake intermittently exceeds it, so a connect-phase
 * ECONNRESET/timeout surfaces as a generic "fetch failed".
 *
 * Contract:
 * 1. The main process installs a global undici dispatcher with a generous
 *    connect budget (30s) at startup.
 * 2. JobPond search/read requests (GET /pool/search, /pool/fresh) retry ONCE
 *    after a connect-phase failure, with a short backoff. Write/submit paths
 *    (POST /pool/mark) must NEVER retry — a retried mark could double-submit.
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe('#353 global dispatcher connect timeout', () => {
  it('installs a global undici Agent with connect timeout 30000', async () => {
    const { installJobPondFetchDispatcher, JOBPOND_CONNECT_TIMEOUT_MS } =
      await import('../src/main/fetch-dispatcher.js');
    const { Agent } = await import('undici');
    const setGlobalDispatcher = vi.fn();
    installJobPondFetchDispatcher({ setGlobalDispatcher });

    expect(JOBPOND_CONNECT_TIMEOUT_MS).toBe(30_000);
    expect(setGlobalDispatcher).toHaveBeenCalledTimes(1);
    const agent = setGlobalDispatcher.mock.calls[0][0] as InstanceType<typeof Agent>;
    expect(agent).toBeInstanceOf(Agent);
    // undici stores resolved options under a symbol; the connect timeout must reach it
    const optionsSym = Object.getOwnPropertySymbols(agent).find(
      (s) => (s as unknown as { description?: string }).description === 'options' || String(s) === 'Symbol(options)'
    );
    expect(optionsSym).toBeDefined();
    const opts = (agent as unknown as Record<symbol, { connect: { timeout: number } }>)[optionsSym!];
    expect(opts.connect.timeout).toBe(30_000);
  });
});

describe('#353 search retry on connect-phase failure', () => {
  it('a search that fails once with a connect error succeeds on the second attempt', async () => {
    const { searchJobs } = await import('../src/jobpond/client.js');
    const okBody = { jobs: [{ title: 'Acme: Dev', company: '', location: 'Lagos', url: 'https://jobs.example/1', source: 'x', description: '', fit_score: null }] };
    let calls = 0;
    const flakyFetch = (async () => {
      calls++;
      if (calls === 1) {
        const err = new TypeError('fetch failed');
        err.cause = Object.assign(new Error('connect ETIMEDOUT'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
        throw err;
      }
      return new Response(JSON.stringify(okBody), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;

    const jobs = await searchJobs('https://jobpond.example', { keywords: ['dev'] }, flakyFetch);
    expect(calls).toBe(2);
    expect(jobs.length).toBe(1);
    expect(jobs[0].company).toBe('Acme');
  });

  it('a search that fails twice still surfaces the error (exactly one retry)', async () => {
    const { searchJobs } = await import('../src/jobpond/client.js');
    let calls = 0;
    const deadFetch = (async () => {
      calls++;
      const err = new TypeError('fetch failed');
      err.cause = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
      throw err;
    }) as unknown as typeof fetch;

    await expect(searchJobs('https://jobpond.example', { keywords: ['dev'] }, deadFetch)).rejects.toThrow(/JobPond request failed/);
    expect(calls).toBe(2);
  });

  it('markPool (POST) is NEVER retried — a connect failure surfaces immediately', async () => {
    const { markPool } = await import('../src/jobpond/client.js');
    let calls = 0;
    const flakyFetch = (async () => {
      calls++;
      const err = new TypeError('fetch failed');
      err.cause = Object.assign(new Error('connect'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
      throw err;
    }) as unknown as typeof fetch;

    await expect(markPool('https://jobpond.example', { url: 'https://jobs.example/1', status: 'applied' }, flakyFetch)).rejects.toThrow(/pool\/mark request failed/);
    expect(calls).toBe(1);
  });
});
