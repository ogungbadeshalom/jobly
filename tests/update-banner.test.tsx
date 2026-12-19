// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
import App from '../src/renderer/App';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * User choice in the auto-update flow (BUG-4 port from the release line):
 * - the "Update ready" banner gets two actions: "Restart to update" (IPC
 *   update:install) and "Not now" (IPC update:dismiss, hides the banner —
 *   never forces).
 */

beforeEach(() => resetApiOverrides());
afterEach(() => cleanup());

const readyState = { status: 'ready', version: '0.4.3' };

describe('update banner actions (App)', () => {
  it('shows "Restart to update" and "Not now" buttons when an update is ready', async () => {
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState) });
    render(React.createElement(App));
    expect(await screen.findByTestId('update-banner')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });

  it('no banner while the update state is not ready (idle / up-to-date / downloading)', async () => {
    __setApiOverride({ getUpdateState: () => Promise.resolve({ status: 'up-to-date' }) });
    render(React.createElement(App));
    await waitFor(() => expect(screen.queryByTestId('update-banner')).toBeNull());
  });

  it('"Restart to update" invokes the update:install channel', async () => {
    const installUpdate = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState), installUpdate });
    render(React.createElement(App));
    fireEvent.click(await screen.findByRole('button', { name: 'Restart to update' }));
    await waitFor(() => expect(installUpdate).toHaveBeenCalled());
  });

  it('"Not now" invokes update:dismiss and hides the banner', async () => {
    const dismissUpdate = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({ getUpdateState: () => Promise.resolve(readyState), dismissUpdate });
    render(React.createElement(App));
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(dismissUpdate).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('update-banner')).toBeNull());
  });

  it('a ready state pushed after mount (update:state broadcast) shows the banner', async () => {
    let fire: ((s: unknown) => void) | undefined;
    __setApiOverride({
      getUpdateState: () => Promise.resolve({ status: 'idle' }),
      onUpdateState: (cb: (s: unknown) => void) => {
        fire = cb;
        return () => {};
      }
    });
    render(React.createElement(App));
    expect(screen.queryByTestId('update-banner')).toBeNull();
    fire?.({ status: 'ready', version: '0.4.3' });
    expect(await screen.findByTestId('update-banner')).toBeTruthy();
  });

  it('exposes installUpdate and dismissUpdate bridging the update channels', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf8');
    expect(src.includes("'update:install'")).toBe(true);
    expect(src.includes("'update:dismiss'")).toBe(true);
  });
});
