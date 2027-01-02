// Issue #560 Feature 2 — the license-key application quota, enforcement side.
// The payload field, the usage counter, and the license-gen flag live in the
// quota core (PR #564's LicenseUsageStore — the provider seam below is its
// integration point: it implements ApplicationQuotaProvider and wires in at
// the shell). This module is what the pipeline needs: the batch never
// exceeds the remaining allowance, and an exhausted key fires nothing and
// says so in plain words.

export interface ApplicationQuotaProvider {
  /** Applications left under the key's allowance; null = no quota source
   * (a key without the field, or the pre-quota build) = unlimited. */
  remaining: () => number | null;
  /** The key's total allowance when known; null = unlimited/unknown. */
  allowance: () => number | null;
  /** Count n fired applications against the allowance. */
  record: (n: number) => void;
}

export const unlimitedQuota: ApplicationQuotaProvider = {
  remaining: () => null,
  allowance: () => null,
  record: () => {}
};

export interface QuotaVerdict {
  ok: boolean;
  /** How many applications may fire (already clamped to the allowance). */
  allowed: number;
  /** The plain-words refusal when ok is false. */
  message?: string;
}

export function quotaGateVerdict(remaining: number | null, planned: number): QuotaVerdict {
  // No quota source = unlimited during testing (a v1 key has no field).
  if (remaining === null) return { ok: true, allowed: planned };
  if (remaining > 0) return { ok: true, allowed: Math.min(planned, remaining) };
  return { ok: false, allowed: 0, message: quotaExhaustedMessage(null) };
}

export function clampBatchToAllowance(
  batch: number | null,
  remaining: number | null,
  defaultBatch: number
): number {
  const requested = batch ?? defaultBatch;
  if (remaining === null) return requested;
  return Math.min(requested, Math.max(remaining, 0));
}

export function quotaExhaustedMessage(allowance: number | null): string {
  return allowance != null
    ? `Your license key covers ${allowance} applications and they've all been used — nothing more will fire until it's refilled. Ask the owner for a refill to keep applying.`
    : 'Your license key has no applications left — nothing more will fire until it\'s refilled. Ask the owner for a refill to keep applying.';
}

// --- The #564 integration adapter -----------------------------------------

export interface LicenseQuotaDeps {
  /** The verified license payload's applications allowance; null = no valid
   * license (unlimited here — the license gate owns that refusal). */
  getAllowance: () => number | null;
  /** The usage counter (LicenseUsageStore.used()). */
  used: () => number;
  record: (n: number) => void;
}

/** The real quota provider: remaining = allowance − used, clamped at 0. */
export function licenseQuotaProvider(deps: LicenseQuotaDeps): ApplicationQuotaProvider {
  return {
    remaining: () => {
      const allowance = deps.getAllowance();
      if (allowance === null) return null;
      return Math.max(0, allowance - deps.used());
    },
    allowance: deps.getAllowance,
    record: deps.record
  };
}
