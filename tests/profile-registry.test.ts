import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  ProfileRegistry,
  DEFAULT_PROFILE_ID
} from '../src/main/profile-registry';

/**
 * Issue #153 Phase 1 — named Chrome profile registry.
 *
 * Store: chrome-profile/profiles.json — { profiles: [{ id, name, createdAt,
 * lastUsedAt, source, userDataDir }] }; dirs at chrome-profile/<id>/.
 *
 * Rules under test:
 * - CRUD: list / create (optionally seeded from the user's default) / delete
 *   (removes the profile's OWN dir — disposable copies, never live data) /
 *   touch.
 * - resolveProfile: a 'user-snapshot' profile seeds ONCE via
 *   copyProfileSnapshot semantics, then flips source to 'prior-run' (reuse —
 *   no re-copy, no re-login on the next run). Any named profile resolves to
 *   prior-run after first use.
 * - Backward compat: the implicit default profile is absent from profiles.json
 *   and resolves to today's behavior (fresh snapshot dir per run).
 *
 * Each test builds its OWN registry root inline (no shared module state).
 */

function makeRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'jobly-profile-reg-'));
}

function makeUserChrome(seedCookie = 'v1'): string {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'jobly-user-chrome-'));
  fs.mkdirSync(path.join(src, 'Default'), { recursive: true });
  fs.writeFileSync(path.join(src, 'Local State'), '{}');
  fs.writeFileSync(path.join(src, 'Default', 'Cookies'), seedCookie);
  return src;
}

describe('ProfileRegistry CRUD (#153 phase 1)', () => {
  it('creates a profile with id, name, timestamps and its own dir', () => {
    const reg = new ProfileRegistry(makeRoot());
    const p = reg.createProfile('LinkedIn campaigns');
    expect(p.id).toBeTruthy();
    expect(p.name).toBe('LinkedIn campaigns');
    expect(p.createdAt).toBeGreaterThan(0);
    expect(p.lastUsedAt).toBeGreaterThan(0);
    expect(p.source).toBe('fresh');
    expect(fs.existsSync(p.userDataDir)).toBe(true);
    expect(p.userDataDir).toContain(p.id);
  });

  it('persists profiles across registry instances (profiles.json)', () => {
    const root = makeRoot();
    const reg = new ProfileRegistry(root);
    const p = reg.createProfile('persisted');
    const reg2 = new ProfileRegistry(root);
    expect(reg2.listProfiles().map((x) => x.id)).toContain(p.id);
  });

  it('creates a seeded profile from a source dir with source=user-snapshot', () => {
    const src = makeUserChrome();
    const reg = new ProfileRegistry(makeRoot());
    const p = reg.createProfile('seeded', { seedFromUserProfile: src });
    expect(p.source).toBe('user-snapshot');
    expect(fs.existsSync(path.join(p.userDataDir, 'Local State'))).toBe(true);
    expect(fs.existsSync(path.join(p.userDataDir, 'Default', 'Cookies'))).toBe(true);
    fs.rmSync(src, { recursive: true, force: true });
  });

  it('touchProfile bumps lastUsedAt', async () => {
    const reg = new ProfileRegistry(makeRoot());
    const p = reg.createProfile('t');
    const before = p.lastUsedAt;
    await new Promise((r) => setTimeout(r, 5));
    reg.touchProfile(p.id);
    expect(reg.getProfile(p.id)!.lastUsedAt).toBeGreaterThanOrEqual(before);
  });

  it('deleteProfile removes the record AND its own dir, never the root', () => {
    const root = makeRoot();
    const reg = new ProfileRegistry(root);
    const p = reg.createProfile('doomed');
    const dir = p.userDataDir;
    expect(fs.existsSync(dir)).toBe(true);
    reg.deleteProfile(p.id);
    expect(fs.existsSync(dir)).toBe(false);
    // fresh instance reads only THIS root's file — must be empty
    expect(new ProfileRegistry(root).listProfiles()).toHaveLength(0);
    expect(fs.existsSync(root)).toBe(true);
  });

  it('deleteProfile on unknown id throws', () => {
    const reg = new ProfileRegistry(makeRoot());
    expect(() => reg.deleteProfile('nope')).toThrow();
  });

  it('rejects duplicate names', () => {
    const reg = new ProfileRegistry(makeRoot());
    reg.createProfile('dup');
    expect(() => reg.createProfile('dup')).toThrow(/exists/i);
  });
});

describe('resolveProfile (#153 phase 1)', () => {
  it('user-snapshot profile seeds once then flips to prior-run (no re-copy)', () => {
    const src = makeUserChrome('v1');
    const root = makeRoot();
    const reg = new ProfileRegistry(root);
    const p = reg.createProfile('s', { seedFromUserProfile: src });
    const marker = path.join(p.userDataDir, 'Default', 'Cookies');

    const dir1 = reg.resolveProfile(p.id);
    expect(dir1).toBe(p.userDataDir);
    expect(reg.getProfile(p.id)!.source).toBe('prior-run');

    // user's cookie file changes; a prior-run profile must NOT re-copy
    fs.writeFileSync(path.join(src, 'Default', 'Cookies'), 'v2');
    const dir2 = reg.resolveProfile(p.id);
    expect(dir2).toBe(p.userDataDir);
    expect(fs.readFileSync(marker, 'utf8')).toBe('v1');

    fs.rmSync(src, { recursive: true, force: true });
  });

  it('named profile reuses its dir unchanged after first resolve', () => {
    const root = makeRoot();
    const reg = new ProfileRegistry(root);
    const p = reg.createProfile('reuse');
    const marker = path.join(p.userDataDir, 'marker.txt');
    fs.writeFileSync(marker, 'session-state');
    const dir = reg.resolveProfile(p.id);
    expect(dir).toBe(p.userDataDir);
    expect(fs.existsSync(marker)).toBe(true);
    expect(reg.getProfile(p.id)!.source).toBe('prior-run');
  });

  it('DEFAULT_PROFILE_ID resolves to the legacy single-profile dir (backward compat)', () => {
    const root = makeRoot();
    const reg = new ProfileRegistry(root);
    const dir = reg.resolveProfile(DEFAULT_PROFILE_ID);
    expect(dir).toBe(path.join(root, 'chrome-profile'));
    // default profile is NOT stored in profiles.json
    expect(new ProfileRegistry(root).listProfiles()).toHaveLength(0);
  });

  it('unknown profile id throws', () => {
    const reg = new ProfileRegistry(makeRoot());
    expect(() => reg.resolveProfile('ghost')).toThrow(/unknown/i);
  });

  it('missing/corrupt profiles.json self-heals to an empty registry', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'profiles.json'), '{not json');
    const reg = new ProfileRegistry(root);
    expect(reg.listProfiles()).toHaveLength(0);
  });
});
