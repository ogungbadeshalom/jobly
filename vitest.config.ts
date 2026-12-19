import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    environmentMatchGlobs: [
      ['tests/form-extractor.test.ts', 'jsdom'],
      ['tests/**/*-modal.test.tsx', 'jsdom'],
      ['tests/**/*-panel.test.tsx', 'jsdom'],
      ['tests/**/*-ui.test.tsx', 'jsdom']
    ]
  }
});
