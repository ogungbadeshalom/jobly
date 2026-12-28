// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { afterEach, beforeEach } from 'vitest';

/**
 * Editorial-focus round (v0.3.3) — the user picked the "Editorial Focus"
 * direction from the 4 mockups (jobly-mockups.html, direction 1). Scope
 * (per the user): the WHOLE chat interface gets the editorial language —
 * typography-led hierarchy, generous whitespace, minimal chrome — EXCEPT
 * the AgentActivity component internals (its single-line status stays).
 *
 * Editorial commitments tested here:
 *  1. Empty state is a typographic moment: eyebrow + headline + subline,
 *     not a dead centered line.
 *  2. Composer is centered as the focus — constrained measure, minimal
 *     border, generous padding.
 *  3. AI replies read at an editorial size (larger than the chat default)
 *     with refined line-height.
 *  4. Sidebar keeps logo + search header and gains editorial typography
 *     (uppercase tracked group headings, roomier rows).
 *  5. All functionality/class names the existing tests rely on survive.
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

const settingsFixture = () => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null }
});

beforeEach(() => {
  resetApiOverrides();
  __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
});
afterEach(() => resetApiOverrides());

describe('editorial empty state (typographic moment)', () => {
  it('renders logo, cycling headline and subline instead of a bare line', () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(<App />);
    expect(screen.getByTestId('empty-state')).toBeTruthy();
    expect(screen.getByTestId('empty-logo')).toBeTruthy();
    // The hero cycle renders all phrases immediately (CSS fades, no typing).
    expect(screen.getByText('Chat with us to get started')).toBeTruthy();
    expect(screen.getByTestId('empty-subline').textContent!.length).toBeGreaterThan(10);
  });

  it('the old single-line empty text is gone', () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(<App />);
    expect(screen.queryByText('Chat with Jobly to get started.')).toBeNull();
  });

  it('is styled editorially: centered column, logo, large headline with the CSS fade cycle', () => {
    const block = ruleBlock('.empty-state');
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).toMatch(/align-items:\s*center/);
    const logo = ruleBlock('.empty-logo');
    expect(logo).toMatch(/border-radius/);
    // Issue #280 G1: type scale is tokenized — --fs-xl is the 24px step the
    // headline used to pin literally.
    const headline = ruleBlock('.empty-headline');
    expect(headline).toMatch(/font-size:\s*var\(--fs-xl\)/);
    const fsXl = css.match(/--fs-xl:\s*(\d+)px/);
    expect(fsXl).not.toBeNull();
    expect(Number(fsXl![1])).toBeGreaterThanOrEqual(20);
    expect(headline).toMatch(/letter-spacing/);
    // r43: the caret is gone — the hero fade cycle replaced it (pure CSS).
    expect(ruleBlock('.hero-cycle')).toBeTruthy();
    expect(css).toMatch(/@keyframes hero-fade/);
    expect(css).toMatch(/prefers-reduced-motion/);
  });
});

describe('editorial composer (centered focus, minimal chrome)', () => {
  it('has a constrained max-width and is centered', () => {
    const block = ruleBlock('.composer');
    expect(block).toMatch(/max-width:\s*\d+px/);
    expect(block).toMatch(/margin(?:-left)?:[^;]*auto/);
  });

  it('textarea keeps the 60px height the apply-expand clearance test relies on', () => {
    const block = ruleBlock('.composer textarea');
    expect(block).toMatch(/height:\s*60px/);
  });

  it('uses a quiet borderless input surface (editorial: no heavy chrome)', () => {
    const block = ruleBlock('.composer textarea');
    expect(block).toMatch(/border:\s*none|border:\s*0/);
    expect(block).toMatch(/background:\s*transparent/);
  });
});

describe('editorial reply typography', () => {
  it('AI replies read larger with refined line-height, still transparent (plain text)', () => {
    const block = ruleBlock('.assistant-text');
    expect(block).toMatch(/background:\s*transparent/);
    expect(block).not.toMatch(/border:\s*1px/);
    // Issue #280 G1: --fs-md (15px) is the editorial reply step — one step
    // above --fs-base, so replies still read larger than bubbles.
    expect(block).toMatch(/font-size:\s*var\(--fs-md\)/);
    const fsMd = css.match(/--fs-md:\s*(\d+)px/);
    const fsBase = css.match(/--fs-base:\s*(\d+)px/);
    expect(fsMd && fsBase).toBeTruthy();
    expect(Number(fsMd![1])).toBeGreaterThan(Number(fsBase![1]));
    expect(block).toMatch(/line-height:\s*1\.[5-9]/);
  });

  it('user bubbles keep the accent background (unchanged behavior)', () => {
    expect(css).toMatch(/\.msg\.user \.bubble\s*{[^}]*background:\s*var\(--accent\)/);
  });
});

describe('editorial sidebar', () => {
  it('keeps the logo + search header', () => {
    __setApiOverride({ listConversations: () => Promise.resolve([]) });
    render(<App />);
    expect(document.querySelector('[data-testid="sidebar-logo"]')).not.toBeNull();
    expect(document.querySelector('[data-testid="sidebar-search"]')).not.toBeNull();
  });

  it('group headings are editorial: uppercase + tracked', () => {
    const block = ruleBlock('.conv-group-heading');
    expect(block).toMatch(/text-transform:\s*uppercase/);
    expect(block).toMatch(/letter-spacing/);
  });

  it('sidebar keeps transition + width (collapse behavior test relies on it)', () => {
    const block = ruleBlock('.sidebar');
    expect(block).toMatch(/transition/);
    expect(block).toMatch(/width/);
  });
});

describe('version bump', () => {
  it('package.json has a valid semver version (do not pin — it bumps every release)', () => {
    const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
