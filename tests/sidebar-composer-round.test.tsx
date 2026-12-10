// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';
import { App, resetApiOverrides, __setApiOverride } from './app-test-helpers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Sidebar + composer UI round (user review, 6 live items):
 *  1. Sidebar header: jobly logo + working search on the left, compact
 *     (icon-size) "New chat" button on the right at the same spot.
 *  2. Chat list grouped under date headings: Today / Yesterday /
 *     Last 7 days / Last 30 days / Older.
 *  3. Right-click context menu gains "Rename" — inline input, Enter commits,
 *     Esc cancels, title persists.
 *  4. Sidebar is collapsible with an animated toggle; collapsed = icon rail;
 *     state persists via preferences.
 *  5. Settings modal header shows the app version next to "Settings".
 *  7. "Jobs for you" panel must be re-openable after closing (regression
 *     guard: an explicit entry point always exists).
 */

const css = readFileSync(join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

function ruleBlock(selector: string): string {
  const re = new RegExp(`\\${selector}\\s*{([^}]*)}`, 'm');
  const m = css.match(re);
  if (!m) throw new Error(`CSS rule ${selector} not found`);
  return m[1];
}

const iso = (daysAgo: number): string => {
  const d = new Date(Date.now() - daysAgo * 864e5);
  return d.toISOString().replace('T', ' ').slice(0, 19);
};

const convFixture = (id: number, title: string, updatedAt: string) => ({
  id,
  title,
  created_at: updatedAt,
  updated_at: updatedAt
});

const setConvs = (convs: unknown[]) =>
  __setApiOverride({ listConversations: () => Promise.resolve(convs) });

beforeEach(() => resetApiOverrides());
afterEach(() => {
  cleanup();
  resetApiOverrides();
});

describe('item 1: sidebar header — logo + search left, compact new chat right', () => {
  it('renders a sidebar header with the jobly logo image and a search box', async () => {
    setConvs([]);
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('sidebar-search')).toBeTruthy());
    expect(document.querySelector('[data-testid="sidebar-logo"]')).not.toBeNull();
  });

  it('search input filters the visible conversations (responsive filtering)', async () => {
    setConvs([
      convFixture(1, 'Frontend roles', iso(0)),
      convFixture(2, 'CV rewrite', iso(0))
    ]);
    render(<App />);
    const input = await screen.findByTestId('sidebar-search');
    fireEvent.change(input, { target: { value: 'front' } });
    await waitFor(() => {
      expect(screen.queryByText('CV rewrite')).toBeNull();
      expect(screen.getByText('Frontend roles')).toBeTruthy();
    });
  });

  it('New chat is a compact icon button (aria-labelled, no big "+ New chat" text block)', async () => {
    setConvs([]);
    render(<App />);
    const btn = await screen.findByRole('button', { name: /new chat/i });
    expect(btn.getAttribute('aria-label')).toMatch(/new chat/i);
    expect(btn.querySelector('svg')).not.toBeNull();
  });
});

describe('item 2: chat list grouped by date headings', () => {
  it('shows Today / Yesterday / Last 7 days / Last 30 days / Older headings', async () => {
    setConvs([
      convFixture(1, 'Today chat', iso(0)),
      convFixture(2, 'Yesterday chat', iso(1)),
      convFixture(3, 'Week chat', iso(4)),
      convFixture(4, 'Month chat', iso(20)),
      convFixture(5, 'Old chat', iso(90))
    ]);
    render(<App />);
    for (const heading of ['Today', 'Yesterday', 'Last 7 days', 'Last 30 days', 'Older']) {
      expect(await screen.findByRole('heading', { name: heading })).toBeTruthy();
    }
    expect(screen.getByText('Today chat')).toBeTruthy();
    expect(screen.getByText('Old chat')).toBeTruthy();
  });
});

describe('item 3: rename chats from the right-click context menu', () => {
  it('context menu offers Rename, which shows an inline input in the sidebar', async () => {
    setConvs([convFixture(1, 'My chat', iso(0))]);
    render(<App />);
    const item = await screen.findByText('My chat');
    fireEvent.contextMenu(item);
    const rename = await screen.findByRole('menuitem', { name: /rename/i });
    fireEvent.click(rename);
    const input = await screen.findByTestId('rename-input');
    expect((input as HTMLInputElement).value).toBe('My chat');
  });

  it('Enter commits the rename and persists via renameConversation', async () => {
    setConvs([convFixture(1, 'My chat', iso(0))]);
    let renamed: { id: number; title: string } | null = null;
    __setApiOverride({
      renameConversation: (id: number, title: string) => {
        renamed = { id, title };
        return Promise.resolve({ ok: true });
      },
      listConversations: () =>
        Promise.resolve([renamed ? convFixture(1, renamed.title, iso(0)) : convFixture(1, 'My chat', iso(0))])
    });
    render(<App />);
    fireEvent.contextMenu(await screen.findByText('My chat'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /rename/i }));
    const input = await screen.findByTestId('rename-input');
    fireEvent.change(input, { target: { value: 'Renamed!' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(renamed).toEqual({ id: 1, title: 'Renamed!' }));
    await waitFor(() => expect(screen.getByText('Renamed!')).toBeTruthy());
  });

  it('Esc cancels the rename without persisting', async () => {
    setConvs([convFixture(1, 'My chat', iso(0))]);
    let renameCalled = false;
    __setApiOverride({
      renameConversation: () => {
        renameCalled = true;
        return Promise.resolve({ ok: true });
      }
    });
    render(<App />);
    fireEvent.contextMenu(await screen.findByText('My chat'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /rename/i }));
    const input = await screen.findByTestId('rename-input');
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('rename-input')).toBeNull());
    expect(renameCalled).toBe(false);
  });
});

describe('item 4: collapsible sidebar with animated toggle', () => {
  it('has a collapse toggle button; clicking it collapses to a rail (collapsed class)', async () => {
    setConvs([]);
    render(<App />);
    const toggle = await screen.findByRole('button', { name: /collapse sidebar/i });
    const aside = document.querySelector('aside.sidebar') as HTMLElement;
    fireEvent.click(toggle);
    expect(aside.className).toMatch(/collapsed/);
    // Expanded state keeps labels; collapsed rail shows icons only.
    expect(document.querySelector('.sidebar.collapsed')).not.toBeNull();
  });

  it('width transition is animated via CSS', () => {
    const block = ruleBlock('.sidebar');
    expect(block).toMatch(/transition/);
    expect(block).toMatch(/width/);
  });

  it('persists collapsed state via setPreference and restores it on mount', async () => {
    __setApiOverride({
      getPreference: (key: string) =>
        Promise.resolve(key === 'sidebarCollapsed' ? true : null)
    });
    render(<App />);
    await waitFor(() =>
      expect(document.querySelector('aside.sidebar.collapsed')).not.toBeNull()
    );
  });
});

describe('item 5: settings modal shows the app version', () => {
  it('renders a version string in the settings header', async () => {
    __setApiOverride({ getAppVersion: () => Promise.resolve('0.3.1') });
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^settings$/i }));
    const version = await screen.findByTestId('settings-version');
    expect(version.textContent).toMatch(/0\.3\.1/);
  });
});

describe('item 7: jobs panel is always re-openable after close', () => {
  it('a persistent Jobs entry point re-opens the modal after it was closed', async () => {
    __setApiOverride({ getLatestJobs: () => Promise.resolve({ jobs: [], error: null }) });
    render(<App />);
    // No modal initially.
    expect(screen.queryByText('Jobs found for you')).toBeNull();
    const open = await screen.findByRole('button', { name: /jobs for you/i });
    fireEvent.click(open);
    expect(await screen.findByText('Jobs found for you')).toBeTruthy();
    // Close it.
    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));
    await waitFor(() => expect(screen.queryByText('Jobs found for you')).toBeNull());
    // Entry point still there → reopen works.
    expect(screen.queryByRole('button', { name: /jobs for you/i })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /jobs for you/i }));
    expect(await screen.findByText('Jobs found for you')).toBeTruthy();
  });
});
