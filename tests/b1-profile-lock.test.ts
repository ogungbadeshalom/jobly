import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isExistingSessionFailure,
  cdpLaunchFallbackDir
} from '../src/main/apply-agent';

/**
 * B1 (final v2 blockers, QA v11): when the user's own Chrome is open, the old
 * launchPersistentContext path failed every launch with "Opening in existing
 * browser session". The CDP-attach launcher fixes the primary case; these
 * tests pin the residual profile-lock handling:
 *
 *  - the "Opening in existing browser session" failure is recognized
 *    explicitly (never a generic 15s timeout with no diagnosis),
 *  - the launcher retries ONCE with a fresh jobly-dedicated user-data-dir
 *    instead of surfacing the failure,
 *  - the fresh fallback dir is never the same path as the primary dir.
 */

// C-Hybrid Phase 1: the CDP-attach launcher (and its retry logic) was
// extracted into the driver module — these source invariants follow the code
// there; behavior is unchanged. Shared helpers stay in apply-agent.ts.
const agentSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
const driverSrc = readFileSync(
  join(__dirname, '..', 'src', 'main', 'drivers', 'cdp-driver.ts'),
  'utf8'
);

describe('B1: "Opening in existing browser session" is handled explicitly', () => {
  it('recognizes the existing-session message', () => {
    expect(isExistingSessionFailure('Opening in existing browser session.')).toBe(true);
    expect(
      isExistingSessionFailure(
        'Failed to create a Chrome profile: profile directory is already in use'
      )
    ).toBe(true);
    expect(isExistingSessionFailure('net::ERR_CONNECTION_REFUSED')).toBe(false);
    expect(isExistingSessionFailure('')).toBe(false);
  });

  it('the launcher detects an early child exit and retries with a fresh dir', () => {
    // the spawn/wait path must consult isExistingSessionFailure and fall back
    expect(driverSrc).toMatch(/isExistingSessionFailure/);
    expect(driverSrc).toMatch(/cdpLaunchFallbackDir/);
    // snapshot copy must skip the lock files (Singleton*) that a running
    // Chrome holds — copying them is what poisons the snapshot dir
    expect(agentSrc).toMatch(/singleton/i);
  });

  it('the retry connects instead of failing the launch', () => {
    // one retry: catch → fallback spawnAndConnect with the fresh dir
    expect(driverSrc).toMatch(
      /catch[\s\S]{0,400}?isExistingSessionFailure[\s\S]{0,600}?cdpLaunchFallbackDir/
    );
  });
});

describe('B1: fallback user-data-dir is fresh and dedicated', () => {
  it('never returns the same path as the primary dir', () => {
    const primary = 'C:\\Users\\x\\AppData\\jobly\\chrome-profile';
    const fallback = cdpLaunchFallbackDir(primary);
    expect(fallback).not.toBe(primary);
    expect(fallback.startsWith(primary)).toBe(true);
  });
});
