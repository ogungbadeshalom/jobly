/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md): offline Ed25519-signed
 * license keys validated locally — zero network, zero side effects, fully
 * unit-testable.
 *
 * Token format: `base64url(payloadJSON).base64url(signature)` — the compact
 * two-part form (no header section; the schema version lives in the payload).
 * The signature covers the EXACT payload bytes (Ed25519 via Node's built-in
 * crypto.verify — `null` algorithm for Ed25519).
 *
 * The checks, in order: malformed → schema → signature → product → machine →
 * not-yet-valid → expired. `machine: "any"` marks pre-binding keys (trial/
 * site-agnostic) and skips the machine check. `expires: null` is perpetual.
 * The expiry is inclusive through the end of the expiry day (local clock).
 */

import { timingSafeEqual, verify as cryptoVerify } from 'node:crypto';

export const LICENSE_SCHEMA = 'jobly-license-v1';
/**
 * Issue #560: the quota-era payload schema. A v2 key CARRIES an applications
 * allowance (a non-negative integer); a v1 key has no such field and reads as
 * UNLIMITED (applications: null) — the documented testing semantics that keep
 * existing keys (JL-TESTER-001) working unchanged.
 */
export const LICENSE_SCHEMA_V2 = 'jobly-license-v2';
export const LICENSE_PRODUCT = 'jobly';
/** `machine` payload value that skips the machine binding check. */
export const MACHINE_ANY = 'any';
/** The user-facing refusal line (scheduler gate + run start + UI nudge). */
export const LICENSE_REQUIRED_MESSAGE = 'license required — activate in Settings → Billing';
/** The trial length (the owner's flag decision, §4.3). */
export const TRIAL_DAYS = 14;

export interface LicensePayload {
  schema: string;
  licensee: string;
  product: string;
  /** sha256 hex of the per-install machine id — or "any" for unbound keys. */
  machine: string;
  /** ISO date (YYYY-MM-DD) the license was issued. */
  issued: string;
  /** ISO date the license expires — or null for perpetual. */
  expires: string | null;
  features: string[];
  licenseId: string;
  /**
   * Issue #560: the applications allowance. A non-negative integer on v2
   * keys; null = unlimited (v1 keys, and the documented testing semantics).
   */
  applications: number | null;
}

export type LicenseVerifyError =
  | 'no-public-key'
  | 'malformed'
  | 'schema'
  | 'signature'
  | 'product'
  | 'machine'
  | 'not-yet-valid'
  | 'expired';

export type LicenseVerification =
  | { ok: true; license: LicensePayload }
  | { ok: false; error: LicenseVerifyError; message: string };

export interface VerifyLicenseOptions {
  /** sha256 hex of THIS install's machine id. Required for machine-bound keys. */
  machineIdHash?: string | null;
  /** Verification clock — injected so tests are deterministic. Default now. */
  now?: Date;
}

function b64urlDecode(part: string): Buffer | null {
  try {
    const buf = Buffer.from(part, 'base64url');
    // Node's base64url decode is lenient; verify the round-trip so garbage
    // input (bad alphabet, embedded padding) lands on 'malformed'.
    if (buf.toString('base64url') !== part) return null;
    return buf;
  } catch {
    return null;
  }
}

function isoDayStart(iso: string): number | null {
  const t = Date.parse(`${iso}T00:00:00`);
  return Number.isFinite(t) ? t : null;
}

/** Inclusive end-of-day millisecond for an ISO date (local clock). */
function isoDayEnd(iso: string): number | null {
  const t = Date.parse(`${iso}T23:59:59.999`);
  return Number.isFinite(t) ? t : null;
}

function machineMatches(licensedMachine: string, actualHash: string | null | undefined): boolean {
  if (!actualHash) return false;
  const a = Buffer.from(licensedMachine, 'utf8');
  const b = Buffer.from(actualHash, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function verifyLicense(
  publicKeyPem: string,
  token: string,
  opts: VerifyLicenseOptions = {}
): LicenseVerification {
  const key = String(publicKeyPem ?? '').trim();
  if (!key) {
    return {
      ok: false,
      error: 'no-public-key',
      message: 'license public key not configured (key ceremony pending)'
    };
  }
  const raw = String(token ?? '').trim();
  const parts = raw.split('.');
  if (parts.length !== 2 || parts[0].length === 0 || parts[1].length === 0) {
    return { ok: false, error: 'malformed', message: 'license token is malformed' };
  }
  const payloadBuf = b64urlDecode(parts[0]);
  const sigBuf = b64urlDecode(parts[1]);
  if (!payloadBuf || !sigBuf) {
    return { ok: false, error: 'malformed', message: 'license token is not valid base64url' };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(payloadBuf.toString('utf8'));
  } catch {
    return { ok: false, error: 'malformed', message: 'license payload is not valid JSON' };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'malformed', message: 'license payload is not an object' };
  }
  const lic = payload as Record<string, unknown>;
  if (lic.schema !== LICENSE_SCHEMA && lic.schema !== LICENSE_SCHEMA_V2) {
    return { ok: false, error: 'schema', message: `unsupported license schema: ${String(lic.schema)}` };
  }

  // Ed25519: the algorithm argument is null (the key's own scheme). A bad
  // public-key PEM throws — a configuration problem, not a tampering verdict.
  let signatureOk: boolean;
  try {
    signatureOk = cryptoVerify(null, payloadBuf, key, sigBuf);
  } catch {
    return {
      ok: false,
      error: 'no-public-key',
      message: 'license public key invalid or not configured'
    };
  }
  if (!signatureOk) {
    return { ok: false, error: 'signature', message: 'license signature verification failed' };
  }

  if (lic.product !== LICENSE_PRODUCT) {
    return { ok: false, error: 'product', message: `license is for another product: ${String(lic.product)}` };
  }
  if (typeof lic.machine !== 'string' || typeof lic.licensee !== 'string' || typeof lic.licenseId !== 'string') {
    return { ok: false, error: 'malformed', message: 'license payload is missing required fields' };
  }
  if (lic.machine !== MACHINE_ANY) {
    if (!machineMatches(lic.machine, opts.machineIdHash)) {
      return { ok: false, error: 'machine', message: 'license is bound to another machine' };
    }
  }
  if (typeof lic.issued !== 'string') {
    return { ok: false, error: 'malformed', message: 'license payload is missing the issued date' };
  }
  const issuedStart = isoDayStart(lic.issued);
  if (issuedStart === null) {
    return { ok: false, error: 'malformed', message: 'license issued date is invalid' };
  }
  const now = opts.now ?? new Date();
  if (now.getTime() < issuedStart) {
    return { ok: false, error: 'not-yet-valid', message: `license is not valid until ${lic.issued}` };
  }
  if (lic.expires !== null) {
    if (typeof lic.expires !== 'string') {
      return { ok: false, error: 'malformed', message: 'license expires field is invalid' };
    }
    const expiresEnd = isoDayEnd(lic.expires);
    if (expiresEnd === null) {
      return { ok: false, error: 'malformed', message: 'license expiry date is invalid' };
    }
    if (now.getTime() > expiresEnd) {
      return { ok: false, error: 'expired', message: `license expired on ${lic.expires}` };
    }
  }
  if (!Array.isArray(lic.features)) {
    return { ok: false, error: 'malformed', message: 'license features field is invalid' };
  }
  // Issue #560: the applications allowance. v1 keys have no field → null
  // (unlimited, the documented testing semantics). v2 keys must carry a
  // non-negative integer — anything else is a malformed payload, not a quota.
  const isV2 = lic.schema === LICENSE_SCHEMA_V2;
  let applications: number | null = null;
  if (isV2) {
    if (!Number.isInteger(lic.applications) || (lic.applications as number) < 0) {
      return { ok: false, error: 'malformed', message: 'license applications allowance is missing or invalid' };
    }
    applications = lic.applications as number;
  }

  return {
    ok: true,
    license: {
      schema: isV2 ? LICENSE_SCHEMA_V2 : LICENSE_SCHEMA,
      licensee: lic.licensee,
      product: LICENSE_PRODUCT,
      machine: lic.machine,
      issued: lic.issued,
      expires: lic.expires,
      features: lic.features as string[],
      licenseId: lic.licenseId,
      applications
    }
  };
}
