import React, { useState } from 'react';
import type { LicenseStatusView } from './SettingsModal';
// Bundled by Vite so the built renderer ships the logo (same import as App).
import logoUrl from '../../resources/icon.png';

/**
 * Issue #523 — the first-run key-activation gate (NOT buried in Settings).
 *
 * When the gate is ENFORCING and no valid license is activated, the app shows
 * this minimal starter screen at launch: paste a key → verify → unlock into
 * the full app. A wrong key shows a clear error and stays locked; a build that
 * hasn't received the owner's public key yet (ceremony pending) shows a clean
 * "activation unavailable" state rather than a crash.
 */
export default function ActivationGate(props: {
  status: LicenseStatusView;
  onUnlocked: () => void;
}): React.ReactElement {
  const { status, onUnlocked } = props;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unlocked, setUnlocked] = useState(false);

  const activate = async () => {
    const trimmed = key.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = (await window.jobly.activateLicense?.(trimmed)) as {
        ok: boolean;
        error?: string;
      };
      if (res?.ok) {
        setUnlocked(true);
        onUnlocked();
      } else {
        setError(res?.error ?? 'Activation failed.');
      }
    } catch {
      setError('Activation failed.');
    } finally {
      setBusy(false);
    }
  };

  const noPublicKey = status.publicKeyConfigured === false;

  return (
    <div className="activation-gate" data-testid="activation-gate">
      <div className="empty-state">
        <img src={logoUrl} alt="Jobly logo" width={44} height={44} className="empty-logo" />
        <h2 className="empty-headline" data-testid="activation-heading">
          {noPublicKey ? 'Jobly is locked' : 'Enter your license key'}
        </h2>

        {noPublicKey ? (
          <p className="activation-subline" data-testid="activation-unavailable">
            Activation is unavailable in this build (license key ceremony pending).
            Please contact your license provider.
          </p>
        ) : (
          <>
            <p className="activation-subline">
              Your license key unlocks Jobly. Paste it below to get started.
            </p>
            <form
              className="activation-form"
              onSubmit={(e) => {
                e.preventDefault();
                void activate();
              }}
            >
              <input
                type="text"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder="License key"
                aria-label="License key"
                autoFocus
                spellCheck={false}
                data-testid="activation-key-input"
              />
              <button
                type="submit"
                className="apply-submit"
                disabled={busy || key.trim().length === 0}
                data-testid="activation-activate"
              >
                {busy ? 'Activating…' : 'Activate'}
              </button>
            </form>
            {error && (
              <p className="activation-error" role="alert" data-testid="activation-error">
                {error}
              </p>
            )}
            {unlocked && (
              <p className="activation-ok" data-testid="activation-unlocked">
                Unlocked — welcome back.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}