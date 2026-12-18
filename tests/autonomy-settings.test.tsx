// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

function settingsFixture(prefs: Record<string, unknown> = {}) {
  return {
    profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
    answers: [],
    emailConfigured: true,
    email: null,
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null, ...prefs }
  };
}

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

describe('Autonomy dial in Settings', () => {
  it('shows three autonomy levels and defaults to guided', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const ask = await screen.findByLabelText(/ask-first/i) as HTMLInputElement;
    const guided = screen.getByLabelText(/^guided/i) as HTMLInputElement;
    const full = screen.getByLabelText(/full-auto/i) as HTMLInputElement;
    expect(ask).toBeTruthy();
    expect(full).toBeTruthy();
    expect(guided.checked).toBe(true);
  });

  it('saves the chosen autonomy mode as the autonomyMode preference', async () => {
    let stored: unknown = null;
    const setPreference = vi.fn((key: string, value: unknown) => {
      if (key === 'autonomyMode') stored = value;
      return Promise.resolve({ ok: true });
    });
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture({ autonomyMode: stored })),
      setPreference: setPreference as unknown as (...args: unknown[]) => unknown
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const ask = await screen.findByLabelText(/ask-first/i);
    fireEvent.click(ask);
    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('autonomyMode', 'ask-first'));
  });

  it('reflects a stored mode (full-auto)', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture({ autonomyMode: 'full-auto' }))
    });
    render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
    await screen.findByRole('tab', { name: 'Preferences' });
    fireEvent.click(screen.getByRole('tab', { name: 'Preferences' }));
    const full = await screen.findByLabelText(/full-auto/i) as HTMLInputElement;
    await waitFor(() => expect(full.checked).toBe(true));
  });
});
