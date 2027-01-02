import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  verifyLicense,
  LICENSE_SCHEMA,
  LICENSE_SCHEMA_V2,
  type LicensePayload
} from '../src/main/license';
import { LicenseUsageStore } from '../src/main/license-usage';

/**
 * Issue #560 Feature 2 — the license application quota (the CORE): the
 * payload's applications-allowance field (schema v2, read backward-
 * compatibly), the local usage counter beside the license token, and the
 * license-gen --applications flag.
 *
 * Backward compatibility is the contract: a v1 key (JL-TESTER-001) has NO
 * allowance field → unlimited during testing; a v2 key carries a non-negative
 * integer allowance. Every test generates its OWN keypair — no real key
 * material in tests.
 */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();

const MACHINE_HASH = 'a'.repeat(64);
const NOW = new Date('2027-06-15T12:00:00');

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: LICENSE_SCHEMA,
    licensee: 'Ada Lovelace <ada@example.com>',
    product: 'jobly',
    machine: MACHINE_HASH,
    issued: '2027-01-01',
    expires: null,
    features: ['apply-automation'],
    licenseId: 'JL-0001',
    ...over
  };
}

/** Sign the exact JSON bytes the way scripts/license-gen.ts does. */
function tokenize(lic: Record<string, unknown>): string {
  const bytes = Buffer.from(JSON.stringify(lic), 'utf8');
  const sig = sign(null, bytes, privateKey);
  return `${bytes.toString('base64url')}.${sig.toString('base64url')}`;
}

describe('license payload: the applications allowance (#560)', () => {
  it('verifies a v2 key with an applications allowance and exposes it', () => {
    const token = tokenize(payload({ schema: LICENSE_SCHEMA_V2, applications: 100 }));
    const res = verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.license.applications).toBe(100);
  });

  it('reads a v1 key as UNLIMITED (applications null) — JL-TESTER-001 keeps working', () => {
    const token = tokenize(payload()); // v1: no applications field at all
    const res = verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.license.applications).toBeNull();
  });

  it('rejects a v2 key whose applications field is missing', () => {
    const { applications: _omit, ...noQuota } = payload({ schema: LICENSE_SCHEMA_V2, applications: 10 });
    const token = tokenize(noQuota);
    expect(verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW })).toMatchObject({
      ok: false,
      error: 'malformed'
    });
  });

  it('rejects a v2 key with a negative, fractional, or non-numeric allowance', () => {
    for (const bad of [-5, 3.5, '10', null]) {
      const token = tokenize(payload({ schema: LICENSE_SCHEMA_V2, applications: bad }));
      expect(
        verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW })
      ).toMatchObject({ ok: false, error: 'malformed' });
    }
  });

  it('accepts a v2 key with allowance 0 (exhausted at issue)', () => {
    const token = tokenize(payload({ schema: LICENSE_SCHEMA_V2, applications: 0 }));
    const res = verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.license.applications).toBe(0);
  });

  it('still rejects an unknown future schema (v3)', () => {
    const token = tokenize(payload({ schema: 'jobly-license-v3', applications: 10 }));
    expect(verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW })).toMatchObject({
      ok: false,
      error: 'schema'
    });
  });
});

describe('LicenseUsageStore (#560): the local counter beside the token', () => {
  it('starts at 0 in a fresh dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      expect(new LicenseUsageStore(dir).used()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records applications cumulatively and persists across instances', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      const a = new LicenseUsageStore(dir);
      expect(a.record(3)).toBe(3);
      expect(a.record(2)).toBe(5);
      // A NEW instance (the app relaunching) reads the same counter.
      expect(new LicenseUsageStore(dir).used()).toBe(5);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('computes remaining against the allowance; null allowance → null (unlimited)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      const store = new LicenseUsageStore(dir);
      store.record(4);
      expect(store.remaining(10)).toBe(6);
      expect(store.remaining(4)).toBe(0);
      expect(store.remaining(null)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('treats a corrupt usage file as a fresh counter (never throws)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      writeFileSync(join(dir, 'license-usage.json'), '{not json at all', 'utf8');
      expect(new LicenseUsageStore(dir).used()).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a negative record (usage can only grow)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      expect(() => new LicenseUsageStore(dir).record(-1)).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('license-gen --applications (#560): the allowance flag', () => {
  const GEN = join(__dirname, '..', 'scripts', 'license-gen.ts');

  function runGen(flags: string[]): string {
    return execFileSync(
      process.execPath,
      ['--experimental-strip-types', GEN, 'issue', '--licensee', 'Test Tester <t@example.com>', ...flags],
      { env: { ...process.env, JOBLY_LICENSE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() } }
    ).toString().trim();
  }

  it('issues a v2 token with the allowance when --applications is passed', () => {
    const token = runGen(['--machine', 'any', '--expires', 'never', '--applications', '100']);
    const res = verifyLicense(PUBLIC_PEM, token, { now: NOW });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.license.schema).toBe(LICENSE_SCHEMA_V2);
      expect(res.license.applications).toBe(100);
    }
  });

  it('issues a v1 token (unlimited) when the flag is omitted', () => {
    const token = runGen(['--machine', 'any', '--expires', 'never']);
    const res = verifyLicense(PUBLIC_PEM, token, { now: NOW });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.license.schema).toBe(LICENSE_SCHEMA);
      expect(res.license.applications).toBeNull();
    }
  });

  it('fails with a clear error on a non-integer allowance', () => {
    let stderr = '';
    try {
      runGen(['--machine', 'any', '--applications', 'lots']);
    } catch (err) {
      stderr = String((err as { stderr?: Buffer }).stderr ?? (err as Error).message);
    }
    expect(stderr).toContain('--applications');
  });
});

describe('usage file format (#560)', () => {
  it('writes plain JSON { used, updatedAt } the owner can read beside the token', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jl560-usage-'));
    try {
      const store = new LicenseUsageStore(dir);
      store.record(7);
      const raw = JSON.parse(readFileSync(join(dir, 'license-usage.json'), 'utf8')) as {
        used: number;
        updatedAt: string;
      };
      expect(raw.used).toBe(7);
      expect(typeof raw.updatedAt).toBe('string');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
