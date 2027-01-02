import { describe, it, expect } from 'vitest';
import { resolveJobPondUrl, JOBPOND_VPS_DEFAULT } from '../src/main/jobpond-url';
import { startMockJobPond } from '../src/main/mock-jobpond';

describe('resolveJobPondUrl', () => {
  it('mock flag → loopback mock server', () => {
    // Mock not started yet: legacy fixed loopback port.
    expect(resolveJobPondUrl({ JOBLY_JOBPOND_MOCK: '1' })).toBe('http://127.0.0.1:8787');
    // Mock started (main wrote the bound URL): the ACTUAL bound URL wins —
    // issue #282 D1: traffic must go to the ephemeral port, not :8787.
    expect(
      resolveJobPondUrl({ JOBLY_JOBPOND_MOCK: '1', JOBLY_JOBPOND_URL: 'http://127.0.0.1:57104' })
    ).toBe('http://127.0.0.1:57104');
  });

  it('explicit URL → that URL', () => {
    expect(resolveJobPondUrl({ JOBLY_JOBPOND_URL: 'http://vps:8787' })).toBe('http://vps:8787');
  });

  it('neither → production VPS default', () => {
    expect(resolveJobPondUrl({})).toBe(JOBPOND_VPS_DEFAULT);
    // Issue #309: HTTPS migration — Cloudflare tunnel, valid cert.
    // Issue #558 slice 1: the feed moved to the jobly-dedicated pond host —
    // HTTPS only, never a plaintext :3120 fallback.
    expect(resolveJobPondUrl({})).toBe('https://jobpond-jobly.pitchr.com.ng');
    expect(resolveJobPondUrl({}).startsWith('https://')).toBe(true);
  });
});

/**
 * QA defect D1 (issue #282): the built-in mock binds an EPHEMERAL port and
 * main writes it to process.env.JOBLY_JOBPOND_URL. In MOCK=1 runs the
 * resolver must send search traffic to that ACTUAL bound port — the old
 * hardcoded 127.0.0.1:8787 is where nothing listens, so every search failed
 * "Job service unreachable".
 */
describe('D1: mock mode resolves the actually-bound mock port', () => {
  it('MOCK=1 + a bound mock URL → the bound URL (ephemeral port), not :8787', () => {
    expect(
      resolveJobPondUrl({
        JOBLY_JOBPOND_MOCK: '1',
        JOBLY_JOBPOND_URL: 'http://127.0.0.1:49381'
      })
    ).toBe('http://127.0.0.1:49381');
  });

  it('round-trip against the real mock server: resolver URL serves the search API', async () => {
    const mock = await startMockJobPond();
    try {
      const env = {
        JOBLY_JOBPOND_MOCK: '1',
        // main writes the bound URL into JOBLY_JOBPOND_URL after listen()
        JOBLY_JOBPOND_URL: mock.url
      };
      const base = resolveJobPondUrl(env);
      expect(base).toBe(mock.url);
      expect(base).not.toBe('http://127.0.0.1:8787');
      // the resolved URL must actually serve the search API
      const res = await fetch(`${base}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keywords: ['engineer'] })
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { jobs: unknown[] };
      expect(data.jobs.length).toBeGreaterThan(0);
    } finally {
      await mock.close();
    }
  });
});
