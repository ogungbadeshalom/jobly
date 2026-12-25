import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  registerDriver,
  resolveDriverId,
  createDriver,
  DRIVER_IDS
} from '../src/main/driver';
import type { Driver } from '../src/main/driver';

/**
 * C-Hybrid Phase 2 — driver registry + browser-use driver.
 * Owner directive (r17 round): browser-use is the MAIN driver — the default
 * selection — with the CDP driver as the automatic fallback whenever the
 * browser-use capability probe fails (missing sidecar etc.). browser-use is
 * restricted-mode only (NO LLM loop — the closed vocabulary is immutable,
 * docs/control-plane-safety-design.md).
 */

const fakeDriver = (): Driver => ({
  newPage: async () => { throw new Error('no'); },
  close: async () => {}
});

afterEach(() => vi.restoreAllMocks());

describe('driver registry', () => {
  it('resolves browser-use by default (owner directive, r17) and falls back to cdp for unknown ids', () => {
    expect(resolveDriverId({})).toBe('browser-use');
    expect(resolveDriverId({ JOBBY_APPLY_DRIVER: 'cdp' })).toBe('cdp');
    expect(resolveDriverId({ JOBBY_APPLY_DRIVER: 'browser-use' })).toBe('browser-use');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveDriverId({ JOBBY_APPLY_DRIVER: 'selenium' })).toBe('cdp');
    expect(warn).toHaveBeenCalled();
  });

  it('createDriver with NO env selects browser-use and falls back to cdp when the probe fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cdpFactory = vi.fn(fakeDriver);
    registerDriver('cdp', cdpFactory);
    const { id, fallbackFrom } = await createDriver({
      env: {},
      probe: async () => ({ available: false, reason: 'no sidecar (test)' })
    });
    expect(id).toBe('cdp');
    expect(fallbackFrom).toBe('browser-use');
    expect(cdpFactory).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('createDriver resolves through the registry; cdp is registered by default', async () => {
    const factory = vi.fn(fakeDriver);
    registerDriver('cdp-testable', factory);
    const { driver, id } = await createDriver({ env: { JOBBY_APPLY_DRIVER: 'cdp-testable' } });
    expect(id).toBe('cdp-testable');
    expect(driver).toBeDefined();
    expect(factory).toHaveBeenCalled();
  });

  it('browser-use selection runs the probe and falls back to CDP when unavailable (mocked)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cdpFactory = vi.fn(fakeDriver);
    registerDriver('cdp', cdpFactory);
    const { id, fallbackFrom } = await createDriver({
      env: { JOBBY_APPLY_DRIVER: 'browser-use' } as NodeJS.ProcessEnv,
      probe: async () => ({ available: false, reason: 'not installed (test)' })
    });
    expect(id).toBe('cdp');
    expect(fallbackFrom).toBe('browser-use');
    expect(cdpFactory).toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('a passing probe selects the browser-use driver', async () => {
    const { id } = await createDriver({
      env: { JOBBY_APPLY_DRIVER: 'browser-use' } as NodeJS.ProcessEnv,
      probe: async () => ({ available: true })
    });
    expect(id).toBe('browser-use');
  });

  it('the closed driver ids are exactly cdp + browser-use', () => {
    expect(DRIVER_IDS).toEqual(['cdp', 'browser-use']);
  });

  it('browser-use driver source is closed-vocabulary-safe: no LLM/agent loop, actions come from jobly', () => {
    // Source-scan contract, same style as apply-cdp.test.ts.
    const src = readFileSync(
      join(__dirname, '..', 'src', 'main', 'drivers', 'browser-use-driver.ts'),
      'utf8'
    );
    // No agent loop / LLM construction path may exist in the driver.
    expect(src).not.toMatch(/\bAgent\s*\(/);
    expect(src).not.toMatch(/from\s+['"]browser-use['"]/);
    // The restricted-mode constraint is documented in the file header.
    expect(src).toMatch(/NO LLM loop|restricted mode/i);
    // Page operations come from jobly's deterministic engine (driver.ts).
    expect(src).toMatch(/from\s+['"]\.\.\/driver['"]/);
  });
});
