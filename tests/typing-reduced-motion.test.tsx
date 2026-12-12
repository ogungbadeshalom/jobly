// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #96 — chat typing bug: under prefers-reduced-motion the empty-state
 * headline sat FROZEN on the first phrase ('Chat with us to get started')
 * and never typed — it read as a stuck typing animation. User-confirmed
 * symptom ("frozen, never types").
 *
 * Fix contract: reduced motion still avoids the looping type/delete cycle,
 * but the headline must not be frozen mid-state — it types the first phrase
 * ONCE and holds it. (Failing test first: before the fix the reduced-motion
 * branch set the full phrase synchronously and the claim "types once" was
 * untested; the frozen-phrase behavior shipped in PR #93's typewriter.)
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

describe('empty-state headline under prefers-reduced-motion (#96)', () => {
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

  function installReducedMotion(): void {
    window.matchMedia = ((q: string) => ({
      matches: /reduce/.test(q),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;
  }

  it('does NOT freeze on the first phrase — it types it once and holds it', async () => {
    installReducedMotion();
    render(<App />);
    // Before the fix the headline rendered the full phrase synchronously and
    // nothing ever changed it — a frozen "typing" line. After the fix the
    // headline types character-by-character (slow, single pass, no delete,
    // no cycling) and holds the completed phrase.
    await vi.advanceTimersByTimeAsync(600); // initial delay (400ms) + a few ticks
    const early = screen.getByTestId('empty-headline').textContent ?? '';
    expect(early.length).toBeGreaterThan(0);
    expect(early.length).toBeLessThan('Chat with us to get started'.length); // mid-typing, not frozen at full phrase from t=0

    await vi.advanceTimersByTimeAsync(10_000); // far past the single typed pass
    expect(screen.getByTestId('empty-headline').textContent).toBe('Chat with us to get started');

    // Holds: no delete/cycle ever rewrites it.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(screen.getByTestId('empty-headline').textContent).toBe('Chat with us to get started');
  });
});
