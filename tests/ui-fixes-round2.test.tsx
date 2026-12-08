// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * UI fixes round 2 (from the user's live review of the running build):
 *  1. Analytics modal is capped (max-height ~80vh) so the X close button is
 *     always reachable; the body scrolls.
 *  2. Analytics + Settings modals use shadcn Dialog primitives â€” outside
 *     click AND Esc both close them.
 *  3. The Applications button no longer overlaps the composer's Send button â€”
 *     it sits above the composer area.
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

const settingsFixture = (overrides: Record<string, unknown> = {}) => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null },
  ...overrides
});

beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
  vi.restoreAllMocks();
});

describe('fix 1: analytics modal height is capped', () => {
  it('.analytics-modal has a max-height around 80vh (X stays reachable)', () => {
    const block = ruleBlock('.analytics-modal');
    expect(block).toMatch(/max-height:\s*8\dvh/);
  });

  it('.analytics-modal is a flex column so head stays pinned while body scrolls', () => {
    const block = ruleBlock('.analytics-modal');
    expect(block).toMatch(/flex-direction:\s*column/);
  });

  it('.analytics-body scrolls its content', () => {
    const block = ruleBlock('.analytics-body');
    expect(block).toMatch(/overflow(-y)?:\s*(auto|scroll)/);
  });
});

describe('fix 2: analytics + settings close on outside click and Esc', () => {
  it('analytics: outside click closes', async () => {
    __setApiOverride('getSettings', Promise.resolve(settingsFixture()));
    __setApiOverride('getApplyQueue', Promise.resolve([]));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: 'Analytics' }));
    // Radix registers its outside pointerdown listener in a setTimeout(0) â€”
    // let that timer fire before simulating the outside click.
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Analytics' })).toBeNull());
  });

  it('analytics: Esc closes', async () => {
    __setApiOverride('getSettings', Promise.resolve(settingsFixture()));
    __setApiOverride('getApplyQueue', Promise.resolve([]));
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /analytics/i }));
    await waitFor(() => screen.getByRole('dialog', { name: 'Analytics' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Analytics' })).toBeNull());
  });

  it('settings: Esc closes', async () => {
    __setApiOverride('getSettings', Promise.resolve(settingsFixture()));
    render(<App />);
    fireEvent.click(screen.getAllByRole('button', { name: /settings/i })[0]);
    await waitFor(() => screen.getByRole('dialog', { name: 'Settings' }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
  });

  it('settings: outside click closes', async () => {
    __setApiOverride('getSettings', Promise.resolve(settingsFixture()));
    render(<App />);
    fireEvent.click(screen.getAllByRole('button', { name: /settings/i })[0]);
    await waitFor(() => screen.getByRole('dialog', { name: 'Settings' }));
    // Radix registers its outside pointerdown listener in a setTimeout(0).
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.pointerDown(document.body);
    fireEvent.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
  });
});

describe('fix 3: Applications button clear of the composer Send button', () => {
  it('.apply-expand sits above the composer area (bottom offset > composer height)', () => {
    const composer = ruleBlock('.composer');
    const composerPad = composer.match(/padding:\s*(\d+)px/) ? Number(composer.match(/padding:\s*(\d+)px/)![1]) : 0;
    // textarea is 60px tall + vertical padding both sides
    const composerHeight = 60 + composerPad * 2;
    const expand = ruleBlock('.apply-expand');
    const m = expand.match(/bottom:\s*(\d+)px/);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThan(composerHeight);
  });
});
