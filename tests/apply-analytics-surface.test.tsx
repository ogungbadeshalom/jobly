// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';

/**
 * Analytics layer (quality-program axis 4, PR 2) — the SURFACE: the Analytics
 * modal renders the per-platform metrics + the #534 taxonomy failure breakdown
 * from the local journal + ledger (read-only IPC; nothing new is tracked,
 * nothing leaves the machine). Sections hide entirely when there is no data.
 */

const dirs: string[] = [];
beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('data-theme');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const settingsFixture = () => ({
  profile: { name: 'Ada', email: 'ada@example.com', phone: '', location: '' },
  answers: [],
  cqPairs: [],
  emailConfigured: false,
  email: null,
  onboardingStatus: 'completed',
  prefs: { showApplyBrowser: null, chromeProfile: null }
});

const analyticsFixture = () => ({
  byPlatform: {
    greenhouse: {
      ats: 'greenhouse',
      attempts: 5,
      submitted: 2,
      unknownSubmit: 1,
      failed: 2,
      needsYou: 0,
      successRate: 0.4,
      time: { avgMs: 255_000, minMs: 60_000, maxMs: 600_000 }
    },
    ashby: {
      ats: 'ashby',
      attempts: 1,
      submitted: 1,
      unknownSubmit: 0,
      failed: 0,
      needsYou: 0,
      successRate: 1,
      time: null
    }
  },
  totalAttempts: 6,
  failureReasons: [
    { reason: 'CAPTCHA_FAILED', count: 1 },
    { reason: 'unknown', count: 1 }
  ]
});

describe('analytics surface — per-platform metrics + failure reasons (axis 4 PR 2)', () => {
  it('renders the per-platform section with submitted/attempts, success-rate bars and avg time', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      applyAnalytics: () => Promise.resolve(analyticsFixture())
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText('Analytics')).toBeTruthy());
    fireEvent.click(screen.getByText('Analytics'));
    const section = await waitFor(() => screen.getByTestId('analytics-per-platform'));
    expect(section).toBeTruthy();
    // A row per platform, sorted by attempts desc.
    expect(screen.getByTestId('analytics-platform-greenhouse')).toBeTruthy();
    expect(screen.getByTestId('analytics-platform-ashby')).toBeTruthy();
    // submitted/attempts + avg time rendered
    expect(screen.getByText(/2\/5 · 4m 15s avg/)).toBeTruthy();
    expect(screen.getByText(/1\/1/)).toBeTruthy();
    // The totals hint line
    expect(screen.getByText(/6 attempts across 2 platforms/)).toBeTruthy();
  });

  it('renders the failure-reason breakdown from the #534 taxonomy', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      applyAnalytics: () => Promise.resolve(analyticsFixture())
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText('Analytics')).toBeTruthy());
    fireEvent.click(screen.getByText('Analytics'));
    const section = await waitFor(() => screen.getByTestId('analytics-failure-reasons'));
    expect(section).toBeTruthy();
    expect(screen.getByText('CAPTCHA_FAILED')).toBeTruthy();
    expect(screen.getByText('unknown')).toBeTruthy();
  });

  it('hides both sections entirely when there is no analytics data yet', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      applyAnalytics: () =>
        Promise.resolve({ byPlatform: {}, totalAttempts: 0, failureReasons: [] })
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText('Analytics')).toBeTruthy());
    fireEvent.click(screen.getByText('Analytics'));
    await waitFor(() => expect(screen.getByTestId('analytics-activity-14d')).toBeTruthy());
    expect(screen.queryByTestId('analytics-per-platform')).toBeNull();
    expect(screen.queryByTestId('analytics-failure-reasons')).toBeNull();
  });
});
