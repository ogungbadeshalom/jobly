import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SettingsStore,
  mergeAnswers,
  applicationGate
} from '../src/main/settings-store';

const dirs: string[] = [];
async function tmpStore(): Promise<SettingsStore> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-settings-test-'));
  dirs.push(dir);
  return SettingsStore.create(join(dir, 'settings.db'));
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('SettingsStore profile', () => {
  it('returns an empty profile on a fresh db', async () => {
    const s = await tmpStore();
    expect(s.getProfile()).toEqual({ name: '', email: '', phone: '', location: '' });
  });

  it('saves and reloads profile fields', async () => {
    const s = await tmpStore();
    s.setProfile({ name: 'Ada Lovelace', email: 'ada@example.com' });
    const fresh = await SettingsStore.create(
      join(dirs[dirs.length - 1], 'settings.db')
    );
    expect(fresh.getProfile().name).toBe('Ada Lovelace');
    expect(fresh.getProfile().email).toBe('ada@example.com');
  });

  it('hasProfileRequirements false until name AND email exist', async () => {
    const s = await tmpStore();
    expect(s.hasProfileRequirements()).toBe(false);
    s.setProfile({ name: 'Ada' });
    expect(s.hasProfileRequirements()).toBe(false);
    s.setProfile({ email: 'ada@example.com' });
    expect(s.hasProfileRequirements()).toBe(true);
  });
});

describe('SettingsStore answers (settings wins)', () => {
  it('stores and lists answers', async () => {
    const s = await tmpStore();
    const a = s.saveAnswer('Are you authorized to work in the US?', 'Yes');
    expect(a.answer).toBe('Yes');
    expect(s.listAnswers()).toHaveLength(1);
  });

  it('updates an answer with the same normalized question', async () => {
    const s = await tmpStore();
    s.saveAnswer('Are you authorized to work in the U.S.?', 'Yes');
    s.saveAnswer('are you authorized to work in the US', 'Yes, H1B');
    expect(s.listAnswers()).toHaveLength(1);
    expect(s.listAnswers()[0].answer).toBe('Yes, H1B');
  });

  it('deletes answers by id', async () => {
    const s = await tmpStore();
    const a = s.saveAnswer('What is your notice period?', 'Immediately');
    s.deleteAnswer(a.id);
    expect(s.listAnswers()).toHaveLength(0);
  });
});

describe('mergeAnswers — settings wins over learned', () => {
  it('settings answer overrides learned answer with same normalized question', () => {
    const merged = mergeAnswers(
      [{ id: 1, question: 'Work authorization?', normalized: 'work authorization', answer: 'From settings' }],
      [{ id: 9, question: 'work authorization', normalized: 'work authorization', answer: 'Learned in chat' }]
    );
    expect(merged.find((a) => a.normalized === 'work authorization')?.answer).toBe(
      'From settings'
    );
  });

  it('keeps learned answers with no settings counterpart', () => {
    const merged = mergeAnswers(
      [],
      [{ id: 9, question: 'Notice period?', normalized: 'notice period', answer: '2 weeks' }]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].answer).toBe('2 weeks');
  });

  it('keeps settings-only answers', () => {
    const merged = mergeAnswers(
      [{ id: 1, question: 'Salary?', normalized: 'salary', answer: '$100k' }],
      []
    );
    expect(merged).toHaveLength(1);
  });
});

describe('SettingsStore email config', () => {
  it('round-trips IMAP config and emailRequired gate', async () => {
    const s = await tmpStore();
    expect(s.emailConfigured()).toBe(false);
    s.setEmailConfig({ host: 'imap.gmail.com', port: 993, user: 'me@gmail.com', password: 'pw' });
    expect(s.emailConfigured()).toBe(true);
    expect(s.getEmailConfig()!.host).toBe('imap.gmail.com');
    s.clearEmailConfig();
    expect(s.emailConfigured()).toBe(false);
  });
});

describe('applicationGate', () => {
  it('blocks with both reasons when nothing is set', () => {
    const g = applicationGate({ hasProfile: false, hasEmail: false });
    expect(g.allowed).toBe(false);
    expect(g.reasons).toContain('profile');
    expect(g.reasons).toContain('email');
  });

  it('allows when profile + email are configured', () => {
    expect(
      applicationGate({ hasProfile: true, hasEmail: true }).allowed
    ).toBe(true);
  });
});

describe('SettingsStore onboarding state', () => {
  it('defaults to not_started', async () => {
    const s = await tmpStore();
    expect(s.getOnboardingStatus()).toBe('not_started');
  });

  it('persists completed / skipped status', async () => {
    const s = await tmpStore();
    s.setOnboardingStatus('skipped');
    const fresh = await SettingsStore.create(
      join(dirs[dirs.length - 1], 'settings.db')
    );
    expect(fresh.getOnboardingStatus()).toBe('skipped');
  });
});

describe('SettingsStore preferences', () => {
  it('round-trips preference values', async () => {
    const s = await tmpStore();
    expect(s.getPreference('showApplyBrowser')).toBeNull();
    s.setPreference('showApplyBrowser', false);
    expect(s.getPreference('showApplyBrowser')).toBe(false);
    s.setPreference('chromeProfile', 'Default');
    expect(s.getPreference('chromeProfile')).toBe('Default');
  });
});
