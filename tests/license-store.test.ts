import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LicenseStore } from '../src/main/license-store';
import { MemorySafeStorage } from '../src/main/email-credentials';

/**
 * docs/DESIGN-auth-and-licensing.md §4.4 — license-store.test.ts: the
 * persist/reload round-trip through safeStorage; the corrupt file → the clean
 * "not activated" state; the deactivate clears.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeStore(): LicenseStore {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-license-store-'));
  dirs.push(dir);
  return new LicenseStore(dir, new MemorySafeStorage());
}

describe('LicenseStore', () => {
  it('round-trips a token through safeStorage (encrypted at rest)', () => {
    const store = makeStore();
    expect(store.getToken()).toBeNull();
    expect(store.hasToken()).toBe(false);
    store.saveToken('aaa.bbb');
    expect(store.hasToken()).toBe(true);
    // A fresh instance over the same dir reloads the persisted token.
    const dir = mkdtempSync(join(tmpdir(), 'jobly-license-store-'));
    dirs.push(dir);
    const first = new LicenseStore(dir, new MemorySafeStorage());
    first.saveToken('tok.part');
    const second = new LicenseStore(dir, new MemorySafeStorage());
    expect(second.getToken()).toBe('tok.part');
    // The at-rest file carries no plaintext.
    const fs = require('node:fs') as typeof import('node:fs');
    const raw = fs.readFileSync(join(dir, 'license-token.json'), 'utf8');
    expect(raw).not.toContain('tok.part');
    void store;
  });

  it('treats a corrupt store file as the clean not-activated state', () => {
    const store = makeStore();
    const dir = mkdtempSync(join(tmpdir(), 'jobly-license-store-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'license-token.json'), '{not json at all', 'utf8');
    const broken = new LicenseStore(dir, new MemorySafeStorage());
    expect(broken.getToken()).toBeNull();
    expect(broken.hasToken()).toBe(false);
    // And a re-activation rewrites it successfully.
    broken.saveToken('new.token');
    expect(broken.getToken()).toBe('new.token');
    void store;
  });

  it('deactivate clears the token', () => {
    const store = makeStore();
    store.saveToken('t.part');
    expect(store.hasToken()).toBe(true);
    store.clearToken();
    expect(store.getToken()).toBeNull();
    expect(store.hasToken()).toBe(false);
  });
});
