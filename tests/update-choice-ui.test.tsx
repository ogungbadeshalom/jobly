import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import App from '../src/renderer/App';
import SettingsModal, { UpdatesSection } from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * User choice in the auto-update flow (v0.3.3 follow-up):
 * - the "Update ready" banner gets two actions: "Restart to update" (IPC
 *   update:install) and "Not now" (IPC update:dismiss, hides the banner —
 *   never forces);
 * - Settings → Updates gets the "Install updates automatically on quit"
 *   preference toggle (default ON), persisted via setPreference.
 */

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

const readyState = { status: 'ready', version: '0.3.3' };

function renderApp(): void {
  render(React.createElement(App));
}

describe('update banner actions (App)', () => {
  it('shows "Restart to update" and "Not now" buttons when an update is ready', async () => {
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState) });
    renderApp();
    expect(await screen.findByTestId('update-banner')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });

  it('"Restart to update" invokes the update:install channel', async () => {
    const installUpdate = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState), installUpdate });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(installUpdate).toHaveBeenCalled());
  });

  it('"Not now" invokes update:dismiss and hides the banner', async () => {
    const dismissUpdate = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState), dismissUpdate });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(dismissUpdate).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('update-banner')).toBeNull());
  });

  it('the banner never returns after dismissal for this session even if the state re-broadcasts ready', async () => {
    __setApiOverride({
      getUpdateState: () => Promise.resolve(readyState),
      dismissUpdate: () => Promise.resolve({ ok: true })
    });
    renderApp();
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByTestId('update-banner')).toBeNull());
    // a re-broadcast of the ready state must not resurrect the banner
    window.jobly.onUpdateState === undefined;
    const push = (window as unknown as { __fireUpdateState?: (s: unknown) => void }).__fireUpdateState;
    push?.(readyState);
    expect(screen.queryByTestId('update-banner')).toBeNull();
  });
});

describe('Settings → Updates preference toggle', () => {
  it('renders the "Install updates automatically on quit" toggle (default ON) in UpdatesSection', () => {
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState) });
    render(React.createElement(UpdatesSection, { appVersion: '0.3.3' }));
    const toggle = screen.getByTestId('auto-install-toggle');
    expect(toggle).toBeTruthy();
    expect((toggle as HTMLInputElement).checked).toBe(true);
  });

  it('reflects a stored OFF preference', async () => {
    __setApiOverride({
      getUpdateState: () => Promise.resolve(readyState),
      getPreference: (key: string) => Promise.resolve(key === 'autoInstallOnQuit' ? false : null)
    });
    render(React.createElement(UpdatesSection, { appVersion: '0.3.3' }));
    const toggle = (await screen.findByTestId('auto-install-toggle')) as HTMLInputElement;
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('persists the toggle through setPreference("autoInstallOnQuit", …)', async () => {
    const setPreference = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getUpdateState: () => Promise.resolve(readyState),
      getPreference: () => Promise.resolve(null),
      setPreference
    });
    render(React.createElement(UpdatesSection, { appVersion: '0.3.3' }));
    fireEvent.click(screen.getByTestId('auto-install-toggle'));
    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('autoInstallOnQuit', false));
  });
});

describe('preload API surface', () => {
  it('exposes installUpdate and dismissUpdate bridging the new channels', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf8');
    expect(src.includes("'update:install'")).toBe(true);
    expect(src.includes("'update:dismiss'")).toBe(true);
  });
});
