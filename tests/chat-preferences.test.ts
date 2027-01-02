import { describe, expect, it, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore } from '../src/main/settings-store';
import {
  saveChatPreference,
  loadChatPreferences
} from '../src/main/chat-preferences';

// Issue #560 angle 3: "always remote only" persists as a saved preference —
// source-labeled like the answer library (prepared-answers.ts's
// source + evidence pattern), so the owner can see WHERE a standing rule
// came from. Chat preferences live in the settings store (settings_kv) under
// one key, and apply to every future plan until removed.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpSettings(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-chat-pref-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}

describe('chat preferences — the source-labeled standing rules', () => {
  it('a saved preference persists and carries its source + evidence', async () => {
    const settings = await tmpSettings();
    saveChatPreference(settings, { kind: 'remoteOnly' }, 'always remote only');
    const prefs = loadChatPreferences(settings);
    expect(prefs).toHaveLength(1);
    expect(prefs[0].filter).toEqual({ kind: 'remoteOnly' });
    expect(prefs[0].source).toBe('chat');
    expect(prefs[0].evidence).toBe('always remote only');
    expect(typeof prefs[0].at).toBe('number');
    settings.close();
  });

  it('an exclusion preference saves with its company', async () => {
    const settings = await tmpSettings();
    saveChatPreference(settings, { kind: 'excludeCompany', company: 'Amazon' }, 'never apply to Amazon');
    expect(loadChatPreferences(settings)[0].filter).toEqual({
      kind: 'excludeCompany',
      company: 'Amazon'
    });
    settings.close();
  });

  it('saving the same rule twice does not duplicate it', async () => {
    const settings = await tmpSettings();
    saveChatPreference(settings, { kind: 'remoteOnly' }, 'always remote only');
    saveChatPreference(settings, { kind: 'remoteOnly' }, 'always remote only please');
    expect(loadChatPreferences(settings)).toHaveLength(1);
    settings.close();
  });

  it('an empty or corrupt store reads as no preferences', async () => {
    const settings = await tmpSettings();
    expect(loadChatPreferences(settings)).toEqual([]);
    settings.setPreference('chat-preferences', 'not json at all' as unknown as string);
    expect(loadChatPreferences(settings)).toEqual([]);
    settings.close();
  });
});
