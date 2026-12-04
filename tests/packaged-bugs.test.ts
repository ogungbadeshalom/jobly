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

describe('packaged bug: apply-agent electron import must be a value import', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');

  it('does not import electron as a type-only import', () => {
    expect(src).not.toMatch(/import\s+type\s+[^;]*from\s+['"]electron['"]/);
  });

  it('has a value import providing BrowserWindow at runtime', () => {
    expect(src).toMatch(/import\s+\{[^}]*BrowserWindow[^}]*\}\s+from\s+['"]electron['"]/);
  });

  it('constructs BrowserWindow at runtime (regression is real, not vacuous)', () => {
    expect(src).toContain('new BrowserWindow(');
  });

  it('has no other type-only electron import for a runtime-used API', () => {
    // Any remaining `import type` from electron would be a latent version of
    // the same bug.
    expect(src.match(/import\s+type\s+[^;]*from\s+['"]electron['"]/g) ?? []).toEqual([]);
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
