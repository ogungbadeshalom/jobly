import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from '../src/main/settings-store';
import { containsMaskedPhone, repairMaskedPhone } from '../src/main/privacy-guard';

/**
 * Issue #169 / #159 — phone corruption (CRITICAL).
 *
 * The v0.3.7 packaged binary stored '+155****4567' (literal asterisks) into
 * settings_profile.phone — every application then carried a dead number.
 *
 * Contract:
 * 1. setProfile stores EXACTLY what the user typed (digits intact).
 * 2. A stored masked value (asterisks in the middle of a phone-shaped
 *    string) is detected and scrubbed by a startup migration — the user
 *    re-enters it (the raw value is unrecoverable from the mask).
 * 3. The mask is display-only everywhere: no code path may write a masked
 *    value back to the store.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function tmpStore(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-phone-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}

describe('#159 phone corruption — store round-trip', () => {
  it('setProfile stores the typed phone with all digits intact', async () => {
    const s = await tmpStore();
    s.setProfile({ name: 'Ada', email: 'ada@example.com', phone: '+15551234567', location: '' });
    expect(s.getProfile().phone).toBe('+15551234567');
  });

  it('formatted input keeps separators (no normalization loss)', async () => {
    const s = await tmpStore();
    s.setProfile({ name: 'Ada', email: 'a@e.com', phone: '+1 (555) 123-4567', location: '' });
    expect(s.getProfile().phone).toBe('+1 (555) 123-4567');
  });

  it('merge-set keeps the stored phone when other fields change', async () => {
    const s = await tmpStore();
    s.setProfile({ name: 'Ada', email: 'a@e.com', phone: '+15551234567', location: 'London' });
    s.setProfile({ name: 'Ada L', email: 'ada@e.com' });
    expect(s.getProfile().phone).toBe('+15551234567');
  });
});

describe('#159 phone corruption — migration scrubs stored masked values', () => {
  it('a masked phone in the store is detected and cleared on startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-phone-masked-'));
    dirs.push(dir);
    const dbPath = join(dir, 'settings.db');
    const s = await SettingsStore.create(dbPath);
    // Simulate the v0.3.7 corruption: a masked value already in the store.
    s.setProfile({ name: 'Ada', email: 'a@e.com', phone: '+155****4567', location: '' });
    s.close();

    // Fresh open runs the migration — the masked value must NOT survive.
    const fresh = await SettingsStore.create(dbPath);
    const phone = fresh.getProfile().phone;
    expect(containsMaskedPhone(phone)).toBe(false);
    expect(phone).toBe(''); // unrecoverable from the mask → cleared for re-entry
  });

  it('a normal phone is untouched by the migration', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-phone-ok-'));
    dirs.push(dir);
    const dbPath = join(dir, 'settings.db');
    const s = await SettingsStore.create(dbPath);
    s.setProfile({ name: 'Ada', email: 'a@e.com', phone: '+15551234567', location: '' });
    s.close();
    const fresh = await SettingsStore.create(dbPath);
    expect(fresh.getProfile().phone).toBe('+15551234567');
  });
});

describe('#159 detection helper', () => {
  it('detects masked shapes, passes clean shapes', () => {
    expect(containsMaskedPhone('+155****4567')).toBe(true);
    expect(containsMaskedPhone('555-***-4567')).toBe(true);
    expect(containsMaskedPhone('+15551234567')).toBe(false);
    expect(containsMaskedPhone('+1 (555) 123-4567')).toBe(false);
    expect(containsMaskedPhone('')).toBe(false);
  });

  it('repairMaskedPhone clears masked values and keeps real ones', () => {
    expect(repairMaskedPhone('+155****4567')).toBe('');
    expect(repairMaskedPhone('+15551234567')).toBe('+15551234567');
  });
});
