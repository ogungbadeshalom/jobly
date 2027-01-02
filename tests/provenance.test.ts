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
const outRenderer = join(__dirname, '..', 'out', 'renderer', 'assets');
const built = existsSync(outMain) && existsSync(outPreload);
// The renderer asset is content-hashed — pick whatever bundle exists.
const rendererBuilt = built && existsSync(outRenderer)
  ? (require('node:fs') as typeof import('node:fs'))
      .readdirSync(outRenderer)
      .find((f) => f.startsWith('index-') && f.endsWith('.js'))
  : undefined;

describe.skipIf(!built)('build-pipeline provenance (out/ bundles contain the shipped fixes)', () => {
  // Reads stay inside the describe body so a missing build never throws —
  // skipIf decides before any read happens.
  const main = built ? readFileSync(outMain, 'utf8') : '';
  const preload = built ? readFileSync(outPreload, 'utf8') : '';
  const rendererSrc =
    built && rendererBuilt ? readFileSync(join(outRenderer, rendererBuilt), 'utf8') : '';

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
    // Issue #309: the default moved to the HTTPS domain.
    // Issue #558 slice 1: the feed moved to the jobly-dedicated pond host.
    expect(main).toContain('jobpond-jobly.pitchr.com.ng');
    expect(main).toContain('pool/search');
  });

  it('B2/B3: the apply:learned bridge (onLearnedSaved) ships in the preload bundle', () => {
    expect(preload).toContain('onLearnedSaved');
  });

  // 6th required marker (final v2 blockers): the B1 CDP launcher's test seam /
  // retry plumbing must be present in the shipped main bundle — a partially
  // packaged main (like the 0.2.1 build's D3) would drop it.
  it('B1: the launchContext test-seam property survives the bundle', () => {
    expect(main).toContain('launchContext');
  });

  // Lens fixes (5th marker set): the fuzzy learned-answer lookup must be in
  // the shipped main bundle, and the pdfjs worker registration (v8 QA D1 —
  // no dynamic import in the packaged main process) must survive bundling.
  it('lens fix: lookupBest (fuzzy learned lookup) is wired in the main bundle', () => {
    expect(main).toContain('lookupBest');
  });

  // 6th marker: the launchContext test seam (CDP-attach launcher wiring) must
  // survive the main bundle — proves the B1 launcher is injected, not dead code.
  it('B1 wiring: launchContext (CDP-attach launcher seam) is in the main bundle', () => {
    expect(main).toContain('launchContext');
  });

  it('v8 QA D1: the pdfjs static import + globalThis.pdfjsWorker registration ship in the main bundle', () => {
    expect(main).toContain('pdfjsWorker');
    expect(main).not.toMatch(/import\(\s*['"]pdfjs-dist/);
  });

  // Issue #273 (job intelligence): the fresh-match sweep + calibrated scoring
  // must survive the bundle — sweep ops in main, positive-tone labels in the
  // renderer, and the seen-store file marker in main.
  it('#273: fresh-match sweep ships in the main bundle', () => {
    expect(main).toContain('freshMatchSweep');
    expect(main).toContain('fresh_seen');
  });

  it('#273: positive-tone match labels ship in the renderer bundle', () => {
    expect(rendererSrc).toContain('Worth a look');
    expect(rendererSrc).toContain('Strong match');
  });
});
