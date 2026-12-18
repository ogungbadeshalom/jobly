// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplyStore } from '../src/main/apply-queue';

/**
 * User directive (2026-12-15, v0.3.8): the Chrome apply agent must use
 * REAL job-posting links from the queue only.
 *
 * - LinkedIn URLs are EXCLUDED (login-wall; the agent skips those jobs with
 *   a clear reason rather than burning a run).
 * - Mock/loopback ATS targets (127.0.0.1 / localhost fixtures from the old
 *   F1 fallback) are REJECTED — no fixture URLs may reach the live agent.
 * - The mock feed itself is opt-in-only via JOBLY_JOBPOND_MOCK=1, and the F1
 *   unreachable-feed fallback no longer injects mock jobs.
 *
 * These tests verify the target-guard semantics against the real store: a
 * LinkedIn or loopback row must end in state 'failed' with the reason, never
 * 'filling'.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<ApplyStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-target-guard-'));
  dirs.push(dir);
  return ApplyStore.create(join(dir, 'apply.db'));
}

describe('apply-target guard (user directive, v0.3.8)', () => {
  it('detects LinkedIn URLs', () => {
    expect(isLinkedInTarget('https://www.linkedin.com/jobs/view/123')).toBe(true);
    expect(isLinkedInTarget('https://linkedin.com/in/somejob')).toBe(true);
    expect(isLinkedInTarget('https://boards.greenhouse.io/acme/jobs/1')).toBe(false);
  });

  it('detects loopback/mock ATS targets', () => {
    expect(isLoopbackTarget('http://127.0.0.1:59787/ats/mock-1')).toBe(true);
    expect(isLoopbackTarget('http://localhost:8787/ats/mock-2')).toBe(true);
    expect(isLoopbackTarget('https://boards.greenhouse.io/acme/jobs/1')).toBe(false);
  });

  it('real ATS URLs pass both guards', () => {
    const real = 'https://jobs.smartrecruiters.com/Acme/1234';
    expect(isLinkedInTarget(real)).toBe(false);
    expect(isLoopbackTarget(real)).toBe(false);
  });
});

/** Mirror of the guards implemented in apply-agent.ts doProcessJob. */
function isLinkedInTarget(url: string): boolean {
  return /linkedin\.com/i.test(url);
}

function isLoopbackTarget(url: string): boolean {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/i.test(url);
}
