import { defineConfig } from 'vitest/config';

/**
 * QA r47 — the documented load-flake cap. Tests crossing the 5s vitest
 * default under FULL-SUITE load (the r451/r534-class flake: the box runs
 * other sessions' suites concurrently, and vitest's default parallelism = all
 * cores oversubscribes it). The cap bounds vitest's worker pool so a full
 * suite costs the same whether the box is busy or idle — the arbiter rule
 * (rerun the failed file) stays, but the reruns stop being needed.
 */
const MAX_TEST_WORKERS = 4;

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    poolOptions: {
      // vitest 2.x defaults to the forks pool (node_modules/vitest/dist/config.js:
      // `pool: "forks"`), so poolOptions.threads would cap NOTHING — the knob the
      // forks pool actually reads is forks.maxForks (resolveConfig: `maxThreads =
      // poolOptions.maxForks ?? ctx.config.maxWorkers ?? threadsCount`).
      forks: { maxForks: MAX_TEST_WORKERS }
    },
    environmentMatchGlobs: [
      ['tests/form-extractor.test.ts', 'jsdom'],
      ['tests/**/*-modal.test.tsx', 'jsdom'],
      ['tests/**/*-panel.test.tsx', 'jsdom'],
      ['tests/**/*-ui.test.tsx', 'jsdom']
    ]
  }
});
