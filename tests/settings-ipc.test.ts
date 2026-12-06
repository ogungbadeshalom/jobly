import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SettingsStore, mergeAnswers } from '../src/main/settings-store';
import { LearnedAnswerStore } from '../src/main/learned-answers';

const dirs: string[] = [];
async function tmpPair(): Promise<{ settings: SettingsStore; learned: LearnedAnswerStore; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'jobly-settings-ipc-'));
  dirs.push(dir);
  return {
    dir,
    settings: await SettingsStore.create(join(dir, 'settings.db')),
    learned: await LearnedAnswerStore.create(join(dir, 'learned.db'))
  };
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('settings-wins lookup through the agent path', () => {
  it('settings answer beats a learned answer for the same question', async () => {
    const { settings, learned } = await tmpPair();
    learned.save('Are you authorized to work in the US?', 'Learned: yes');
    settings.saveAnswer('Are you authorized to work in the US?', 'Settings: yes, H1B');
    const lookup = (q: string) =>
      settings.lookupAnswer(q, (qq) => learned.lookupBest(qq));
    expect(lookup('Are you authorized to work in the US?')).toBe('Settings: yes, H1B');
  });

  it('falls back to learned when settings has no entry', async () => {
    const { settings, learned } = await tmpPair();
    learned.save('What is your notice period?', 'Two weeks');
    const lookup = (q: string) =>
      settings.lookupAnswer(q, (qq) => learned.lookupBest(qq));
    expect(lookup('What is your notice period?')).toBe('Two weeks');
  });

  it('mergeAnswers output is what the answers library displays (settings first on conflict)', async () => {
    const { settings, learned } = await tmpPair();
    learned.save('Salary expectations?', 'Learned $90k');
    settings.saveAnswer('Salary expectations?', 'Settings $100k');
    const merged = mergeAnswers(settings.listAnswers(), learned.list());
    const row = merged.find((a) => a.normalized === 'salary expectations');
    expect(row?.answer).toBe('Settings $100k');
  });
});

describe('application gate conditions', () => {
  it('profile gate passes only with name AND email', async () => {
    const { settings } = await tmpPair();
    settings.setProfile({ name: 'Ada' });
    expect(settings.hasProfileRequirements()).toBe(false);
    settings.setProfile({ email: 'ada@example.com' });
    expect(settings.hasProfileRequirements()).toBe(true);
  });

  it('email gate requires configured IMAP', async () => {
    const { settings } = await tmpPair();
    expect(settings.emailConfigured()).toBe(false);
    settings.setEmailConfig({ host: 'imap.gmail.com', port: 993, user: 'a@b.c', password: 'pw' });
    expect(settings.emailConfigured()).toBe(true);
  });
});
