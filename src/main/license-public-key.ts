/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1): the Ed25519 PUBLIC
 * key embedded in the app — the PRIVATE key never touches this repository.
 *
 * THE KEY CEREMONY (the owner's, offline): generate the keypair on the
 * owner's machine, e.g.
 *   node --experimental-strip-types scripts/license-gen.ts --generate-keypair
 * then paste the PUBLIC half below (PEM, single line-joined string is fine)
 * and commit. Until then the placeholder is empty and every verification
 * cleanly reports 'no-public-key' — the gate stays inert and the Billing tab
 * shows "activation unavailable".
 */

/** Ed25519 public key PEM. Empty until the owner's key ceremony replaces it. */
export const JOBLY_LICENSE_PUBLIC_KEY = '';
