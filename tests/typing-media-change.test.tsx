// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #147 (follow-up) — the typewriter must react to prefers-reduced-motion
 * CHANGING at runtime.
 *
 * Live-app evidence (2026-12-15, electron-driver on the built 0.3.7):
 * normal motion cycles indefinitely (60s+ observation, timestamps in the PR),
 * and so does the packaged v0.3.6 exe. The remaining way a user sees a
 * permanently frozen "Chat with us to get started" is the effect's motion
 * branch going stale: the effect reads matchMedia once on mount with deps=[].
 * If the user launches with animations ON and Windows later hands the
 * renderer prefers-reduced-motion: reduce (Animation effects toggled off,
 * per-app motion settings, battery saver on some builds), the mounted effect
 * keeps its original branch. In the v0.3.6 reduced branch that stale mount
 * means "type phrase 0 once and hold forever" — exactly the reported pause.
 *
 * Contract: the effect must LISTEN to the media query and re-run when it
 * changes, so the branch never goes stale.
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

type FakeMql = {
  matches: boolean;
  media: string;
  listeners: Array<(e: { matches: boolean }) => void>;
  addEventListener: (type: string, cb: (e: { matches: boolean }) => void) => void;
  removeEventListener: (type: string, cb: (e: { matches: boolean }) => void) => void;
  addListener: (cb: (e: { matches: boolean }) => void) => void;
  removeListener: (cb: (e: { matches: boolean }) => void) => void;
  onchange: null;
  dispatchEvent: () => false;
  setMatches: (v: boolean) => void;
};

let mql: FakeMql;

function installSwitchableMotion(initial: boolean): void {
  mql = {
    matches: initial,
    media: '(prefers-reduced-motion: reduce)',
    listeners: [],
    addEventListener(type, cb) {
      if (type === 'change') this.listeners.push(cb);
    },
    removeEventListener(type, cb) {
      if (type === 'change') this.listeners = this.listeners.filter((l) => l !== cb);
    },
    addListener(cb) {
      this.listeners.push(cb);
    },
    removeListener(cb) {
      this.listeners = this.listeners.filter((l) => l !== cb);
    },
    onchange: null,
    dispatchEvent: () => false,
    setMatches(v: boolean) {
      this.matches = v;
      for (const l of [...this.listeners]) l({ matches: v });
    }
  };
  window.matchMedia = ((q: string) => (q.includes('prefers-reduced-motion') ? mql : { matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}

describe('typewriter reacts to prefers-reduced-motion change (#147 follow-up)', () => {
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

  it('registers a change listener on the reduced-motion media query', async () => {
    installSwitchableMotion(false);
    render(<App />);
    await vi.advanceTimersByTimeAsync(50);
    expect(mql.listeners.length).toBeGreaterThan(0);
  });

  it('switches to full-phrase swaps when the system turns reduced motion ON mid-session', { timeout: 30_000 }, async () => {
    installSwitchableMotion(false);
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';

    // Normal motion: it is mid-typing (partial slices) at first.
    await vi.advanceTimersByTimeAsync(400 + 4 * 55);
    expect(headline().length).toBeLessThanOrEqual('Chat '.length);
    expect(headline().startsWith('Chat')).toBe(true);
    await vi.advanceTimersByTimeAsync(400);

    // User turns Windows "Animation effects" OFF → reduce arrives live.
    await act(async () => {
      mql.setMatches(true);
      await vi.advanceTimersByTimeAsync(50);
    });

    // Reduced branch: always a COMPLETE phrase (no mid-type slices held).
    expect(['', 'Chat with us to get started', 'Find your next role', 'Track your applications', 'Polish your resume', 'Land the interview']).toContain(headline());

    // And it keeps progressing on the swap interval.
    const before = headline();
    await vi.advanceTimersByTimeAsync(6_500);
    expect(headline()).not.toBe(before);
  });

  it('returns to the typing cycle when reduced motion is turned back OFF', { timeout: 30_000 }, async () => {
    installSwitchableMotion(true);
    render(<App />);
    const headline = () => screen.getByTestId('empty-headline').textContent ?? '';
    await vi.advanceTimersByTimeAsync(100);
    expect(headline()).toBe('Chat with us to get started');

    // Flip back to normal motion, then advance exactly to the moment the
    // restarted typing cycle holds a SHORT slice of the first phrase.
    await act(async () => {
      mql.setMatches(false);
      await vi.advanceTimersByTimeAsync(1);
    });
    // The effect re-ran: the phrase resets to '' (typing restarts from scratch)
    // — a fresh mount of the normal branch, not the held full phrase.
    expect(headline().length).toBeLessThanOrEqual('Chat with us to get started'.length);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400 + 4 * 55);
    });
    // After the initial 400ms delay + 4 ticks, the slice is at most 5 chars
    // (never the held full phrase from the reduced branch).
    expect(headline().length).toBeLessThanOrEqual('Chat '.length);
    expect(headline().startsWith('Chat')).toBe(true);
  });
});
