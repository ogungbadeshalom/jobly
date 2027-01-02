import { describe, expect, it } from 'vitest';
import {
  quotaGateVerdict,
  clampBatchToAllowance,
  quotaExhaustedMessage,
  licenseQuotaProvider,
  unlimitedQuota,
  type ApplicationQuotaProvider
} from '../src/main/apply-quota';

// Issue #560 Feature 2: the license-key application quota, as the intent
// layer sees it. The payload/counter live in the quota core (PR #564's
// LicenseUsageStore — the provider seam below is its integration point); this
// module is the ENFORCEMENT the pipeline needs: the batch never exceeds the
// remaining allowance, and an exhausted key fires nothing and says so in
// plain words.

describe('the quota verdict', () => {
  it('no quota source (remaining null) = unlimited during testing', () => {
    const verdict = quotaGateVerdict(null, 10);
    expect(verdict.ok).toBe(true);
    expect(verdict.allowed).toBe(10);
    expect(verdict.message).toBeUndefined();
  });

  it('under the allowance → allowed as-is', () => {
    const verdict = quotaGateVerdict(25, 10);
    expect(verdict.ok).toBe(true);
    expect(verdict.allowed).toBe(10);
  });

  it('exactly the allowance → allowed', () => {
    expect(quotaGateVerdict(10, 10)).toMatchObject({ ok: true, allowed: 10 });
  });

  it('exhausted (0 left) → blocked, nothing may fire', () => {
    const verdict = quotaGateVerdict(0, 10);
    expect(verdict.ok).toBe(false);
    expect(verdict.allowed).toBe(0);
    expect(verdict.message).toMatch(/refill/i);
  });
});

describe('the batch never exceeds the remaining allowance', () => {
  it('the bare default (10) clamps to a smaller allowance', () => {
    expect(clampBatchToAllowance(null, 4, 10)).toBe(4);
  });

  it('an explicit batch clamps too', () => {
    expect(clampBatchToAllowance(10, 3, 10)).toBe(3);
  });

  it('a batch under the allowance passes unchanged', () => {
    expect(clampBatchToAllowance(5, 25, 10)).toBe(5);
  });

  it('no quota source leaves the batch alone', () => {
    expect(clampBatchToAllowance(null, null, 10)).toBe(10);
    expect(clampBatchToAllowance(7, null, 10)).toBe(7);
  });

  it('zero remaining clamps to zero — the run is blocked downstream', () => {
    expect(clampBatchToAllowance(null, 0, 10)).toBe(0);
  });
});

describe('the plain-words refill message', () => {
  it('names the allowance and asks the owner for a refill', () => {
    expect(quotaExhaustedMessage(10)).toMatch(/10 applications/);
    expect(quotaExhaustedMessage(10)).toMatch(/refill/i);
  });

  it('without a known allowance it still says plainly what to do', () => {
    expect(quotaExhaustedMessage(null)).toMatch(/no applications left/i);
    expect(quotaExhaustedMessage(null)).toMatch(/refill/i);
  });
});

describe('the provider seam', () => {
  it('the default provider is unlimited — no quota source on this build', () => {
    expect(unlimitedQuota.remaining()).toBeNull();
    expect(() => unlimitedQuota.record(5)).not.toThrow();
  });

  it('a real provider decides the verdict', () => {
    const used: number[] = [];
    const provider: ApplicationQuotaProvider = {
      remaining: () => 0,
      record: (n) => used.push(n)
    };
    const verdict = quotaGateVerdict(provider.remaining(), 10);
    expect(verdict.ok).toBe(false);
    if (verdict.ok) provider.record(verdict.allowed);
    expect(used).toEqual([]);
  });
});

// PR #564's LicenseUsageStore + the v2 payload's applications field are the
// real quota source; this adapter is the shell wiring between them and the
// pipeline's provider seam.
describe('licenseQuotaProvider — the #564 integration adapter', () => {
  it('remaining = the payload allowance minus the used counter', () => {
    const provider = licenseQuotaProvider({ getAllowance: () => 100, used: () => 90, record: () => {} });
    expect(provider.remaining()).toBe(10);
    expect(provider.allowance()).toBe(100);
  });

  it('no valid license (null allowance) = unlimited — the license gate owns that refusal', () => {
    const provider = licenseQuotaProvider({ getAllowance: () => null, used: () => 7, record: () => {} });
    expect(provider.remaining()).toBeNull();
    expect(provider.allowance()).toBeNull();
  });

  it('record forwards to the usage store', () => {
    const recorded: number[] = [];
    const provider = licenseQuotaProvider({ getAllowance: () => 10, used: () => 0, record: (n) => recorded.push(n) });
    provider.record(3);
    expect(recorded).toEqual([3]);
  });

  it('use beyond the allowance clamps to zero — exhausted', () => {
    const provider = licenseQuotaProvider({ getAllowance: () => 10, used: () => 14, record: () => {} });
    expect(provider.remaining()).toBe(0);
    expect(quotaGateVerdict(provider.remaining(), 10).ok).toBe(false);
  });
});
