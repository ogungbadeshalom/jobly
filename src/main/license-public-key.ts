/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1): the Ed25519 PUBLIC
 * key embedded in the app — the PRIVATE key never touches this repository.
 *
 * THE KEY CEREMONY (the owner's, offline — docs/LICENSE-CEREMONY.md):
 *   1. node --experimental-strip-types scripts/license-gen.ts --generate-keypair
 *   2. Paste the PUBLIC half below (either paste form works — both are pinned
 *      by tests/license-seeding.test.ts): a multi-line template literal with
 *      the PEM verbatim, or a single-line "\n"-joined string.
 *   3. Issue the testers' portable keys with the CLI (--machine "any") and
 *      deliver the TOKENS to testers out-of-band. The tester key value itself
 *      never goes into this repository — only the PUBLIC key does.
 *
 * IF THE PUBLIC KEY WERE EVER EMPTY (issue #523): released builds enforce the
 * launch key gate and the gate screen shows "Activation is unavailable in
 * this build (license key ceremony pending)" — a clean locked state, not a
 * crash. Dev sessions (VITE_DEV_SERVER_URL) and the JOBLY_BYPASS_LICENSE_GATE
 * escape never see the gate at all.
 *
 * The key below was set by the owner's key ceremony on 2026-12-30
 * (docs/LICENSE-CEREMONY.md). The private half lives ONLY in the owner's
 * offline key folder — never in this repository.
 */

/** Ed25519 public key PEM, set by the owner's key ceremony (2026-12-30). */
export const JOBLY_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAZOA+58FDbSEn3EzmLqvCy6ecF0fLeWCbYZgJB4Lk8fM=
-----END PUBLIC KEY-----`;
