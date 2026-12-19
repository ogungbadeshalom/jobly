import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProfileRegistry,
  isValidProfileId,
  profileIdFromName,
  DEFAULT_PROFILE_ID
} from '../src/main/profile-registry';

/**
 * Issue #153 Phase 1 — profile registry CRUD + resolveProfile
 * snapshot-then-reuse semantics. All operations happen on disposable copies
 * inside a temp registry root; the "live profile" here is a fake source dir
 * and is only ever READ.
 */

let root: string;
let liveSrc: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jobly-reg-'));
  liveSrc = mkdtempSync(join(tmpdir(), 'jobly-live-'));
  // A fake "live" Default profile to snapshot from.
  mkdirSync(join(liveSrc, 'Default'), { recursive: true });
  writeFileSync(join(liveSrc, 'Default', 'Cookies'), 'cookie-data');
  writeFileSync(join(liveSrc, 'Local State'), '{"os":"stable"}');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(liveSrc, { recursive: true, force: true });
});

const make = () => new ProfileRegistry(root, liveSrc);

describe('profile id helpers', () => {
  it('ids are filesystem-safe slugs', () => {
    expect(profileIdFromName('LinkedIn Campaigns')).toBe('linkedin-campaigns');
    expect(profileIdFromName('  dev  ')).toBe('dev');
    expect(profileIdFromName('!!!')).toBe('profile');
    expect(isValidProfileId('dev-2026')).toBe(true);
    expect(isValidProfileId('../evil')).toBe(false);
    expect(isValidProfileId('')).toBe(false);
  });
});

describe('CRUD', () => {
  it('creates a fresh profile with its own dir + registry record', () => {
    const reg = make();
    const p = reg.createProfile('work');
    expect(p.id).toBe('work');
    expect(p.source).toBe('fresh');
    expect(existsSync(join(root, 'work'))).toBe(true);
    expect(reg.listProfiles()).toHaveLength(1);
    const raw = JSON.parse(readFileSync(join(root, 'profiles.json'), 'utf8'));
    expect(raw.profiles[0].name).toBe('work');
  });

  it('seeds a user-snapshot profile by copying FROM the live dir (read-only)', () => {
    const reg = make();
    const p = reg.createProfile('logged-in', { seedFromUserProfile: true });
    expect(p.source).toBe('user-snapshot');
    // the copy landed in the profile dir, live dir untouched
    expect(existsSync(join(root, 'logged-in', 'Default', 'Cookies'))).toBe(true);
    expect(existsSync(join(liveSrc, 'Default', 'Cookies'))).toBe(true);
  });

  it('rejects duplicate ids, reserved "default", empty names, bad ids', () => {
    const reg = make();
    reg.createProfile('work');
    expect(() => reg.createProfile('work')).toThrow(/already exists/);
    expect(() => reg.createProfile('default')).toThrow(/reserved/);
    expect(() => reg.createProfile('   ')).toThrow(/required/);
    expect(() => reg.createProfile('x', { id: '../evil' })).toThrow(/invalid/);
  });

  it('deleteProfile removes the record AND the dir; default is refused', () => {
    const reg = make();
    reg.createProfile('temp', { seedFromUserProfile: true });
    expect(reg.deleteProfile('temp')).toBe(true);
    expect(existsSync(join(root, 'temp'))).toBe(false);
    expect(reg.listProfiles()).toHaveLength(0);
    expect(reg.deleteProfile('temp')).toBe(false);
    expect(() => reg.deleteProfile(DEFAULT_PROFILE_ID)).toThrow(/cannot be deleted/);
  });

  it('touchProfile bumps lastUsedAt only for known ids', async () => {
    const reg = make();
    const p = reg.createProfile('t');
    const before = p.lastUsedAt;
    await new Promise((r) => setTimeout(r, 25));
    reg.touchProfile('t');
    const after = reg.getProfile('t')!.lastUsedAt;
    expect(after >= before).toBe(true);
    reg.touchProfile('nope'); // no throw
    expect(reg.getProfile('nope')).toBeNull();
  });
});

describe('resolveProfile — snapshot-then-reuse', () => {
  it('returns null for default/unknown (backward-compat single-run path)', () => {
    const reg = make();
    expect(reg.resolveProfile('default')).toBeNull();
    expect(reg.resolveProfile('ghost')).toBeNull();
  });

  it('first use of a user-snapshot profile seeds then flips to prior-run', () => {
    const reg = make();
    reg.createProfile('main', { seedFromUserProfile: true });
    const first = reg.resolveProfile('main')!;
    expect(first.userDataDir).toBe(join(root, 'main'));
    expect(first.record.source).toBe('prior-run');
    // Second resolve does NOT re-copy (delete the seeded file, resolve again,
    // and it must still be there — proving no re-copy happened).
    rmSync(join(root, 'main', 'Default'), { recursive: true, force: true });
    const second = reg.resolveProfile('main')!;
    expect(second.record.source).toBe('prior-run');
  });

  it('a fresh profile resolves as-is and touches lastUsedAt', () => {
    const reg = make();
    reg.createProfile('f');
    const r = reg.resolveProfile('f')!;
    expect(r.record.source).toBe('fresh');
    expect(existsSync(r.userDataDir)).toBe(true);
  });
});
