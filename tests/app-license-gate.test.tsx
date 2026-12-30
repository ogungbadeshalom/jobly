// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { renderApp, __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * Issue #523 — the launch gate wiring in App.tsx.
 *
 * When license:status reports gateEnabled && !activated, App renders the
 * ActivationGate instead of the main app. When the gate is off (dev/QA) or a
 * valid license is already activated, App renders normally. The gate unlocks
 * in-place (no reload) after a successful activation.
 */

afterEach(() => {
  cleanup();
  resetApiOverrides();
});

function lockedStatus() {
  return {
    gateEnabled: true,
    activated: false,
    license: null,
    trial: null,
    publicKeyConfigured: true
  };
}

describe('App launch gate', () => {
  it('renders the activation gate instead of the app when enforcing + not activated', async () => {
    __setApiOverride({
      licenseStatus: () => Promise.resolve(lockedStatus())
    });
    render(renderApp());
    expect(await screen.findByTestId('activation-gate')).toBeTruthy();
    expect(screen.queryByTestId('chat-view')).toBeNull();
    expect(screen.queryByTestId('sidebar-logo')).toBeNull();
  });

  it('renders the full app when the gate is not enforcing (dev/QA)', async () => {
    __setApiOverride({
      licenseStatus: () =>
        Promise.resolve({
          gateEnabled: false,
          activated: false,
          license: null,
          trial: null,
          publicKeyConfigured: false
        })
    });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('chat-view')).toBeTruthy());
    expect(screen.queryByTestId('activation-gate')).toBeNull();
  });

  it('renders the full app when already activated', async () => {
    __setApiOverride({
      licenseStatus: () =>
        Promise.resolve({
          gateEnabled: true,
          activated: true,
          license: {
            licensee: 'Tester One <tester@example.com>',
            licenseId: 'JL-0001',
            expires: null,
            machineBound: false,
            features: ['apply-automation']
          },
          trial: null,
          publicKeyConfigured: true
        })
    });
    render(renderApp());
    await waitFor(() => expect(screen.queryByTestId('chat-view')).toBeTruthy());
    expect(screen.queryByTestId('activation-gate')).toBeNull();
  });

  it('unlocks in-place after a successful activation', async () => {
    __setApiOverride({
      licenseStatus: () => Promise.resolve(lockedStatus()),
      activateLicense: () => Promise.resolve({ ok: true })
    });
    render(renderApp());
    await screen.findByTestId('activation-gate');
    fireEvent.change(screen.getByLabelText(/license key/i), {
      target: { value: 'valid.token' }
    });
    fireEvent.click(screen.getByRole('button', { name: /activate/i }));
    // After activation the gate re-checks status → now activated → full app.
    await waitFor(() => expect(screen.queryByTestId('chat-view')).toBeTruthy());
    expect(screen.queryByTestId('activation-gate')).toBeNull();
  });
});