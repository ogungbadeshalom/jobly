// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #189 — "Remove email access" and "Reset all data" fired with NO
 * confirmation: a single click wiped IMAP credentials or the whole settings
 * store. Contract: both are two-step — the first click arms (label changes
 * to a confirm prompt), the second click on the ARMED button executes.
 * Clicking elsewhere / blur disarms without executing.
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

async function openEmailTab(clearEmailConfig = vi.fn(() => Promise.resolve({ ok: true }))) {
  __setApiOverride({
    getSettings: () => Promise.resolve(settingsFixture()),
    clearEmailConfig,
    reload: vi.fn()
  });
  render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Email access' }));
  await waitFor(() => expect(screen.getByTestId('remove-email-btn')).toBeTruthy());
  return clearEmailConfig;
}

async function openPreferencesTab(wipeAllData = vi.fn(() => Promise.resolve({ ok: true, cancelled: 0 }))) {
  __setApiOverride({
    getSettings: () => Promise.resolve(settingsFixture()),
    wipeAllData
  });
  render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Preferences' }));
  await waitFor(() => expect(screen.getByTestId('reset-all-btn')).toBeTruthy());
}

describe('#189 destructive confirmation — Remove email access', () => {
  it('first click ARMS (does not clear); label changes to confirm', async () => {
    const clearEmailConfig = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ clearEmailConfig });
    await openEmailTab();
    const btn = screen.getByTestId('remove-email-btn');
    fireEvent.click(btn);
    expect(clearEmailConfig).not.toHaveBeenCalled();
    expect(btn.textContent).toMatch(/confirm/i);
  });

  it('second click on the armed button executes the clear', async () => {
    const clearEmailConfig = vi.fn(() => Promise.resolve({ ok: true }));
    await openEmailTab(clearEmailConfig);
    const btn = screen.getByTestId('remove-email-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(clearEmailConfig).toHaveBeenCalledTimes(1));
  });
});

describe('#189 destructive confirmation — Reset all data', () => {
  // Issue #264: the button now executes the COMPLETE reset (wipeAllData —
  // all chats + user/application data), keeping the #189 two-step confirm.
  it('first click ARMS (does not reset); label changes to confirm', async () => {
    const wipeAllData = vi.fn(() => Promise.resolve({ ok: true, cancelled: 0 }));
    __setApiOverride({ wipeAllData });
    await openPreferencesTab();
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn);
    expect(wipeAllData).not.toHaveBeenCalled();
    expect(btn.textContent).toMatch(/confirm|wipe/i);
  });

  it('second click on the armed button executes the reset', async () => {
    const wipeAllData = vi.fn(() => Promise.resolve({ ok: true, cancelled: 0 }));
    await openPreferencesTab(wipeAllData);
    const btn = screen.getByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(wipeAllData).toHaveBeenCalledTimes(1));
  });
});
