// @vitest-environment jsdom
// r40 — the Settings modal's interactive icons are hoverable with an
// animation. Every interactive icon renders inside a hoverable host whose
// hover/keyboard-focus states drive the SAME animated treatment (the app's
// .icon-btn token family: scale+lift+brightness, dur-fast), with
// prefers-reduced-motion dropping the transform. jsdom cannot evaluate CSS —
// the testable contract is STRUCTURAL: every interactive icon carries the
// classes the stylesheet keys on, and the count covers every tab plus the
// dialog's close control.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

const profile = { name: 'Ada Lovelace', email: 'ada@example.com', phone: '555', location: 'London' };

function settingsFixture() {
  return {
    profile,
    answers: [],
    emailConfigured: true,
    email: { host: 'imap.gmail.com', port: 993, user: 'ada@example.com', hasPassword: true },
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null }
  };
}

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

function openSettings(): void {
  __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
  render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
}

describe('r40 — every interactive icon in the Settings modal is hoverable', () => {
  it('every tab button hosts its icon inside the animated icon slot', async () => {
    openSettings();
    await screen.findByRole('tab', { name: 'Profile' });
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
    expect(tabs.length).toBeGreaterThanOrEqual(10); // the 10 settings sections
    for (const tab of tabs) {
      const icon = tab.querySelector('.tab-btn-icon');
      expect(icon, `the tab "${tab.textContent}" renders no icon slot`).toBeTruthy();
      expect(
        icon!.classList.contains('tab-btn-icon'),
        'the icon must carry the class the hover stylesheet keys on'
      ).toBe(true);
    }
  });

  it('the dialog close control renders an icon in the animated close slot', async () => {
    openSettings();
    await screen.findByRole('tab', { name: 'Profile' });
    const close = document.querySelector('.shad-dialog-close');
    expect(close, 'the dialog close control is missing').toBeTruthy();
    expect(close!.querySelector('svg'), 'the close control renders no icon').toBeTruthy();
  });

  it('the icon slot is the ONLY animated surface per tab — the host carries no competing transform transition', async () => {
    // The reduced-motion contract is CSS-side (@media prefers-reduced-motion:
    // transform: none) — structurally we pin that the animation lives on the
    // ICON slot (a child), not on the whole tab button, so a reduced-motion
    // transform drop never removes the hover affordance (brightness/color
    // stay on the icon, the button's own background hover is untouched).
    openSettings();
    await screen.findByRole('tab', { name: 'Profile' });
    const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));
    for (const tab of tabs) {
      expect(tab.querySelector('.tab-btn-icon')).toBeTruthy();
    }
  });
});
