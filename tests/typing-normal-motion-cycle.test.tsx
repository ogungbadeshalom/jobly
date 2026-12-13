// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #121 — chat typewriter stops after the first phrase in NORMAL
 * motion (v0.3.4). Regression suspect: PR #97's reduced-motion branch.
 *
 * Contract: with prefers-reduced-motion NOT set, the empty-state headline
 * must cycle through ALL phrases indefinitely (type → hold → delete → next
 * phrase). It must never hold the first phrase forever.
 */

const settingsFixture = () => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null }
});

function installNormalMotion(): void {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
}

describe('empty-state headline normal-motion cycle (#121)', () => {
  beforeEach(() => {
    resetApiOverrides();
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    resetApiOverrides();
  });

  it('cycles through all phrases repeatedly in normal motion', { timeout: 30_000 }, async () => {
    installNormalMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';

    // First phrase types fully.
    await vi.advanceTimersByTimeAsync(400 + 27 * 55 + 100);
    expect(headline()).toBe('Chat with us to get started');

    // It must NOT hold forever: after the 2200ms hold it deletes, breathes,
    // and moves on to the second phrase.
    await vi.advanceTimersByTimeAsync(2200 + 27 * 28 + 500 + 27 * 55 + 200);
    const after = headline();
    expect(after).toBe('Find your next role');

    // And it keeps cycling — eventually a later phrase appears.
    await vi.advanceTimersByTimeAsync(30_000);
    const later = headline();
    expect(['Track your applications', 'Polish your resume', 'Land the interview']).toContain(later);
  });
});
