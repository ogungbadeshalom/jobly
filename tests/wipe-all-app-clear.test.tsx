// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #264 — after the confirmed complete reset resolves, the SettingsModal
 * fires props.onWiped() so App can clear the active chat pane, the sidebar,
 * the jobs panel and the apply-queue view (the main process already emptied
 * the stores and broadcast the empty queue). This test pins the callback
 * contract on the SettingsModal side; App wires it in App.tsx.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

function settingsFixture() {
  return {
    profile: { name: '', email: '', phone: '', location: '' },
    answers: [],
    emailConfigured: false,
    email: null,
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null }
  };
}

describe('#264 onWired onWiped callback contract', () => {
  it('calls onWiped exactly once after the wipe resolves', async () => {
    const onWiped = vi.fn();
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      wipeAllData: () => Promise.resolve({ ok: true, cancelled: 0 })
    });
    render(<SettingsModal open onClose={() => {}} onWiped={onWiped} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Preferences' }));
    const btn = await screen.findByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(onWiped).toHaveBeenCalledTimes(1));
  });

  it('does NOT call onWiped when only armed (no confirm yet)', async () => {
    const onWiped = vi.fn();
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      wipeAllData: () => Promise.resolve({ ok: true, cancelled: 0 })
    });
    render(<SettingsModal open onClose={() => {}} onWiped={onWiped} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Preferences' }));
    const btn = await screen.findByTestId('reset-all-btn');
    fireEvent.click(btn); // arm only
    expect(onWiped).not.toHaveBeenCalled();
  });

  it('does NOT call onWiped when the wipe reports failure', async () => {
    const onWiped = vi.fn();
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      wipeAllData: () => Promise.resolve({ ok: false, error: 'boom' })
    });
    render(<SettingsModal open onClose={() => {}} onWiped={onWiped} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Preferences' }));
    const btn = await screen.findByTestId('reset-all-btn');
    fireEvent.click(btn); // arm
    fireEvent.click(btn); // confirm
    await waitFor(() => expect(screen.getByText(/could not wipe/i)).toBeTruthy());
    expect(onWiped).not.toHaveBeenCalled();
  });
});
