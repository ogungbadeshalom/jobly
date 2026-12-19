// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #264 — "Reset all data" becomes a single-click COMPLETE reset. The
 * confirmation must state exactly what will be removed (chats, apply queue +
 * history, resume, profile, saved answers, learned answers, email accounts +
 * access, preferences, run logs) and what is kept (Chrome automation profile
 * + logins); the second click on the armed button executes wipeAllData
 * (not the old settings-only resetSettings) and shows completion feedback.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

const profile = { name: 'Ada', email: 'ada@example.com', phone: '555', location: 'London' };

function settingsFixture(over: Record<string, unknown> = {}) {
  return {
    profile,
    answers: [],
    emailConfigured: true,
    email: { host: 'imap.gmail.com', port: 993, user: 'ada@example.com', hasPassword: true },
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null },
    ...over
  };
}

async function openPreferencesTab(wipeAllData = vi.fn(() => Promise.resolve({ ok: true, cancelled: 0 }))) {
  __setApiOverride({
    getSettings: () => Promise.resolve(settingsFixture()),
    wipeAllData
  });
  render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Preferences' }));
  await waitFor(() => expect(screen.getByTestId('reset-all-btn')).toBeTruthy());
  return wipeAllData;
}

describe('#264 complete reset — confirmation states exactly what is removed', () => {
  it('armed label enumerates chats, apply history, resume, profile, learned answers, email, preferences, logs — and what is kept', async () => {
    await openPreferencesTab();
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    const label = btn.textContent ?? '';
    for (const expected of [
      /chat/i,
      /apply|application/i,
      /resume/i,
      /profile/i,
      /learned/i,
      /email/i,
      /preference/i,
      /log/i
    ]) {
      expect(label).toMatch(expected);
    }
    // What is kept: the Chrome automation profile / site logins
    expect(label).toMatch(/chrome/i);
  });

  it('first click ARMS (does not wipe)', async () => {
    const wipeAllData = await openPreferencesTab();
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn);
    expect(wipeAllData).not.toHaveBeenCalled();
  });

  it('second click on the armed button executes wipeAllData (not resetSettings)', async () => {
    const wipeAllData = await openPreferencesTab();
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(wipeAllData).toHaveBeenCalledTimes(1));
  });

  it('shows completion feedback after the wipe', async () => {
    await openPreferencesTab();
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(screen.getByText(/everything wiped/i)).toBeTruthy());
  });
});
