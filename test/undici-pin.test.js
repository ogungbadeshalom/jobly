import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * Guard against undici pin drift (#360-qa follow-up).
 *
 * The main process imports undici at runtime (src/main/fetch-dispatcher.ts,
 * installed app-wide in src/main/index.ts), so package.json must declare it
 * with an EXACT version. jsdom's devDependencies pull `undici: ^8.12.3`; if
 * the root spec is ever removed or widened to a range, npm hoists undici
 * 8.14.1 to the top level and the Electron 33 (Node 20) main process crashes
 * at cold start:
 *   - undici 8.14.1: esbuild hoists the sqlite cache interceptor's
 *     require('node:sqlite') to a top-level ESM import
 *     -> ERR_UNKNOWN_BUILTIN_MODULE (no node:sqlite on Node 20)
 *   - undici 8.12.3: interceptor/decompress.js builds a zstd stream
 *     unconditionally -> TypeError: Cannot read properties of undefined
 *     (reading 'bind')
 * Nothing else fails when this drifts: the vitest suites run under Node 22,
 * where undici 8.x works fine, and CI never cold-starts Electron. This file
 * is the only tripwire, so it must stay dependency-free (node --test).
 *
 * The pin VALUE rides the 6.x line: 6.25.0 → 6.29.2 (2026-12-28 security
 * audit) moved the pin to the latest 6.x to clear the published 6.x advisory
 * set (GHSA-2m5v-pch6-74hx TLS validation bypass, GHSA-8xcm-r25x-g524
 * response desync, and the rest — see `npm audit`). The exact-pin invariant
 * (8.x must never hoist to the top level) is unchanged.
 */

const PIN = '6.29.2';

const readJson = (relativePath) =>
  JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8'));

test('package.json declares undici as an exact pin (no range)', () => {
  const pkg = readJson('../package.json');
  assert.equal(
    pkg.dependencies.undici,
    PIN,
    `dependencies.undici must be the exact pin "${PIN}" — a range (or a missing entry) lets npm hoist jsdom's undici ^8.12.3 to the top level, which crashes Electron 33 cold start`,
  );
});

test('package-lock.json resolves the top-level undici to the pin as a runtime dependency', () => {
  const lock = readJson('../package-lock.json');
  assert.equal(
    lock.packages[''].dependencies.undici,
    PIN,
    'the lockfile root package must carry the exact pin',
  );

  const topLevel = lock.packages['node_modules/undici'];
  assert.ok(topLevel, 'the lockfile must contain node_modules/undici');
  assert.equal(
    topLevel.version,
    PIN,
    'top-level node_modules/undici must be the exact pin (6.29.2) — 8.x crashes Electron 33 (Node 20) at cold start',
  );
  assert.ok(
    !('dev' in topLevel),
    'top-level undici is a runtime dependency of the main process and must not be marked dev-only',
  );
});

test('any other undici copy in the lockfile stays nested (invisible to the app)', () => {
  const lock = readJson('../package-lock.json');
  const undiciKeys = Object.keys(lock.packages).filter(
    (key) => key === 'undici' || key.endsWith('/undici'),
  );
  assert.ok(undiciKeys.length >= 1, 'the lockfile must contain at least one undici entry');

  for (const key of undiciKeys) {
    if (key === 'node_modules/undici') continue;
    const nestedScopes = key.split('/').filter((segment) => segment === 'node_modules').length;
    assert.ok(
      nestedScopes >= 2,
      `undici entry "${key}" is resolvable from the app root — only node_modules/undici (${PIN}) may sit at the top level`,
    );
  }
});
