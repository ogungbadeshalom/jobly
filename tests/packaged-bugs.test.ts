import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Regression tests for packaged-build bugs:
 * - apply-agent.ts constructed BrowserWindow from a type-only electron
 *   import, which crashes in the bundled build ("BrowserWindow is not
 *   defined") because type imports are erased.
 * - llm.ts fetch hung on networks where IPv6 is routed into a black hole;
 *   autoSelectFamily lets the socket race both address families.
 */

describe('packaged bug: apply-agent browser runtime import', () => {
  // C-Hybrid Phase 1: the CDP-attach launcher moved to the driver module —
  // the runtime-import contract moved with the code, unchanged.
  const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
  const driverSrc = readFileSync(
    join(__dirname, '..', 'src', 'main', 'drivers', 'cdp-driver.ts'),
    'utf8'
  );

  it('does not import electron at all (v2 runs in real Chrome via Playwright)', () => {
    expect(src.match(/from\s+['"]electron['"]/g) ?? []).toEqual([]);
    expect(driverSrc.match(/from\s+['"]electron['"]/g) ?? []).toEqual([]);
  });

  it('imports playwright-core as a value import providing chromium at runtime', () => {
    expect(driverSrc).toMatch(/import\s+\{[^}]*chromium[^}]*\}\s+from\s+['"]playwright-core['"]/);
  });

  it('does not import electron at runtime (already covered above) and spawns via node:child_process', () => {
    expect(driverSrc).toMatch(/from\s+['"]node:child_process['"]/);
  });

  it('attaches to a real browser at runtime (regression is real, not vacuous)', () => {
    // B1: CDP attach replaced the Playwright-hosted persistent context.
    expect(driverSrc).toContain('connectOverCDP');
  });
});

describe('packaged bug: llm.ts fetch survives dead-IPv6 networks', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'main', 'llm.ts'), 'utf8');

  it('enables autoSelectFamily at module top (happy-eyeballs address racing)', () => {
    expect(src).toMatch(/autoSelectFamily/);
    expect(src).toMatch(/setDefaultAutoSelectFamily\(true\)/);
  });

  it('imports the mechanism from node:net', () => {
    expect(src).toMatch(/from\s+['"]node:net['"]/);
  });

  it('the setting is applied best-effort so old Node builds still import the module', () => {
    expect(src).toMatch(/try\s*\{\s*setDefaultAutoSelectFamily\(true\);?\s*\}\s*catch/);
  });
});
