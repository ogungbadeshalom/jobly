import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from '../src/main/settings-store';
import {
  AUTONOMY_MODES,
  DEFAULT_AUTONOMY_MODE,
  normalizeAutonomyMode,
  shouldAutoSubmit
} from '../src/main/autonomy';

const dirs: string[] = [];
async function tmpStore(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-autonomy-test-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('autonomy mode setting', () => {
  it('defaults to guided', async () => {
    const s = await tmpStore();
    expect(DEFAULT_AUTONOMY_MODE).toBe('guided');
    expect(s.getAutonomyMode()).toBe('guided');
  });

  it('persists each level across reload', async () => {
    for (const mode of ['ask-first', 'guided', 'full-auto'] as const) {
      const dir = mkdtempSync(join(tmpdir(), 'jobly-autonomy-persist-'));
      dirs.push(dir);
      const s = await SettingsStore.create(join(dir, 'settings.db'));
      s.setAutonomyMode(mode);
      const fresh = await SettingsStore.create(join(dir, 'settings.db'));
      expect(fresh.getAutonomyMode()).toBe(mode);
    }
  });

  it('normalizes unknown values to guided and exposes the three levels in order', async () => {
    expect(AUTONOMY_MODES).toEqual(['ask-first', 'guided', 'full-auto']);
    expect(normalizeAutonomyMode('full-auto')).toBe('full-auto');
    expect(normalizeAutonomyMode('nonsense')).toBe('guided');
    const s = await tmpStore();
    s.setPreference('autonomyMode', 'garbage');
    expect(s.getAutonomyMode()).toBe('guided');
  });
});

describe('full-auto auto-submit safety', () => {
  it('only auto-submits in full-auto when no required question is unanswered', () => {
    expect(shouldAutoSubmit('ask-first', { unansweredRequired: [] })).toBe(false);
    expect(shouldAutoSubmit('guided', { unansweredRequired: [] })).toBe(false);
    expect(shouldAutoSubmit('full-auto', { unansweredRequired: [] })).toBe(true);
    expect(shouldAutoSubmit('full-auto', { unansweredRequired: ['Why us?'] })).toBe(false);
  });
});
