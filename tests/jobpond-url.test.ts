import { describe, it, expect } from 'vitest';
import { resolveJobPondUrl, JOBPOND_VPS_DEFAULT } from '../src/main/jobpond-url';

describe('resolveJobPondUrl', () => {
  it('mock flag → loopback mock server', () => {
    expect(resolveJobPondUrl({ JOBLY_JOBPOND_MOCK: '1' })).toBe('http://127.0.0.1:8787');
    // mock flag wins even when a URL is also set
    expect(
      resolveJobPondUrl({ JOBLY_JOBPOND_MOCK: '1', JOBLY_JOBPOND_URL: 'http://vps:8787' })
    ).toBe('http://127.0.0.1:8787');
  });

  it('explicit URL → that URL', () => {
    expect(resolveJobPondUrl({ JOBLY_JOBPOND_URL: 'http://vps:8787' })).toBe('http://vps:8787');
  });

  it('neither → production VPS default', () => {
    expect(resolveJobPondUrl({})).toBe(JOBPOND_VPS_DEFAULT);
    expect(resolveJobPondUrl({})).toBe('http://167.233.41.251:3120');
  });
});
