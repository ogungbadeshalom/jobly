import { describe, it, expect, beforeEach, vi } from 'vitest';
import { afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

const profile = { name: 'Ada Lovelace', email: 'ada@example.com', phone: '555', location: 'London' };

function settingsFixture(overrides: Record<string, unknown> = {}) {
  return {
    profile,
    answers: [],
    cqPairs: [],
    emailConfigured: true,
    email: { host: 'imap.gmail.com', port: 993, user: 'ada@example.com', hasPassword: true },
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null },
    ...overrides
  };
}

beforeEach(() => resetApiOverrides());
afterEach(cleanup);

describe('review-before-submit toggle (C-Hybrid Q4)', () => {
  it('renders in Preferences with default OFF (auto-submit on)', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = (await screen.findByLabelText(
      /review before submitting/i
    )) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('toggling writes the preference and persists the new state', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setPreference
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = await screen.findByLabelText(/review before submitting/i);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(setPreference).toHaveBeenCalledWith('reviewBeforeSubmit', true)
    );
  });

  it('an ON preference is honored on reopen (checked=true)', async () => {
    __setApiOverride({
      getSettings: () =>
        Promise.resolve(settingsFixture({ prefs: { showApplyBrowser: null, chromeProfile: null, reviewBeforeSubmit: true } }))
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const toggle = (await screen.findByLabelText(
      /review before submitting/i
    )) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(true));
  });
});
