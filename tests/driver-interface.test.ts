import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ApplyAgent } from '../src/main/apply-agent';
import type { Driver } from '../src/main/driver';

/**
 * C-Hybrid Phase 1, Task 1 — Driver interface extraction.
 * The apply agent acts on the browser ONLY through the Driver interface;
 * the CDP-attach implementation moves to src/main/drivers/cdp-driver.ts
 * (refactor, zero behavior change).
 */

const agentSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
const cdpSrc = readFileSync(
  join(__dirname, '..', 'src', 'main', 'drivers', 'cdp-driver.ts'),
  'utf8'
);

describe('Driver interface extraction', () => {
  it('exports a Driver interface with the automation surface the agent uses', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'main', 'driver.ts'), 'utf8');
    for (const name of [
      'goto',
      'scrapeFields',
      'fillOne',
      'clickSubmit',
      'screenshot',
      'evaluate',
      'url',
      'isClosed',
      'close'
    ]) {
      expect(src).toContain(name);
    }
  });

  it('the CDP-attach implementation lives in drivers/cdp-driver.ts and keeps the B1 invariants', () => {
    // Same invariants apply-cdp.test.ts pins on the launcher, now in the driver.
    expect(cdpSrc).toContain('connectOverCDP');
    expect(cdpSrc).not.toContain('launchPersistentContext');
    expect(cdpSrc).toMatch(/from\s+['"]node:child_process['"]/);
    expect(cdpSrc).toContain('buildCdpLaunchArgs');
  });

  it('the agent no longer imports playwright runtime — it acts through the Driver', () => {
    // A type-only import (BrowserContext for the launchContext seam) is fine;
    // no VALUE import (chromium) — the runtime lives in the CDP driver module.
    expect(agentSrc).not.toMatch(/import\s+\{(?!.*type)[^}]*chromium/);
    expect(agentSrc).toContain('Driver');
  });

  it('the agent still routes navigation through assertHttpUrl (security boundary stays at the shell)', () => {
    // assertHttpUrl stays at the agent's goto boundary — the driver's own
    // navigation helper accepts it as an option, the agent enforces it.
    expect(agentSrc).toContain('assertHttpUrl');
  });

  it('the relaunch-gate contract survives the extraction (source contract)', () => {
    const relaunchCalls = agentSrc.match(/relaunchAllowed\(/g) ?? [];
    expect(relaunchCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('ApplyAgent accepts a driver factory seam and falls back to the CDP driver', () => {
    expect(agentSrc).toMatch(/makeDriver|driverFactory|createDriver/);
    expect(cdpSrc).toMatch(/export\s+(async\s+)?function\s+createCdpDriver/);
  });

  it('agent-level behavior is identical through the interface: launch failure lands on the row', async () => {
    // Minimal in-memory store double — the real ApplyStore contract is
    // exercised by the existing suites (apply-cdp, control-plane, ...).
    const rows = new Map<string, { job_id: string; state: string; error: string | null }>();
    const store = {
      getByJobId: (id: string) => rows.get(id),
      setState: (id: string, state: string, error?: string) => {
        const r = rows.get(id);
        if (r) {
          r.state = state;
          r.error = error ?? r.error;
        }
      },
      controlArmed: () => false,
      casClaim: () => ({ claimed: true }),
      list: () => [...rows.values()],
      queued: () => []
    } as unknown as import('../src/main/apply-queue').ApplyStore;
    rows.set('j1', { job_id: 'j1', state: 'queued', error: null });
    const agent = new ApplyAgent({
      applyStore: store,
      profileDir: 'X:\\irrelevant',
      getProfile: () => ({
        title: 'Engineer',
        skills: ['js'],
        summary: '',
        firstName: 'A',
        lastName: 'B',
        email: 'a@b.c'
      }),
      learnedLookup: () => null,
      onReview: () => {},
      onStateChange: () => {},
      // A driver factory that always fails → the row fails with the launch
      // error, same contract as the v8 dead-context suite.
      driverFactory: async () => {
        throw new Error('Target page, context or browser has been closed');
      }
    } as never);
    await agent.processJob('j1');
    expect(rows.get('j1')?.state).toBe('failed');
  });
});
