// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #147 — reduced-motion headline must NOT freeze on the first phrase.
 *
 * v0.3.6 user report: headline reads "Chat with us to get started" and never
 * progresses. Root cause: the reduced-motion branch (App.tsx) typed phrase 0
 * once and held it forever — Windows users with "Animation effects" off get
 * prefers-reduced-motion: reduce and see a frozen line that reads as a
 * stalled typewriter.
 *
 * Contract: under reduced motion there is no per-character typing animation,
 * but the headline still PROGRESSES — full phrases swap on a slow interval.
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

function installReducedMotion(): void {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('prefers-reduced-motion'),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia;
}

describe('empty-state headline reduced-motion progression (#147)', () => {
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

  it('shows the full first phrase immediately (no mid-type frozen state)', async () => {
    installReducedMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    expect(headline()).toBe('Chat with us to get started');
  });

  it('does not type character-by-character', async () => {
    installReducedMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    expect(headline()).toBe('Chat with us to get started');
    // Within one phrase's typing duration the text must not be a partial
    // slice — no per-character animation under reduced motion.
    await vi.advanceTimersByTimeAsync(90 * 10);
    expect(headline()).toBe('Chat with us to get started');
  });

  it('progresses to later phrases over time (no frozen first phrase)', { timeout: 30_000 }, async () => {
    installReducedMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    expect(headline()).toBe('Chat with us to get started');
    // After a couple of swap intervals a later phrase must be showing.
    await vi.advanceTimersByTimeAsync(13_000);
    expect(['Find your next role', 'Track your applications', 'Polish your resume', 'Land the interview']).toContain(
      headline()
    );
  });
});
