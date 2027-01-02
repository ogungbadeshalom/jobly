/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1, dev-only): the
 * OFFLINE key ceremony + license generator for the owner. Zero dependencies
 * (node:crypto only) — run with:
 *
 *   node --experimental-strip-types scripts/license-gen.ts <command> [flags]
 *
 * THE KEY CEREMONY (once, offline, the private key NEVER touches a server
 * or this repository):
 *   1. node --experimental-strip-types scripts/license-gen.ts --generate-keypair
 *      → prints the Ed25519 keypair. Store the PRIVATE half in a password
 *      manager / an offline file; paste the PUBLIC half into
 *      src/main/license-public-key.ts (JOBLY_LICENSE_PUBLIC_KEY) and commit.
 *   2. To issue a license:
 *      JOBLY_LICENSE_PRIVATE_KEY=<pem> node --experimental-strip-types \
 *        scripts/license-gen.ts issue \
 *        --licensee "Ada Lovelace <ada@example.com>" \
 *        --expires 2027-12-28            # or --expires never (perpetual)
 *        [--machine <sha256-hex>]        # omit for an "any"-machine (trial) key
 *        [--license-id JL-0001]
 *      → prints the token to paste into Settings → Billing.
 *
 * The machine hash for a binding: the customer's Settings → Billing shows the
 * machine id hash (license:status exposes it via the store when bound) — or
 * the owner derives it from the customer's reported hash. No key material
 * from this tool ever belongs in code, tests, or pull requests.
 */

import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

const SCHEMA = 'jobly-license-v1';
/** Issue #560: the quota-era schema — emitted when --applications is passed. */
const SCHEMA_V2 = 'jobly-license-v2';
const PRODUCT = 'jobly';

function fail(message: string): never {
  console.error(`license-gen: ${message}`);
  process.exit(1);
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--generate-keypair') {
      out['generate-keypair'] = '1';
      continue;
    }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '1';
      out[key] = value;
    }
  }
  return out;
}

function loadPrivateKey(args: Record<string, string>): string {
  const fromFile = args['private-key-file'];
  const fromEnv = process.env.JOBLY_LICENSE_PRIVATE_KEY;
  const pem = (fromFile ? readFileSyncLocal(fromFile) : fromEnv) ?? '';
  if (!pem.trim()) {
    fail('no private key — set JOBLY_LICENSE_PRIVATE_KEY (PEM) or pass --private-key-file <path>');
  }
  return pem;
}

function readFileSyncLocal(path: string): string {
  try {
    // Lazy require keeps the strip-types path happy without imports gymnastics.
    return require('node:fs').readFileSync(path, 'utf8') as string;
  } catch (err) {
    fail(`cannot read --private-key-file: ${String((err as Error).message)}`);
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));

  if (args['generate-keypair']) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
    const priv = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().trim();
    console.log('# Ed25519 license keypair — the PRIVATE half never leaves this machine.');
    console.log('# PUBLIC (paste into src/main/license-public-key.ts and commit):');
    console.log(pub);
    console.log('# PRIVATE (password manager / offline file — NEVER in the repo):');
    console.log(priv);
    return;
  }

  if (args['machine-hash-of']) {
    // Convenience for binding: hash a customer-reported machine id.
    console.log(createHash('sha256').update(args['machine-hash-of'], 'utf8').digest('hex'));
    return;
  }

  if (args.licensee) {
    const licensee = args.licensee;
    const pem = loadPrivateKey(args);
    const machine = (args.machine ?? 'any').trim() || 'any';
    if (machine !== 'any' && !/^[0-9a-f]{64}$/.test(machine)) {
      fail('--machine must be a 64-char sha256 hex (see --machine-hash-of) or "any"');
    }
    const expiresRaw = (args.expires ?? 'never').trim().toLowerCase();
    const expires = expiresRaw === 'never' || expiresRaw === 'perpetual' ? null : expiresRaw;
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) {
      fail('--expires must be YYYY-MM-DD or "never"');
    }
    const issued = new Date().toISOString().slice(0, 10);
    // Issue #560: --applications <n> issues a v2 (quota) key. Omitted → the
    // v1 payload, unchanged: no allowance field = unlimited (testing keys).
    let applications: number | undefined;
    if (args.applications !== undefined) {
      const n = Number(args.applications);
      if (!Number.isInteger(n) || n < 0) {
        fail('--applications must be a non-negative integer (e.g. --applications 100)');
      }
      applications = n;
    }
    const payload = {
      schema: applications === undefined ? SCHEMA : SCHEMA_V2,
      licensee,
      product: PRODUCT,
      machine,
      issued,
      expires,
      features: ['apply-automation'],
      licenseId: args['license-id'] ?? `JL-${randomUUID().slice(0, 8)}`,
      ...(applications === undefined ? {} : { applications })
    };
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    const signature = sign(null, bytes, pem);
    console.log(`${bytes.toString('base64url')}.${signature.toString('base64url')}`);
    return;
  }

  console.log('usage:');
  console.log('  --generate-keypair                       once, offline: mint the Ed25519 keypair');
  console.log('  --licensee "Name <email>" [--expires YYYY-MM-DD|never]');
  console.log('       [--machine <sha256-hex|any>] [--license-id JL-0001]');
  console.log('       [--applications <n>]                    quota: N applications (v2 key; omit = unlimited v1)');
  console.log('       (private key via JOBLY_LICENSE_PRIVATE_KEY or --private-key-file)');
  console.log('  --machine-hash-of <machine-id>           hash a customer machine id for binding');
}

main();
