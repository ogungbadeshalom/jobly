// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import * as helpers from './app-test-helpers';

/**
 * Issue #386: chat-first regression on a VIRGIN profile — the startup
 * "Welcome to Jobly" onboarding wizard rendered as a full-screen aria-modal
 * overlay (fixed inset:0, z-index 200) intercepting pointer events over the
 * chat composer, and the launch sweep's "Jobs found for you" modal auto-opened
 * on top after Skip. Chat-first contract: a fresh profile lands in chat usable
 * immediately — onboarding may exist but must never block the composer, and a
 * display-only sweep must never auto-open a modal over chat (#375/#382).
 */

afterEach(() => {
  cleanup();
  helpers.resetApiOverrides();
});

type Listener = (arg: unknown) => void;

const VIRGIN_SETTINGS = {
  profile: { name: '', email: '', phone: '', location: '' },
  answers: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: undefined,
  prefs: { showApplyBrowser: null, chromeProfile: null }
};

describe('issue #386: onboarding never blocks the chat composer on a virgin profile', () => {
  it('onboarding is visible AND the composer is usable at the same time', async () => {
    helpers.__setApiOverride({ getSettings: () => Promise.resolve(VIRGIN_SETTINGS) });
    render(helpers.renderApp());
    // The wizard shows…
    expect(await screen.findByRole('dialog', { name: 'Welcome to Jobly' })).toBeTruthy();
    // …but NOT as a full-screen modal overlay intercepting pointer events.
    expect(document.querySelector('.modal-overlay')).toBeNull();
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
    // The composer is enabled and a message can be typed and sent WHILE the
    // onboarding card is on screen.
    const composer = screen.getByTestId('composer-input') as HTMLTextAreaElement;
    expect(composer.disabled).toBe(false);
    fireEvent.change(composer, { target: { value: 'find me jobs' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(helpers.__lastApiCall('sendMessage')).toBeTruthy());
  });

  it('Skip for now dismisses onboarding in one click and the composer stays usable', async () => {
    helpers.__setApiOverride({ getSettings: () => Promise.resolve(VIRGIN_SETTINGS) });
    render(helpers.renderApp());
    await screen.findByRole('dialog', { name: 'Welcome to Jobly' });
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Welcome to Jobly' })).toBeNull()
    );
    expect(helpers.__lastApiCall('setOnboardingStatus')).toContain('skipped');
    const composer = screen.getByTestId('composer-input') as HTMLTextAreaElement;
    expect(composer.disabled).toBe(false);
    fireEvent.change(composer, { target: { value: 'hello' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(helpers.__lastApiCall('sendMessage')).toBeTruthy());
  });

  it('the launch sweep (freshSweep payload) never auto-opens the Jobs modal over chat', async () => {
    const jobListeners: Listener[] = [];
    helpers.__setApiOverride({
      onJobResults: (fn: Listener) => {
        jobListeners.push(fn);
        return () => {};
      }
    });
    render(helpers.renderApp());
    await screen.findByTestId('empty-headline');
    // The silent launch sweep broadcasts a display-only payload ~15s in.
    await act(async () => {
      for (const fn of jobListeners)
        fn({
          jobs: [{ id: 'j1', title: 'Dev', company: 'Acme', url: 'https://x/1', source: 'jobpond', fit: { score: 80, reasons: ['keyword match'], matchedKeywords: ['dev'], missingKeywords: [] } }],
          freshSweep: true,
          seenSkipped: 0
        });
    });
    await new Promise((r) => setTimeout(r, 30));
    // Display-only: results land in the panel state, the modal never auto-opens.
    expect(screen.queryByText('Jobs found for you')).toBeNull();
  });
});
