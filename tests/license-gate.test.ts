import { describe, it, expect } from 'vitest';
import {
  shouldEnforceLicenseGate,
  licenseGateInputFromEnv,
  LICENSE_GATE_BYPASS_ENV,
  type LicenseGateInput
} from '../src/main/license-gate';

/**
 * Issue #523 — the live key-activation gate decision.
 *
 * The gate is ON for released builds (the tester paste-a-key-to-unlock flow)
 * and OFF for dev/QA sessions so the running QA and session runs are never
 * locked out. The decision is a pure function of two signals:
 *   - isDev       → the app is running from the dev server (VITE_DEV_SERVER_URL)
 *   - envBypass   → the explicit escape (JOBLY_BYPASS_LICENSE_GATE=1)
 * Release = neither signal set → ENFORCING.
 */

describe('shouldEnforceLicenseGate', () => {
  it('is ENFORCING in a released build with no bypass signals', () => {
    expect(shouldEnforceLicenseGate({ isDev: false, envBypass: false })).toBe(true);
  });

  it('is NOT enforcing in a dev session (dev server present)', () => {
    expect(shouldEnforceLicenseGate({ isDev: true, envBypass: false })).toBe(false);
  });

  it('is NOT enforcing when the explicit env bypass is set', () => {
    expect(shouldEnforceLicenseGate({ isDev: false, envBypass: true })).toBe(false);
  });

  it('is NOT enforcing when both signals are set (belt and braces)', () => {
    expect(shouldEnforceLicenseGate({ isDev: true, envBypass: true })).toBe(false);
  });

  it('exposes the env var name so callers set it consistently', () => {
    expect(LICENSE_GATE_BYPASS_ENV).toBe('JOBLY_BYPASS_LICENSE_GATE');
  });
});

describe('licenseGateInputFromEnv', () => {
  const BASE_ENV: Record<string, string | undefined> = {};

  function build(env: Record<string, string | undefined>): LicenseGateInput {
    return licenseGateInputFromEnv(env);
  }

  it('reads isDev from VITE_DEV_SERVER_URL being set', () => {
    expect(build({ ...BASE_ENV, VITE_DEV_SERVER_URL: 'http://localhost:5173' }).isDev).toBe(true);
    expect(build({ ...BASE_ENV, VITE_DEV_SERVER_URL: undefined }).isDev).toBe(false);
    expect(build({ ...BASE_ENV, VITE_DEV_SERVER_URL: '' }).isDev).toBe(false);
  });

  it('reads envBypass from the bypass env being truthy', () => {
    expect(build({ ...BASE_ENV, [LICENSE_GATE_BYPASS_ENV]: '1' }).envBypass).toBe(true);
    expect(build({ ...BASE_ENV, [LICENSE_GATE_BYPASS_ENV]: 'true' }).envBypass).toBe(true);
    expect(build({ ...BASE_ENV, [LICENSE_GATE_BYPASS_ENV]: '' }).envBypass).toBe(false);
    expect(build({ ...BASE_ENV, [LICENSE_GATE_BYPASS_ENV]: undefined }).envBypass).toBe(false);
  });
});