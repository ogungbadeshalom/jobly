import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyLicense, LICENSE_SCHEMA } from '../src/main/license';

/**
 * Issue #523 — seeding-format pinning tests (test keypair, in-test minted).
 *
 * These tests PIN the exact paste instructions the owner follows in
 * docs/LICENSE-CEREMONY.md §523, so the ceremony can never silently drift
 * from what the verifier accepts:
 *   - both PEM paste forms (multi-line template literal AND the single-line
 *     \n-joined string) verify identically;
 *   - a portable tester key (machine "any") activates WITHOUT a machine hash
 *     — it works on every tester install;
 *   - the token shape is the two-part base64url form the generator prints.
 *
 * Every key here is generated IN THIS TEST — no real key material ever
 * appears in the repository (docs/LICENSE-CEREMONY.md ops note).
 */

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUBLIC_MULTILINE = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
// The single-line paste form the ceremony doc offers as the alternative.
const PUBLIC_JOINED = PUBLIC_MULTILINE.split('\n').join('\\n').replace(/\\n/g, '\n');

/** Issue a token exactly the way scripts/license-gen.ts does. */
function issueToken(over: Record<string, unknown> = {}, signKey = privateKey): string {
  const payload = {
    schema: LICENSE_SCHEMA,
    licensee: 'Jobly Tester (test cohort)',
    product: 'jobly',
    machine: 'any',
    issued: '2026-12-30',
    expires: '2027-03-31',
    features: ['apply-automation'],
    licenseId: 'JL-TESTER-001',
    ...over
  };
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = sign(null, bytes, signKey);
  return `${bytes.toString('base64url')}.${sig.toString('base64url')}`;
}

describe('license seeding format (#523 ceremony pinning)', () => {
  it('accepts BOTH documented paste forms of the public key', () => {
    const token = issueToken();
    expect(verifyLicense(PUBLIC_MULTILINE, token, { now: new Date('2027-01-15T12:00:00') }).ok).toBe(true);
    expect(verifyLicense(PUBLIC_JOINED, token, { now: new Date('2027-01-15T12:00:00') }).ok).toBe(true);
  });

  it('activates a portable tester key (machine "any") with NO machine hash', () => {
    const token = issueToken();
    const res = verifyLicense(PUBLIC_MULTILINE, token, { now: new Date('2027-01-15T12:00:00') });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.license.machine).toBe('any');
      expect(res.license.licenseId).toBe('JL-TESTER-001');
      expect(res.license.expires).toBe('2027-03-31');
      expect(res.license.features).toEqual(['apply-automation']);
    }
  });

  it('prints the two-part base64url token shape the owner copies to testers', () => {
    const token = issueToken();
    const parts = token.split('.');
    expect(parts).toHaveLength(2);
    for (const p of parts) {
      expect(p.length).toBeGreaterThan(0);
      expect(Buffer.from(p, 'base64url').toString('base64url')).toBe(p);
    }
  });

  it('rejects a tester key signed by a different (stale ceremony) key', () => {
    const other = generateKeyPairSync('ed25519');
    const token = issueToken({}, other.privateKey);
    expect(
      verifyLicense(PUBLIC_MULTILINE, token, { now: new Date('2027-01-15T12:00:00') })
    ).toMatchObject({ ok: false, error: 'signature' });
  });
});