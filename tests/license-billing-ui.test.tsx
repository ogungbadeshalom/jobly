import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import React from 'react';
import SettingsModal from '../src/renderer/SettingsModal';
import { __setApiOverride, resetApiOverrides } from './app-test-helpers';

/**
 * docs/DESIGN-auth-and-licensing.md §4.4 — the Billing tab render test: the
 * activation happy path; the invalid key error display; the status readout
 * (the licensee/expiry); the trial countdown.
 */

function settingsFixture() {
  return {
    profile: { name: 'Ada', email: 'a@b.c', phone: '', location: '' },
    answers: [],
    emailConfigured: true,
    email: null,
    onboardingStatus: 'completed',
    prefs: { showApplyBrowser: null, chromeProfile: null }
  };
}

const STATUS_NOT_ACTIVATED = {
  gateEnabled: false,
  activated: false,
  license: null,
  trial: null,
  publicKeyConfigured: true
};

beforeEach(() => resetApiOverrides());
afterEach(cleanup);

async function openBilling() {
  __setApiOverride({ getSettings: () => Promise.resolve(settingsFixture()) });
  render(React.createElement(SettingsModal, { open: true, onClose: () => {} }));
  fireEvent.click(await screen.findByRole('tab', { name: 'Billing' }));
  await screen.findByText('License activation');
}

describe('Billing tab — license activation', () => {
  it('shows the status readout with licensee, id and expiry when activated', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () =>
        Promise.resolve({
          gateEnabled: false,
          activated: true,
          license: {
            licensee: 'Ada Lovelace <ada@example.com>',
            licenseId: 'JL-0001',
            expires: '2027-12-28',
            machineBound: true,
            features: ['apply-automation']
          },
          trial: null,
          publicKeyConfigured: true
        })
    });
    await openBilling();
    const status = await screen.findByTestId('license-status');
    expect(status.textContent).toContain('Ada Lovelace <ada@example.com>');
    expect(status.textContent).toContain('JL-0001');
    expect(status.textContent).toContain('Expires 2027-12-28');
    expect(status.textContent).toContain('bound to this machine');
    expect(screen.getByRole('button', { name: 'Deactivate' })).toBeTruthy();
  });

  it('shows a perpetual license without an expiry line', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () =>
        Promise.resolve({
          ...STATUS_NOT_ACTIVATED,
          activated: true,
          license: {
            licensee: 'Ada',
            licenseId: 'JL-0002',
            expires: null,
            machineBound: false,
            features: []
          }
        })
    });
    await openBilling();
    const status = await screen.findByTestId('license-status');
    expect(status.textContent).toContain('Perpetual license');
    expect(status.textContent).not.toContain('Expires');
  });

  it('shows the trial countdown while the trial is active', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () =>
        Promise.resolve({ ...STATUS_NOT_ACTIVATED, trial: { startedAt: '2026-12-28', daysRemaining: 9 } })
    });
    await openBilling();
    const status = await screen.findByTestId('license-status');
    expect(status.textContent).toContain('Trial:');
    expect(status.textContent).toContain('9 days remaining');
  });

  it('shows "No license activated" when neither license nor trial exists', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () => Promise.resolve(STATUS_NOT_ACTIVATED)
    });
    await openBilling();
    expect(await screen.findByText('No license activated.')).toBeTruthy();
  });

  it('activates a pasted key (happy path): clears the input and refreshes the status', async () => {
    const activateLicense = vi.fn(() => Promise.resolve({ ok: true }));
    let calls = 0;
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () => {
        calls += 1;
        return Promise.resolve(calls <= 1 ? STATUS_NOT_ACTIVATED : { ...STATUS_NOT_ACTIVATED, activated: true });
      },
      activateLicense
    });
    await openBilling();
    const input = (await screen.findByLabelText('License key')) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'tok.sig' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    await waitFor(() => expect(activateLicense).toHaveBeenCalledWith('tok.sig'));
    await waitFor(() => expect(screen.getByText('License activated.')).toBeTruthy());
    expect(input.value).toBe('');
    // The status refetched post-activation.
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
  });

  it('shows the verification error for an invalid key (never a fake success)', async () => {
    const activateLicense = vi.fn(() =>
      Promise.resolve({ ok: false, error: 'license signature verification failed' })
    );
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () => Promise.resolve(STATUS_NOT_ACTIVATED),
      activateLicense
    });
    await openBilling();
    const input = await screen.findByLabelText('License key');
    fireEvent.change(input, { target: { value: 'bad.token' } });
    fireEvent.click(screen.getByRole('button', { name: 'Activate' }));
    // The error line renders with a ⚠ marker prefix — match the message as a
    // substring, never an exact text node.
    await waitFor(() =>
      expect(screen.getByText(/license signature verification failed/)).toBeTruthy()
    );
  });

  it('deactivates from the status block', async () => {
    const deactivateLicense = vi.fn(() => Promise.resolve({ ok: true }));
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () =>
        Promise.resolve({
          ...STATUS_NOT_ACTIVATED,
          activated: true,
          license: { licensee: 'Ada', licenseId: 'JL-0003', expires: null, machineBound: false, features: [] }
        }),
      deactivateLicense
    });
    await openBilling();
    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    await waitFor(() => expect(deactivateLicense).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('License deactivated.')).toBeTruthy());
  });

  it('flags the unconfigured public key build and the gate requirement', async () => {
    __setApiOverride({
      getSettings: () => Promise.resolve(settingsFixture()),
      licenseStatus: () =>
        Promise.resolve({ ...STATUS_NOT_ACTIVATED, gateEnabled: true, publicKeyConfigured: false })
    });
    await openBilling();
    expect(
      await screen.findByText(/Activation is unavailable in this build/)
    ).toBeTruthy();
    expect(screen.getByText(/Apply automation requires a valid license/)).toBeTruthy();
    // The Activate button stays disabled until a key is pasted.
    expect((screen.getByRole('button', { name: 'Activate' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
