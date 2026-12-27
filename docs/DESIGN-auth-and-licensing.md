# DESIGN — Auth and Licensing for jobly v1.0

*Design date: 2026-12-28. Owner brief: "we need to work on auth and the licensing." Design only —
the implementation is a separate dispatch after the owner reviews this document. No release
commitments are made here.*

**Constraints honored throughout:** an Electron desktop app on Windows; a solo developer with **no
backend infrastructure today**; the existing architecture respected (sql.js settings store,
safeStorage-encrypted credential files, electron-updater via GitHub Releases, the user-supplied
gateway endpoints); the undici 6.25.0 pin (any new network module rides the existing
`fetch-dispatcher.ts`, never a second HTTP stack).

---

## 0. What the codebase already has (the survey)

| piece | state | relevance |
|---|---|---|
| Accounts/auth | **None.** No login, no tokens, no sessions anywhere in `src/main`. | Auth is greenfield. |
| Licensing | **A UI placeholder only**: the Settings → Billing tab holds a `licenseKey` input and an "Activate (coming soon)" disabled button. No validation, no storage, no backend. | The UX slot for licensing already exists. |
| Secret storage | `safeStorage` (DPAPI on Windows) encrypted-at-rest files — `CaptchaCredentialStore`, `EmailCredentialStore`. The established pattern for anything secret on disk. | The license key (and any machine binding) persists through this pattern. |
| Online infrastructure | **One component touches the network for app-level concerns: the auto-updater** (electron-updater, the GitHub Releases feed, sha512/signature integrity). Everything else the user configures is THEIR OWN endpoint (the LLM/JobPond/memory gateways, the IMAP/SMTP, 2Captcha). | The distribution+update channel already exists without a Jobly backend; licensing can ride the same "no backend" posture for v1.0. |
| Settings/persistence | sql.js `settings.db` (profile, answers, C.Q pairs, email config, preferences), the journal JSONL, the run-outcomes ledger. | Trial/activation state lands in the settings store; the license blob lands in the credential-store pattern. |
| IPC surface | ~70 `ipcMain.handle` channels, all local. | New channels: `license:activate`, `license:status` — small additions. |

---

## 1. AUTH — the four options for a Windows desktop app

### (a) No auth — local-only app

- **UX**: launch → work. No accounts, no passwords, no emails. The user's data (profile, resume,
  answers, learned answers) lives on their machine.
- **Infrastructure**: none.
- **Failure modes**: none from auth. The data-loss risk exists (disk death) — mitigations outside
  auth's scope (the export/import portability already ships for learned answers).
- **Implementation size**: zero (the status quo).
- **The catch**: "no auth" and "no licensing" are independent — a local app can still require a
  license key without any account. The two decisions decouple.

### (b) Offline license keys (no auth, keys only)

- Identical to (a) plus a key entry screen. No identity, no server. Detailed under §2(b).

### (c) Online accounts (email+password / OAuth)

- **UX**: first-launch registration/login (or "Continue with Google"), a password reset flow, a
  session, a logout. Every support request gains an account-recovery dimension.
- **Infrastructure**: a backend is MANDATORY — an auth service (the registration, the login, the
  token/session issuance, the password reset emails), a database of users, TLS, a domain, hosting,
  uptime monitoring. For a solo dev with no infrastructure today this is a SECOND product.
- **Failure modes**: the server outage blocks logins (the cached tokens mitigate), the password
  resets, the account lockouts, the GDPR/data-privacy posture for stored user data, the abuse
  (the disposable accounts, the credential stuffing — the standard web-app security burden).
- **Implementation size**: LARGE — the auth service + the client session management + the
  account-recovery UX + the security hardening. Realistically 2-4 weeks of focused work plus
  permanent operational duty (uptime, security patches).
- **What it buys in v1.0**: cross-device sync (nothing syncs yet), the identity for the seat
  models (§2d), the password-protected data (the data is local — nothing to protect remotely).
  None of these are v1.0 needs.

### (d) Hybrid (local-first with an optional account)

- The app works local-only; an optional account enables sync/backup/licensed-entitlements later.
- **UX**: the best long-term, the most complex to design well (the local-vs-account state
  reconciliation).
- **Infrastructure**: the same backend as (c), just deferred-optional.
- **Implementation size**: (c) PLUS the reconciliation layer — the largest of all.
- **Verdict for v1.0**: the right NORTH STAR, wrong first step. Design the license format so an
  account can ATTACH to it later (§3), build nothing now.

### AUTH recommendation: **(a) no auth for v1.0.** [The reasoning consolidated in §3.]

---

## 2. LICENSING — the four options

### (a) None (free)

- **Enforcement**: none. **Bypass**: trivial (there is nothing to bypass).
- **Infrastructure**: none. **UX friction**: none.
- **The catch**: the owner said "we need... the licensing" — the intent is to charge for v1.0. This
  option exists for completeness.

### (b) Offline license keys — signed, validated locally ← RECOMMENDED

- **The mechanism**: the owner generates license files/keys offline, signed with an **Ed25519
  private key**; the app embeds the PUBLIC key and validates the signature locally. The license
  payload (a compact signed JSON/JWT-like token): the licensee name/email, the product (jobly),
  the version scope, the expiry (perpetual or time-limited), the machine binding (a machine-id
  hash), and the license id. The key entry: the existing Settings → Billing tab (the placeholder
  becomes real).
- **Enforcement level**: the feature gate at the app's capability boundary — v1.0's recommendation:
  the **apply automation** (the agent runs) requires a valid license; the browsing/chat/search
  stay free so the product is tryable. The gate checks at the run start (the scheduler entry), not
  per-field — cheap, robust, and the failure mode is a clean needs-license refusal, never a
  mid-application lockout.
- **Bypass difficulty**: LOW against a determined attacker — any local check is patchable by a
  reverse engineer (this is TRUE OF EVERY OFFLINE SCHEME and must be stated honestly: local
  licensing is a friction-for-honest-users mechanism, not DRM). The mitigations that raise the
  effort without a backend: the signature check inlined in several places, the native modules for
  the hot path, and — the real deterrent — the value of the license (a $x product's crack economics
  rarely attract the effort a AAA game attracts). For v1.0's audience (job seekers), the honest-
  user friction is the effective enforcement.
- **Infrastructure**: NONE. The key generation = a small offline CLI script (the owner's machine,
  the private key never touches a server). The license delivery = email/manual.
- **UX friction**: ONE screen — paste the license key → "Activate" → validated locally → done.
  Offline machines work. No server outages exist. The moves between machines: deactivate-here /
  activate-there, or the owner re-issues (the manual process is fine at v1.0 volumes).
- **Implementation size**: SMALL — the validation module (~150 lines: the Ed25519 verify via
  Node's built-in `crypto`, the payload decode, the expiry/machine checks), the Billing-tab
  wiring (the placeholder becomes real), the persistence (the safeStorage pattern), the scheduler
  gate, the tests. ~3-5 days including tests.

### (c) Online license validation / activation

- **The mechanism**: the key → a server check → the machine binding issued server-side (an
  activation receipt cached locally with a grace period).
- **Enforcement level**: MODERATE — the server controls the activations (the revocation works, the
  seat counts are enforceable, the abuse is visible). Still bypassable locally (the cached
  receipt), but the revocation and the analytics are real.
- **Infrastructure**: a backend MANDATORY — the license service (the activation endpoints, the
  machine registry, the revocation), a database, hosting, uptime. The same solo-dev burden as
  the auth (c).
- **UX friction**: the first activation needs connectivity; the offline grace windows and the
  re-validations add the failure modes (the offline users, the firewalled corporate machines, the
  server outages locking paying customers out — the worst support ticket class).
- **Implementation size**: MEDIUM-LARGE — the service + the client + the grace/offline logic +
  the ops. ~2-3 weeks plus the permanent ops.
- **Verdict**: the v1.1 upgrade — the license FORMAT from (b) is designed to gain an activation
  receipt later without breaking the offline keys.

### (d) Subscription / seat models

- **Enforcement**: the strongest (the server-side entitlements, the periodic validation, the
  per-seat counting) — requires (c) PLUS the subscription billing (Stripe/Paddle/LemonSqueezy —
  each with its own integration, the webhooks, the tax handling).
- **Infrastructure**: the (c) backend PLUS the billing provider integration PLUS the webhook
  handlers PLUS the entitlement state.
- **UX friction**: the recurring-payment friction (the cards, the retries, the dunning emails) —
  the heaviest of all; ALSO the most standard for SaaS-minded customers.
- **Implementation size**: LARGE — realistically a month+ and the permanent ops.
- **Verdict**: the v2 business-model decision, not v1.0. The (b) license format should be chosen
  so a subscription can later ISSUE the same signed licenses (the billing provider's webhook →
  the owner's license generator → the same offline token) — the migration path without rework.

### Licensing recommendation: **(b) offline Ed25519-signed license keys.** [The reasoning in §3.]

---

## 3. THE RECOMMENDATION — one clear architecture

**v1.0 ships: NO AUTH + OFFLINE LICENSE KEYS, signed Ed25519, validated locally, no backend.**

**The reasoning — what v1.0 actually needs:**

1. **The product works without Jobly's servers.** Every network touch today is the USER'S OWN
   infrastructure (their gateways, their IMAP, their 2Captcha). Adding a Jobly backend for
   auth/licensing makes the vendor a new single point of failure for a product whose entire
   design philosophy is local-first. v1.0 should not introduce an outage class it cannot staff
   (a solo dev gets paged for the auth server outages).
2. **The release-prep effort budget is finite.** The auth (c) and the online licensing (c) are
   each weeks of work plus permanent operational duty. The offline licensing (b) is days. The
   difference is the difference between shipping v1.0 this quarter and not.
3. **The licensing goal at v1.0 is monetization-with-friction, not DRM.** Honest users paste a
   key and never think about it again. Dishonest users can crack any local scheme — the honest
   statement of this limit belongs in the design (§2b), and it does NOT change the
   recommendation: the alternative that raises the bar (online activation) buys the bar with a
   backend the project cannot operate yet.
4. **The upgrade paths stay open by construction:**
   - The license token format (the signed JSON with a `schema` field) gains an activation
     receipt later → the online activation (§2c) without changing the validation module's shape.
   - An account, when it arrives, ATTACHES to a license (the license carries the licensee
     identity) → the hybrid auth (§1d) without a migration.
   - A subscription billing provider, when chosen, ISSUES the same signed licenses from its
     webhook → the seat model (§2d) with the licensing module unchanged.
5. **The Billing tab already promises this UX.** The placeholder ("Activate (coming soon)")
   becomes real with the same screen the users already expect.

**What can wait (explicitly deferred):** accounts, cross-device sync, online activation, seat
counting, subscription billing, revocation. Each has a defined attach point in the upgrade-path
list above.

---

## 4. THE IMPLEMENTATION PLAN

### 4.1 The components

| component | file | role |
|---|---|---|
| The validation module | `src/main/license.ts` (NEW) | The pure core: `verifyLicense(pubicKey, token) → {ok, license \| error}` — the Ed25519 verify (Node's built-in `crypto.verify`), the payload decode (the base64url JSON), the checks: the signature, the product field, the expiry, the machine binding, the schema version. ZERO network, ZERO side effects — fully unit-testable. |
| The machine identity | `src/main/machine-id.ts` (NEW) | A stable per-install id: a random UUID generated at first run, persisted in the settings store, hashed (SHA-256) into the license payload's `machine` field. (NOT a hardware fingerprint — the reinstall/regeneration path stays easy for support.) |
| The persistence | `src/main/license-store.ts` (NEW) | The same safeStorage pattern as `CaptchaCredentialStore`: the license token persisted encrypted-at-rest; the plaintext never in settings.db. |
| The scheduler gate | `src/main/apply-scheduler.ts` / the agent's run entry | The run-start check: the license valid → proceed; invalid/expired/missing → the clean refusal (the row-level reason "license required — activate in Settings → Billing" + the UI nudge). The gate sits at the SCHEDULER entry so a queued batch refuses atomically, never mid-application. |
| The activation UI | `src/renderer/SettingsModal.tsx` (the Billing tab) | The placeholder becomes real: the key input → the `license:activate` IPC → the local verify → the status display (the licensee, the expiry, the machine) + the deactivation. The trial state (§4.3) shows here too. |
| The IPC | `src/main/index.ts` | `license:status` (the renderer's readout), `license:activate` (the key → verify → persist), `license:deactivate`. |
| The key generation (the owner's tooling) | `scripts/license-gen.ts` (NEW, dev-only) | The offline CLI: the licensee name/email + the expiry + the machine hash (optional) → the signed token. The private key from an env var / a local file, NEVER in the repo. |
| The public key | Bundled (`src/main/license-public-key.ts` or an asset) | The Ed25519 PUBLIC key embedded in the app — the private key stays with the owner. |

### 4.2 The license token format

```json
{
  "schema": "jobly-license-v1",
  "licensee": "Ada Lovelace <ada@example.com>",
  "product": "jobly",
  "machine": "<sha256 of the per-install machine id> | \"any\" for the pre-binding trial keys",
  "issued": "2026-12-28",
  "expires": "2027-12-28 | null (perpetual)",
  "features": ["apply-automation"],
  "licenseId": "JL-0001"
}
```
Signed over the exact JSON bytes (Ed25519) → the token = `base64url(payload).base64url(signature)`
(the compact two-part form — no header section needed; `schema` lives in the payload).

### 4.3 The trial (the owner decision flag)

RECOMMENDED: a first-run **14-day trial** covering the full apply automation — the trial state =
the first-run timestamp in the settings store (no server, no abuse control beyond the reinstall
friction — the honest same-limit statement as §2b). The alternative: no trial (the free tier =
the browse/chat/search only). The doc flags this as THE owner decision before implementation;
everything else stands either way.

### 4.4 The test plan

| suite | covers |
|---|---|
| `license.test.ts` | The verify happy path; the tampered payload (the signature fails); the wrong product; the expired; the not-yet-valid; the wrong machine; the schema mismatch; the malformed tokens (the truncation, the bad base64); the perpetual licenses; the future-dated issue. |
| `license-store.test.ts` | The persist/reload round-trip through safeStorage; the corrupt file → the clean "not activated" state; the deactivate clears. |
| `machine-id.test.ts` | Stable across reads; regenerates only when absent; the hash format. |
| `license-gate.test.ts` (the agent-level) | The run with a valid license proceeds end-to-end (the existing fixtures); the run without → the rows refuse with the license reason BEFORE any browser launch; the expiry mid-queue → the NEXT run refuses, the in-flight row completes (the gate at the scheduler entry, never mid-application). |
| The Billing tab render test | The activation happy path; the invalid key error display; the status readout (the licensee/expiry); the trial countdown. |

### 4.5 The rollout sequence

1. **The validation core** (`license.ts` + the tests) — no wiring, no UI. The pure module lands first.
2. **The machine identity + the store** (`machine-id.ts`, `license-store.ts` + the tests).
3. **The gate** (the scheduler entry + the agent test) — the refusal path only; the app stays
   un-gated until the owner flips the flag (the gate behind a settings preference, default off,
   so the merge lands inert).
4. **The Billing tab + the IPC** (the activation UI + the status).
5. **The key-gen CLI** (`scripts/license-gen.ts`) + the owner's key ceremony (the private key
   generated locally, the public key committed).
6. **The flag flip** (the owner's call, after the UI review): the gate on, the trial mode chosen.
7. **v1.1+ (deferred)**: the online activation receipt, the account attachment, the subscription
   issuance — each an attach point per §3.

### 4.6 The constraints check

- **No backend** ✓ — nothing in the plan runs a server; the only network act is the existing updater.
- **The undici pin** ✓ — the license module performs ZERO network I/O (the offline verify); the
  future online activation (v1.1) rides `fetch-dispatcher.ts`.
- **The existing architecture** ✓ — the safeStorage pattern for the persistence, the sql.js for the
  trial state, the IPC conventions, the Billing tab slot, the settings-preference flag for the gate.
- **No release commitments** ✓ — the design only; the gate ships inert (the flag off) so the merge
  changes nothing observable until the owner flips it.

---

## 5. THE SUMMARY TABLE

| question | answer |
|---|---|
| Auth for v1.0? | None. Local-only. Accounts are a v1.1+ hybrid attach point. |
| Licensing for v1.0? | Offline Ed25519-signed keys, validated locally, machine-bound, no backend. |
| What's gated? | The apply automation (recommended); the gate at the scheduler entry; behind a flag until the owner flips it. |
| Trial? | RECOMMENDED 14-day first-run trial — the owner's flag decision. |
| Backend? | None. The key generation is an offline CLI; the distribution is email/manual. |
| The bypass honesty | Local licensing = the friction for honest users, not DRM; the upgrade path to the online activation is designed in. |
| The implementation size | ~3-5 days: the validation module + the store + the gate + the Billing tab + the key-gen CLI, all test-first. |
