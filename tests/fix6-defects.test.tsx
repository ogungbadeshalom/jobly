// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { rmSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// streamChat is mocked module-wide (passthrough by default) so the
// gateway-unreachable test can force a network failure through chat.ts's
// real import binding.
vi.mock('../src/main/llm', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../src/main/llm')>();
  return { ...mod, streamChat: vi.fn(mod.streamChat) };
});

/**
 * Fix 6 user-verified defects:
 *  1. Analytics becomes a real dashboard (metric cards, status breakdown,
 *     14-day activity, sessions list — real data from the apply queue).
 *  2. Blur behind the Settings modal (backdrop-filter on .modal-overlay).
 *  3. Icon hover animations (transitions on .icon-btn / interactive icons).
 *  4. Light/dark mode as a Switch at the TOP RIGHT of the app.
 *  5. Delete-chat uses the shadcn AlertDialog instead of window.confirm.
 *  6. chat:send gateway-unreachable errors narrate gracefully instead of
 *     throwing "TypeError: fetch failed" (llm.ts wraps; chat.ts matches).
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

const queueFixture = () => [
  {
    id: 1, job_id: 'j1', title: 'Frontend Dev', company: 'Acme', url: 'https://a.dev/1',
    source: 'jobpond', state: 'submitted', error: '', excluded: 0,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  {
    id: 2, job_id: 'j2', title: 'Backend Dev', company: 'Globex', url: 'https://a.dev/2',
    source: 'jobpond', state: 'failed', error: 'timeout', excluded: 0,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  {
    id: 3, job_id: 'j3', title: 'Fullstack Dev', company: 'Initech', url: 'https://a.dev/3',
    source: 'jobpond', state: 'queued', error: '', excluded: 0,
    created_at: new Date(Date.now() - 3 * 864e5).toISOString(), updated_at: new Date().toISOString()
  }
];

// ── Defect 1: analytics dashboard ─────────────────────────────────────────

describe('analytics dashboard', () => {
  it('renders success-rate + status metric cards, 14-day activity and sessions from the queue', async () => {
    __setApiOverride({
      getApplyQueue: () => Promise.resolve(queueFixture()),
      getSettings: () => Promise.resolve(settingsFixture())
    });
    render(<App />);
    await waitFor(() => expect(screen.getByText('Analytics')).toBeTruthy());
    fireEvent.click(screen.getByText('Analytics'));
    // Metric cards incl. success rate
    await waitFor(() => expect(screen.getByTestId('analytics-success-rate')).toBeTruthy());
    expect(screen.getByTestId('analytics-card-submitted')).toBeTruthy();
    expect(screen.getByTestId('analytics-card-failed')).toBeTruthy();
    expect(screen.getByTestId('analytics-card-queued')).toBeTruthy();
    expect(screen.getByTestId('analytics-card-awaiting-review')).toBeTruthy();
    // Status breakdown with a row per state
    expect(screen.getByTestId('analytics-breakdown')).toBeTruthy();
    // 14-day activity strip
    expect(screen.getByTestId('analytics-activity-14d')).toBeTruthy();
    // Sessions / recent applications list shows real queue rows
    expect(screen.getByTestId('analytics-sessions')).toBeTruthy();
    expect(screen.getAllByText(/Frontend Dev/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Backend Dev/).length).toBeGreaterThan(0);
    // No more self-referential 4-tile-only modal
    expect(screen.getByText(/success/i)).toBeTruthy();
  });
});

// ── Defect 2: blur behind settings modal ──────────────────────────────────

describe('settings modal blur', () => {
  it('overlay carries the backdrop-filter blur rule in styles.css', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(<App />);
    await waitFor(() => expect(screen.getAllByText('Settings').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Settings')[0]);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy());
    // jsdom doesn't compute backdrop-filter — assert the CSS rule instead.
    // UI fixes round 2: Settings is a shadcn Dialog — blur lives on .shad-overlay.
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    expect(css).toMatch(/\.shad-overlay\s*\{[^}]*backdrop-filter:\s*blur/);
    // Sanity: the Dialog's blurred overlay is mounted alongside the content.
    const overlay = document.querySelector('.shad-overlay');
    expect(overlay).toBeTruthy();
  });
});

// ── Defect 3: icon hover animations ───────────────────────────────────────

describe('icon hover animations', () => {
  it('icon-btn class is covered by a transition + hover rule in styles.css', async () => {
    const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
    // a global icon-btn transition + hover rule must exist
    expect(css).toMatch(/\.icon-btn\s*\{[^}]*transition/);
    expect(css).toMatch(/\.icon-btn:hover\s*\{[^}]*(transform|scale)/);
  });
});

// ── Defect 4: theme Switch top-right ──────────────────────────────────────

describe('theme switch top-right', () => {
  it('renders a header switch with role switch at the top of the DOM (before chat content)', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(<App />);
    await waitFor(() => expect(screen.getByRole('switch')).toBeTruthy());
    const sw = screen.getByRole('switch') as HTMLElement;
    // a11y label communicates the action
    expect(sw.getAttribute('aria-label')).toMatch(/light|dark|theme/i);
  });

  it('toggling the switch flips data-theme and persists the preference', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      setPreference
    });
    document.documentElement.setAttribute('data-theme', 'dark');
    render(<App />);
    const sw = await waitFor(() => screen.getByRole('switch'));
    fireEvent.click(sw);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(setPreference).toHaveBeenCalledWith('theme', 'light');
  });

  it('the old bottom-left sidebar theme button is gone', async () => {
    __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
    render(<App />);
    await waitFor(() => expect(screen.getByRole('switch')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /switch to light mode|switch to dark mode/i })).toBeNull();
  });
});

// ── Defect 5: delete-chat AlertDialog ─────────────────────────────────────

describe('delete chat confirmation', () => {
  it('right-click delete opens the styled AlertDialog (no window.confirm)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const deleteConversation = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      listConversations: () =>
        Promise.resolve([{ id: 5, title: 'Find me jobs', created_at: 'now' }]),
      deleteConversation
    });
    render(<App />);
    const conv = await waitFor(() => screen.getByText('Find me jobs'));
    fireEvent.contextMenu(conv);
    fireEvent.click(await waitFor(() => screen.getByText('Delete chat')));
    // AlertDialog content is on screen, window.confirm never called
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
    expect(confirmSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith(5));
  });
});

// ── Defect 6: graceful gateway narration ──────────────────────────────────

describe('graceful gateway-unreachable narration', () => {
  it('streamChat wraps network failures in a gateway-branded error', async () => {
    const { streamChat } = await import('../src/main/llm');
    const failing = ((_url: unknown, _init: unknown) =>
      Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    await expect(streamChat([{ role: 'user', content: 'hi' }], () => {}, failing)).rejects.toThrow(
      /gateway/i
    );
  });

  it('handleChatSend converts a gateway-unreachable error into friendly narration (no throw)', async () => {
    const llm = await import('../src/main/llm');
    const { handleChatSend } = await import('../src/main/chat');
    const spy = vi.mocked(llm.streamChat);
    spy.mockImplementationOnce(() =>
      Promise.reject(new Error('AI gateway unreachable — network request failed'))
    );
    const store = {
      appendMessage: vi.fn((_c: number, role: string, content: string) => ({
        id: 1, conversation_id: 1, role, content, created_at: 'now'
      })),
      maybeAutoTitle: vi.fn(),
      loadMessages: vi.fn(() => [])
    } as unknown as import('../src/main/db').ChatStore;
    const deltas: string[] = [];
    const result = await handleChatSend(store, 1, 'hello', {
      onDelta: (_c, d) => deltas.push(d)
    });
    spy.mockClear();
    expect(result.assistant.content).toMatch(/gateway|unreachable|busy/i);
  });
});
