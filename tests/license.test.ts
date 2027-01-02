import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  verifyLicense,
  LICENSE_SCHEMA,
  type LicensePayload
} from '../src/main/license';

/**
 * docs/DESIGN-auth-and-licensing.md §4.4 — license.test.ts: the verify happy
 * path; the tampered payload; the wrong product; the expired; the
 * not-yet-valid; the wrong machine; the schema mismatch; the malformed tokens
 * (the truncation, the bad base64); the perpetual licenses; the future-dated
 * issue.
 *
 * Every test generates its OWN keypair — the real (owner) public key never
 * appears in tests, matching the no-credentials rule.
 */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const OTHER = generateKeyPairSync('ed25519');

const MACHINE_HASH = 'a'.repeat(64);
const NOW = new Date('2027-06-15T12:00:00');

function payload(over: Partial<LicensePayload> = {}): LicensePayload {
  return {
    schema: LICENSE_SCHEMA,
    licensee: 'Ada Lovelace <ada@example.com>',
    product: 'jobly',
    machine: MACHINE_HASH,
    issued: '2027-01-01',
    expires: null,
    features: ['apply-automation'],
    licenseId: 'JL-0001',
    applications: null, // v1 default: no allowance field = unlimited (#560)
    ...over
  };
}

/** Sign the exact JSON bytes the way scripts/license-gen.ts does. */
function tokenize(lic: LicensePayload, signKey = privateKey): string {
  const bytes = Buffer.from(JSON.stringify(lic), 'utf8');
  const sig = sign(null, bytes, signKey);
  return `${bytes.toString('base64url')}.${sig.toString('base64url')}`;
}

describe('verifyLicense', () => {
  it('verifies a well-formed machine-bound perpetual license', () => {
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload()), {
      machineIdHash: MACHINE_HASH,
      now: NOW
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.license.licensee).toBe('Ada Lovelace <ada@example.com>');
      expect(res.license.licenseId).toBe('JL-0001');
      expect(res.license.expires).toBeNull();
      expect(res.license.features).toEqual(['apply-automation']);
    }
  });

  it('accepts an "any"-machine key without a machine hash (pre-binding)', () => {
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload({ machine: 'any' })), { now: NOW });
    expect(res.ok).toBe(true);
  });

  it('rejects a tampered payload (one flipped byte in the JSON section)', () => {
    const token = tokenize(payload());
    const [p, s] = token.split('.');
    const bytes = Buffer.from(p, 'base64url');
    const json = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    json.licensee = 'Mallory <mallory@example.com>';
    const tampered = Buffer.from(JSON.stringify(json), 'utf8').toString('base64url');
    const res = verifyLicense(PUBLIC_PEM, `${tampered}.${s}`, {
      machineIdHash: MACHINE_HASH,
      now: NOW
    });
    expect(res).toMatchObject({ ok: false, error: 'signature' });
  });

  it('rejects a signature made with a different key', () => {
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload(), OTHER.privateKey), {
      machineIdHash: MACHINE_HASH,
      now: NOW
    });
    expect(res).toMatchObject({ ok: false, error: 'signature' });
  });

  it('rejects a truncated token (missing signature section)', () => {
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload()).split('.')[0], { now: NOW });
    expect(res).toMatchObject({ ok: false, error: 'malformed' });
  });

  it('rejects garbage tokens (bad base64url, empty, not-a-token)', () => {
    expect(verifyLicense(PUBLIC_PEM, '!!!.???', { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
    expect(verifyLicense(PUBLIC_PEM, '', { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
    expect(verifyLicense(PUBLIC_PEM, 'not-a-license', { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
    expect(verifyLicense(PUBLIC_PEM, 'a.b.c', { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
    // Valid base64url of non-JSON bytes.
    const junk = Buffer.from('not json at all').toString('base64url');
    expect(verifyLicense(PUBLIC_PEM, `${junk}.${junk}`, { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
    // Valid JSON but not an object.
    const arr = Buffer.from('[1,2,3]', 'utf8').toString('base64url');
    const sig = Buffer.from('x').toString('base64url');
    expect(verifyLicense(PUBLIC_PEM, `${arr}.${sig}`, { now: NOW })).toMatchObject({ ok: false, error: 'malformed' });
  });

  it('rejects a schema mismatch', () => {
    // Issue #560 promoted jobly-license-v2 to a real (quota) schema — the
    // unknown-schema guard now rejects v3+. A v2 payload without the
    // allowance field is covered as 'malformed' in license-quota-core.test.ts.
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload({ schema: 'jobly-license-v3' })), {
      machineIdHash: MACHINE_HASH,
      now: NOW
    });
    expect(res).toMatchObject({ ok: false, error: 'schema' });
  });

  it('rejects a wrong product', () => {
    const res = verifyLicense(PUBLIC_PEM, tokenize(payload({ product: 'jobly-pro' })), {
      machineIdHash: MACHINE_HASH,
      now: NOW
    });
    expect(res).toMatchObject({ ok: false, error: 'product' });
  });

  it('rejects a machine-bound key verified on another machine (and without a hash)', () => {
    const token = tokenize(payload());
    expect(
      verifyLicense(PUBLIC_PEM, token, { machineIdHash: 'b'.repeat(64), now: NOW })
    ).toMatchObject({ ok: false, error: 'machine' });
    expect(verifyLicense(PUBLIC_PEM, token, { machineIdHash: null, now: NOW })).toMatchObject({
      ok: false,
      error: 'machine'
    });
    expect(verifyLicense(PUBLIC_PEM, token, { now: NOW })).toMatchObject({ ok: false, error: 'machine' });
  });

  it('rejects an expired license, inclusive through the expiry day', () => {
    const token = tokenize(payload({ expires: '2027-06-15' }));
    expect(verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW })).toMatchObject({ ok: true });
    expect(
      verifyLicense(PUBLIC_PEM, token, {
        machineIdHash: MACHINE_HASH,
        now: new Date('2027-06-15T23:59:59')
      })
    ).toMatchObject({ ok: true });
    expect(
      verifyLicense(PUBLIC_PEM, token, {
        machineIdHash: MACHINE_HASH,
        now: new Date('2027-06-16T00:00:01')
      })
    ).toMatchObject({ ok: false, error: 'expired' });
  });

  it('rejects a future-dated license as not-yet-valid, then accepts on the issued day', () => {
    const token = tokenize(payload({ issued: '2027-07-01' }));
    expect(verifyLicense(PUBLIC_PEM, token, { machineIdHash: MACHINE_HASH, now: NOW })).toMatchObject({
      ok: false,
      error: 'not-yet-valid'
    });
    expect(
      verifyLicense(PUBLIC_PEM, token, {
        machineIdHash: MACHINE_HASH,
        now: new Date('2027-07-01T00:00:00')
      })
    ).toMatchObject({ ok: true });
  });

  it('rejects an empty public key and an invalid PEM as not-configured, never as tampering', () => {
    expect(verifyLicense('', tokenize(payload()), { now: NOW })).toMatchObject({ ok: false, error: 'no-public-key' });
    expect(verifyLicense('   ', tokenize(payload()), { now: NOW })).toMatchObject({ ok: false, error: 'no-public-key' });
    expect(verifyLicense('-----BEGIN NOT A KEY-----', tokenize(payload()), { now: NOW })).toMatchObject({
      ok: false,
      error: 'no-public-key'
    });
  });

  it('verifies a signed payload whose JSON key order differs (bytes are what was signed)', () => {
    // Reordered keys — a different serializer must still verify because the
    // signature covers whatever bytes the generator produced.
    const lic = payload();
    const reordered = {
      licenseId: lic.licenseId,
      features: lic.features,
      expires: lic.expires,
      issued: lic.issued,
      machine: lic.machine,
      product: lic.product,
      licensee: lic.licensee,
      schema: lic.schema
    } as unknown as LicensePayload;
    const bytes = Buffer.from(JSON.stringify(reordered), 'utf8');
    const signature = sign(null, bytes, privateKey);
    const res = verifyLicense(
      PUBLIC_PEM,
      `${bytes.toString('base64url')}.${signature.toString('base64url')}`,
      { machineIdHash: MACHINE_HASH, now: NOW }
    );
    expect(res.ok).toBe(true);
  });
});
