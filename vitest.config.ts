import { defineConfig } from 'vitest/config';

/**
 * QA r47 — the documented load-flake cap. Tests crossing the 5s vitest
 * default under FULL-SUITE load (the r451/r534-class flake: the box runs
 * other sessions' suites concurrently, and vitest's default parallelism = all
 * cores oversubscribes it). The cap bounds vitest's worker pool so a full
 * suite costs the same whether the box is busy or idle — the arbiter rule
 * (rerun the failed file) stays, but the reruns stop being needed.
 */
const MAX_TEST_THREADS = 4;

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    poolOptions: {
      threads: { maxThreads: MAX_TEST_THREADS }
    },
    environmentMatchGlobs: [
      ['tests/form-extractor.test.ts', 'jsdom'],
      ['tests/**/*-modal.test.tsx', 'jsdom'],
      ['tests/**/*-panel.test.tsx', 'jsdom'],
      ['tests/**/*-ui.test.tsx', 'jsdom']
    ]
  }
});
