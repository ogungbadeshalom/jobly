// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #147 — the reduced-motion headline must NOT freeze on a partial
 * phrase or a stalled typewriter.
 *
 * r42/v0.3.6 user report: headline reads "Chat with us to get started" and
 * never progresses — the reduced-motion branch typed phrase 0 once and held
 * it forever.
 *
 * r43 SUPERSEDES the JS progression contract: the cycler is a PURE CSS fade
 * cycle. Under reduced motion the stylesheet shows ONLY the first phrase
 * statically (the owner-approved spec: one complete phrase, no cycling, no
 * motion) — the frozen-partial-phrase failure class is eliminated by
 * construction (there is no JS state to go stale), and the headline can
 * never show a mid-type slice.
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

describe('empty-state headline under reduced motion (r43: the static first phrase)', () => {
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

  it('shows the complete first phrase from the first paint — never a mid-type frozen state', async () => {
    installReducedMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    expect(headline()).toContain('Chat with us to get started');
  });

  it('the headline is STATIC under reduced motion — no JS cycling advances it', async () => {
    installReducedMotion();
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    const before = headline();
    // Advance past the OLD swap interval (6.5s) and beyond: the text is
    // UNCHANGED — the reduced-motion spec shows one phrase statically, and
    // no JS timer swaps it.
    await vi.advanceTimersByTimeAsync(8_000);
    expect(headline()).toBe(before);
  });

  it('the cycle spans remain in the DOM (the CSS controls the visibility), and no caret exists', async () => {
    installReducedMotion();
    render(<App />);
    await vi.advanceTimersByTimeAsync(100);
    const spans = document.querySelectorAll('.hero-cycle-phrase');
    expect(spans.length).toBe(5);
    expect(document.querySelector('.typing-caret')).toBeNull();
  });
});
