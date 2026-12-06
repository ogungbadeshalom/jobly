import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * B4 — build-pipeline provenance: the SHIPPED bundles (out/) must actually
 * contain the fixed code, not just the sources. CI runs `npm test` without a
 * prior `npm run build`, so everything is skipIf the build output is absent
 * (same pattern as tests/qa-blockers.test.ts).
 *
 * Token notes vs the brief: launchPersistentContext was REPLACED by the B1
 * CDP-attach pattern, so the bundle must contain connectOverCDP (and must NOT
 * still contain launchPersistentContext). onLearnedSaved lives in the preload
 * bundle (out/preload/index.mjs), not in main.
 */

const outMain = join(__dirname, '..', 'out', 'main', 'index.js');
const outPreload = join(__dirname, '..', 'out', 'preload', 'index.mjs');
const built = existsSync(outMain) && existsSync(outPreload);

describe.skipIf(!built)('build-pipeline provenance (out/ bundles contain the shipped fixes)', () => {
  // Reads stay inside the describe body so a missing build never throws —
  // skipIf decides before any read happens.
  const main = built ? readFileSync(outMain, 'utf8') : '';
  const preload = built ? readFileSync(outPreload, 'utf8') : '';

  it('B1: the CDP-attach launcher is bundled (connectOverCDP + user-data-dir)', () => {
    expect(main).toContain('connectOverCDP');
    expect(main).toContain('--user-data-dir=');
    expect(main).toContain('remote-debugging-port');
    // the old Playwright-hosted launch must be gone from the shipped bundle
    expect(main).not.toContain('launchPersistentContext');
  });

  it('LLM happy-eyeballs (setDefaultAutoSelectFamily) survives the bundle', () => {
    expect(main).toContain('setDefaultAutoSelectFamily');
  });

  it('the VPS default URL and the real search endpoint survive the bundle', () => {
    expect(main).toContain('167.233.41.251');
    expect(main).toContain('pool/search');
  });

  it('B2/B3: the apply:learned bridge (onLearnedSaved) ships in the preload bundle', () => {
    expect(preload).toContain('onLearnedSaved');
  });
});
