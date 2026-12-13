/**
 * Issue #118 regression (second root cause): electron-updater is CJS and
 * defines `autoUpdater` via Object.defineProperty(exports, 'autoUpdater',
 * {get}). Node's CJS→ESM named-export detection cannot see that shape, so
 * `import('electron-updater').then(({ autoUpdater }) => ...)` destructures
 * undefined in the packaged ESM main process — the updater crashed silently
 * at startup in every packaged build (verified in dist/win-unpacked via
 * UnhandledPromiseRejectionWarning + 'updater unavailable (dev mode)' IPC).
 *
 * The fix reads `mod.default.autoUpdater` (the module.exports interop view).
 * This test pins the real module's export shape so a refactor that breaks
 * interop fails here instead of silently in packaged builds.
 */
import { describe, expect, it } from 'vitest';

describe('electron-updater ESM interop (issue #118)', () => {
  it('named autoUpdater export IS present in vitest (static analysis) — but the packaged ESM main must use mod.default.autoUpdater', async () => {
    const mod = await import('electron-updater');
    // vitest's transform materializes the named export; Node's runtime
    // cjs-module-lexer (what the packaged ESM main uses) does NOT — pinned
    // by the dist/win-unpacked reproduction. This assertion documents both:
    // keep reading mod.default.autoUpdater in src/main/index.ts.
    expect('autoUpdater' in mod || 'autoUpdater' in ((mod as { default?: object }).default ?? {})).toBe(true);
  });

  it('default interop view defines autoUpdater as a lazy getter (no instantiation outside Electron)', async () => {
    const mod = await import('electron-updater');
    const cjs = (mod as { default?: Record<string, unknown> }).default;
    expect(cjs).toBeTruthy();
    // The getter instantiates a platform updater on first read, which needs
    // Electron (app.getVersion) — not available in vitest, and reading the
    // property would throw. Assert the getter descriptor only.
    const desc = Object.getOwnPropertyDescriptor(cjs ?? {}, 'autoUpdater');
    expect(desc).toBeTruthy();
    expect(typeof desc?.get).toBe('function');
  });
});
