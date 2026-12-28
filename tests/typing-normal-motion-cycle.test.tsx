// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #121 — the empty-state headline must cycle through ALL phrases
 * indefinitely and never hold the first phrase forever.
 *
 * r43 SUPERSEDES the JS typewriter contract: the cycler is now a PURE CSS
 * fade cycle (HeroCycle + the hero-fade keyframes) — no JS typing, no JS
 * interval. The cycle advances via CSS animations; the DOM renders ALL
 * phrases always (the visibility is opacity-driven by the stylesheet). The
 * contract that remains: EVERY phrase is present in the headline from the
 * first paint (nothing can "hold the first phrase forever" — there is no JS
 * state to go stale), and no JS timer advances the headline text.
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

describe('the empty-state headline cycles through ALL phrases (r43: pure CSS)', () => {
  beforeEach(() => {
    resetApiOverrides();
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    installNormalMotion();
  });

  afterEach(() => {
    cleanup();
    resetApiOverrides();
  });

  it('every phrase is present from the first paint — nothing can hold the first phrase forever', async () => {
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await screen.findByTestId('empty-headline');
    for (const p of [
      'Chat with us to get started',
      'Find your next role',
      'Track your applications',
      'Polish your resume',
      'Land the interview'
    ]) {
      expect(headline()).toContain(p);
    }
  });

  it('the headline text is STATIC — the cycle advances via CSS animations, not JS timers', async () => {
    vi.useFakeTimers();
    render(<App />);
    await screen.findByTestId('empty-headline');
    const before = screen.getByTestId('empty-headline').textContent ?? '';
    // Advance well past any of the OLD JS typing intervals (55/28/500/2200ms
    // and the 6s swap): the headline text is unchanged — the cycle lives in
    // the CSS animation timeline, which jsdom does not run.
    await vi.advanceTimersByTimeAsync(8_000);
    const after = screen.getByTestId('empty-headline').textContent ?? '';
    expect(after).toBe(before);
    vi.useRealTimers();
  });

  it('the stylesheet drives the cycle: the hero-fade keyframes and the reduced-motion block exist', async () => {
    render(<App />);
    await screen.findByTestId('empty-headline');
    // The structural pin lives in tests/hero-css-cycle.test.tsx; here we pin
    // that the App wires HeroCycle (the CSS-driven component).
    const spans = document.querySelectorAll('.hero-cycle-phrase');
    expect(spans.length).toBe(5);
  });
});
