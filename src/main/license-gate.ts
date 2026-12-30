/**
 * Issue #523 — the live key-activation gate DECISION (pure, unit-testable).
 *
 * The v1.0 licensing shut down in #492 as an inert preference flag defaulting
 * OFF. #523 flips it live: released builds enforce the key gate (a tester
 * pastes a key and the app unlocks), while dev/QA sessions are never locked
 * out.
 *
 * The decision is a pure function of two signals — dev mode and an explicit
 * bypass env — so a packaged (non-dev) run ALWAYS enforces unless the owner
 * sets the escape. There is deliberate no preference path here: a shipped
 * tester build must not let the user turn the gate off from settings.
 */

/**
 * The explicit owner/QA escape: set to "1" to skip the gate even in a
 * released build (used by QA harnesses that run a packaged app). Dev-mode
 * detection alone already bypasses dev sessions.
 */
export const LICENSE_GATE_BYPASS_ENV = 'JOBLY_BYPASS_LICENSE_GATE';

export interface LicenseGateInput {
  /** The app is running from the dev server (VITE_DEV_SERVER_URL set). */
  isDev: boolean;
  /** The LICENSE_GATE_BYPASS_ENV variable is set to a truthy value. */
  envBypass: boolean;
}

/**
 * Derive the gate input from a process.env-like record. The production caller
 * passes `process.env`; tests pass a plain object so the reading logic is
 * deterministic.
 */
export function licenseGateInputFromEnv(
  env: Record<string, string | undefined>
): LicenseGateInput {
  const devServerUrl = env.VITE_DEV_SERVER_URL;
  const bypass = env[LICENSE_GATE_BYPASS_ENV];
  return {
    isDev: !!devServerUrl && devServerUrl.trim().length > 0,
    envBypass: !!bypass && bypass.trim().length > 0
  };
}

/** Whether the key-activation gate is ENFORCING in this run. */
export function shouldEnforceLicenseGate(input: LicenseGateInput): boolean {
  return !input.isDev && !input.envBypass;
}