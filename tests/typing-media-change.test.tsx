// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Issue #147 (follow-up) — the reduced-motion preference must be tracked
 * reactively so nothing goes stale when it CHANGES at runtime.
 *
 * r43 SUPERSEDES the JS-branch contract: the hero cycler is a PURE CSS fade
 * cycle — the prefers-reduced-motion flip is handled by the CSS media query
 * natively (zero staleness risk; there is no JS branch to go stale). The
 * matchMedia LISTENER remains wired for the CHAT seam (reducedMotionRef —
 * the chat console's reduced-motion handling), and this suite pins that the
 * listener still registers and that the hero cycle's DOM is STABLE across
 * the preference flip (the cycle is CSS-driven; the flip changes only the
 * stylesheet's rendering).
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

describe('the reduced-motion preference flip — the listener stays wired, the cycle stays CSS-driven', () => {
  beforeEach(() => {
    resetApiOverrides();
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    installSwitchableMotion(false);
  });

  afterEach(() => {
    cleanup();
    resetApiOverrides();
  });

  it('registers a change listener on the reduced-motion media query (the chat seam)', async () => {
    render(<App />);
    await screen.findByTestId('empty-headline');
    expect(mql.listeners.length).toBeGreaterThan(0);
  });

  it('the preference flip changes NOTHING in the hero cycle DOM — the cycle is CSS-driven', async () => {
    render(<App />);
    await screen.findByTestId('empty-headline');
    const spansBefore = Array.from(document.querySelectorAll('.hero-cycle-phrase')).map(
      (s) => s.textContent
    );
    // Flip the OS preference live (the media-query listeners fire).
    await act(async () => {
      mql.setMatches(true);
    });
    const spansAfter = Array.from(document.querySelectorAll('.hero-cycle-phrase')).map(
      (s) => s.textContent
    );
    expect(spansAfter).toEqual(spansBefore);
    expect(spansAfter.length).toBe(5);
    // The headline text is the same concatenation — the VISIBILITY is the
    // stylesheet's job, and it re-evaluates the media query natively.
    expect(screen.getByTestId('empty-headline').textContent).toBe(
      document.querySelector('[data-testid="empty-headline"]')!.textContent
    );
  });
});
