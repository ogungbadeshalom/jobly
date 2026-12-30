import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import ActivationGate from '../src/renderer/ActivationGate';
import type { LicenseStatusView } from '../src/renderer/SettingsModal';

/**
 * Issue #523 — the first-run activation screen (the launch gate).
 *
 * A clean "Enter your license key" screen shown when the gate is ENFORCING and
 * no valid license is activated. Wrong key → clear error, stays locked.
 * Correct key → unlock. No public key configured (ceremony pending) → a clean
 * "activation unavailable" state, never a crash.
 */

function makeStatus(over: Partial<LicenseStatusView> = {}): LicenseStatusView {
  return {
    gateEnabled: true,
    activated: false,
    license: null,
    trial: null,
    publicKeyConfigured: true,
    ...over
  };
}

type Jobly = { activateLicense: ReturnType<typeof vi.fn> };

describe('ActivationGate', () => {
  afterEach(() => {
    cleanup();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    (window as unknown as { jobly: Jobly }).jobly = { activateLicense: vi.fn() };
  });

  const activateLicense = () => (window as unknown as { jobly: Jobly }).jobly.activateLicense;

  it('renders a key input and an Activate button in the locked state', () => {
    render(<ActivationGate status={makeStatus()} onUnlocked={() => {}} />);
    expect(screen.getByLabelText(/license key/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /activate/i })).toBeTruthy();
    expect(screen.getByText(/enter your license key/i)).toBeTruthy();
  });

  it('calls activateLicense with the typed key and unlocks on ok', async () => {
    const unlock = activateLicense().mockResolvedValue({ ok: true });
    const onUnlocked = vi.fn();
    render(<ActivationGate status={makeStatus()} onUnlocked={onUnlocked} />);
    fireEvent.change(screen.getByLabelText(/license key/i), {
      target: { value: 'valid.token' }
    });
    fireEvent.click(screen.getByRole('button', { name: /activate/i }));
    expect(unlock).toHaveBeenCalledWith('valid.token');
    expect(await screen.findByTestId('activation-unlocked')).toBeTruthy();
    expect(onUnlocked).toHaveBeenCalledTimes(1);
  });

  it('shows a clear error and stays locked on a wrong key', async () => {
    activateLicense().mockResolvedValue({
      ok: false,
      error: 'license signature verification failed'
    });
    const onUnlocked = vi.fn();
    render(<ActivationGate status={makeStatus()} onUnlocked={onUnlocked} />);
    fireEvent.change(screen.getByLabelText(/license key/i), {
      target: { value: 'wrong.key' }
    });
    fireEvent.click(screen.getByRole('button', { name: /activate/i }));
    expect(await screen.findByText(/signature verification failed/i)).toBeTruthy();
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /activate/i })).toBeTruthy();
  });

  it('does not attempt activation when the key field is empty', () => {
    const unlockSpy = activateLicense();
    render(<ActivationGate status={makeStatus()} onUnlocked={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /activate/i }));
    expect(unlockSpy).not.toHaveBeenCalled();
  });

  it('shows a clean activation-unavailable state when no public key is configured', () => {
    render(
      <ActivationGate
        status={makeStatus({ publicKeyConfigured: false })}
        onUnlocked={() => {}}
      />
    );
    expect(screen.getByText(/activation is unavailable/i)).toBeTruthy();
    // No key input or Activate button in the ceremony-pending state — the
    // user is told to contact their provider instead of pasting into a dead
    // field.
    expect(screen.queryByLabelText(/license key/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /activate/i })).toBeNull();
  });
});