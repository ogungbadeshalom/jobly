// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { ChatStore } from '../src/main/db';
import { CQ_PRESETS } from '../src/renderer/cq-presets';

/**
 * UI round 2 (issue: 6 user complaints):
 *  1. Settings tab icons (lucide, per tab)
 *  2. Backdrop blur behind the Settings modal
 *  3. Right-click chat → Delete chat (confirm; removes chat + messages)
 *  4. Analytics button opens the analytics view, not Settings
 *  5. C.Q presets — pre-added common job-application questions
 *  6. Light/dark theme toggle (data-theme attribute, persisted)
 */

const dirs: string[] = [];
beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-theme');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const conversationFixture = () => [{ id: 5, title: 'Find me jobs', created_at: 'now' }];

const settingsFixture = (overrides: Record<string, unknown> = {}) => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null },
  ...overrides
});

// ── 1. Settings tab icons ────────────────────────────────────────────────

describe('settings tab icons', () => {
  it('each settings tab renders an aria-hidden lucide icon beside its label', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Profile' })).toBeTruthy());
    for (const t of ['Profile', 'Resume', 'Career history', 'Answers library', 'C.Q', 'Email access', 'Billing', 'Preferences', 'Appearance']) {
      const tab = screen.getByRole('tab', { name: t });
      expect(tab.querySelector('svg[aria-hidden="true"]'), `tab "${t}" has icon`).not.toBeNull();
      expect(tab.textContent).toContain(t);
    }
  });
});

// ── 2. Backdrop blur behind Settings ─────────────────────────────────────

describe('settings backdrop blur', () => {
  const css = () => readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

  it('the dialog overlay applies a backdrop blur so the app behind it is blurred', () => {
    const cssText = css();
    // UI fixes round 2: Settings is a shadcn Dialog — blur lives on .shad-overlay.
    expect(cssText).toMatch(/\.shad-overlay[^}]*backdrop-filter:\s*blur\(/);
  });

  it('overlay only renders while Settings is open (blur removed cleanly on close)', () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    const { rerender } = render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    expect(document.querySelector('.shad-overlay')).not.toBeNull();
    rerender(React.createElement(SettingsModal, { open: false, onClose: () => {} }));
    expect(document.querySelector('.shad-overlay')).toBeNull();
  });
});

// ── 3. Right-click chat → delete ─────────────────────────────────────────

describe('right-click chat delete', () => {
  it('ChatStore.deleteConversation removes the conversation and its messages', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jobly-delconv-'));
    dirs.push(dir);
    const dbPath = join(dir, 'chat.db');
    const store = await ChatStore.create(dbPath);
    const conv = store.createConversation();
    store.appendMessage(conv.id, 'user', 'hello');
    store.appendMessage(conv.id, 'assistant', 'hi');
    store.deleteConversation(conv.id);
    expect(store.listConversations()).toHaveLength(0);
    expect(store.loadMessages(conv.id)).toHaveLength(0);
    const fresh = await ChatStore.create(dbPath);
    expect(fresh.listConversations()).toHaveLength(0);
  });

  it('context menu on a conversation offers Delete chat and deletes after AlertDialog confirm', async () => {
    const deleteConversation = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listConversations: () => Promise.resolve(conversationFixture()),
      deleteConversation
    });
    render(React.createElement(App));
    const item = await screen.findByRole('button', { name: 'Find me jobs' });
    fireEvent.contextMenu(item);
    fireEvent.click(screen.getByRole('menuitem', { name: /delete chat/i }));
    // Fix 5: the confirm is now the shadcn AlertDialog, not window.confirm.
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith(5));
  });

  it('cancelling the AlertDialog keeps the chat', async () => {
    const deleteConversation = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listConversations: () => Promise.resolve(conversationFixture()),
      deleteConversation
    });
    render(React.createElement(App));
    const item = await screen.findByRole('button', { name: 'Find me jobs' });
    fireEvent.contextMenu(item);
    fireEvent.click(screen.getByRole('menuitem', { name: /delete chat/i }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(deleteConversation).not.toHaveBeenCalled();
  });

  it('a deleted active chat clears the message pane', async () => {
    let conversations: Array<{ id: number; title: string }> = [{ id: 5, title: 'Find me jobs' }];
    __setApiOverride({
      listConversations: () => Promise.resolve(conversations),
      loadConversation: () =>
        Promise.resolve({
          conversation: { id: 5, title: 'Find me jobs' },
          messages: [{ role: 'user', content: 'hello' }]
        }),
      deleteConversation: (_id: number) => {
        conversations = [];
        return Promise.resolve({ ok: true });
      }
    });
    render(React.createElement(App));
    const item = await screen.findByRole('button', { name: 'Find me jobs' });
    fireEvent.click(item); // open it
    expect(await screen.findByText('hello')).toBeTruthy();
    fireEvent.contextMenu(item);
    fireEvent.click(screen.getByRole('menuitem', { name: /delete chat/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('hello')).toBeNull());
  });
});

// ── 4. Analytics button wiring ───────────────────────────────────────────

describe('analytics button wiring', () => {
  it('clicking Analytics opens the analytics view, not Settings', async () => {
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      getApplyQueue: () =>
        Promise.resolve([
          {
            job_id: 'j1',
            title: 'Engineer',
            company: 'Acme',
            state: 'submitted',
            excluded: false
          }
        ])
    });
    render(React.createElement(App));
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    expect(await screen.findByRole('dialog', { name: /analytics/i })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Profile' })).toBeNull();
  });

  it('Settings button still opens Settings', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(React.createElement(App));
    fireEvent.click(screen.getByRole('button', { name: /^settings$/i }));
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeTruthy();
  });
});

// ── 5. C.Q presets ───────────────────────────────────────────────────────

describe('C.Q presets', () => {
  it('ships ~8 preset questions including the expected ones', () => {
    expect(CQ_PRESETS.length).toBeGreaterThanOrEqual(8);
    expect(CQ_PRESETS.length).toBeLessThanOrEqual(10);
    const all = CQ_PRESETS.join('\n');
    expect(all).toMatch(/legally authorized to work/i);
    expect(all).toMatch(/relocate/i);
    expect(all).toMatch(/salary/i);
    expect(all).toMatch(/U\.S\. Standard Demographic Questions/i);
    expect(all).toMatch(/how did you hear about us/i);
  });

  it('C.Q tab shows preset questions the user can answer directly', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByText('Are you legally authorized to work in the U.S.?')).toBeTruthy());
    expect(screen.getByText(/Willing to relocate\?/i)).toBeTruthy();
  });

  it('adding an answer to a preset saves the full pair without typing the question', async () => {
    const saveCqPair = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      saveCqPair
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByText('Are you legally authorized to work in the U.S.?')).toBeTruthy());
    // Type the answer into the preset row and save it
    const row = screen.getByText('Are you legally authorized to work in the U.S.?').closest('.cq-preset-row') as HTMLElement;
    fireEvent.change(row.querySelector('input')!, { target: { value: 'Yes, OPT' } });
    fireEvent.click(
      screen.getByRole('button', { name: /save answer for are you legally authorized/i })
    );
    await waitFor(() =>
      expect(saveCqPair).toHaveBeenCalledWith('Are you legally authorized to work in the U.S.?', 'Yes, OPT')
    );
  });

  it('preset answers are editable/deletable once saved (listed like custom pairs)', async () => {
    const deleteCqPair = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(
          settingsFixture({
            cqPairs: [
              { id: 3, question: 'Are you legally authorized to work in the U.S.?', answer: 'Yes' }
            ]
          })
        ),
      deleteCqPair
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /edit answer: /i })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /delete c\.q pair: /i }));
    await waitFor(() => expect(deleteCqPair).toHaveBeenCalledWith(3));
  });

  it('custom user-added pairs still work alongside presets', async () => {
    const saveCqPair = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      saveCqPair
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'C.Q' }));
    await waitFor(() => expect(screen.getByLabelText('Question')).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Question'), {
      target: { value: 'Are you a veteran?' }
    });
    fireEvent.change(screen.getByLabelText('Answer'), { target: { value: 'No' } });
    fireEvent.click(screen.getByRole('button', { name: /save c\.q pair/i }));
    await waitFor(() => expect(saveCqPair).toHaveBeenCalledWith('Are you a veteran?', 'No'));
  });
});

// ── 6. Light/dark theme toggle ───────────────────────────────────────────

describe('light/dark theme toggle', () => {
  it('theme stylesheet defines light palette overrides on [data-theme="light"]', () => {
    const cssText = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(cssText).toMatch(/\[data-theme=['"]light['"]\]/);
  });

  it('applies data-theme from the persisted preference on launch', async () => {
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      getPreference: (key: string) =>
        key === 'theme' ? Promise.resolve('light') : Promise.resolve(null)
    });
    render(React.createElement(App));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
  });

  it('defaults to dark when no theme preference is stored', async () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(React.createElement(App));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
  });

  it('top-right theme Switch toggles theme and persists via setPreference', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listConversations: () => Promise.resolve([]),
      setPreference
    });
    render(React.createElement(App));
    await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
    // Fix 4: the toggle is now a top-right Switch (role="switch"), not a sidebar button.
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
      expect(setPreference).toHaveBeenCalledWith('theme', 'light');
    });
    expect(screen.getByRole('switch').getAttribute('aria-label')).toMatch(/dark/i);
  });

  it('Appearance tab in Settings offers the same toggle and persists', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setPreference
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {}, initialTab: 'Appearance' }));
    await waitFor(() => expect(screen.getByLabelText(/light mode/i)).toBeTruthy());
    fireEvent.click(screen.getByLabelText(/light mode/i));
    await waitFor(() => {
      expect(setPreference).toHaveBeenCalledWith('theme', 'light');
      expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    });
  });
});
