# RUNBOOK — The License Key Ceremony (jobly v1.0 licensing)

*Runbook date: 2026-12-28. Implements the key ceremony of
`docs/DESIGN-auth-and-licensing.md` (§2b, §4.1, §4.5 step 5) using
`scripts/license-gen.ts` — the offline, zero-dependency CLI. Every command in
this runbook was verified by execution on Windows 11 / Node 26; sample values
below are TEST material and your values will differ.*

---

## 0. The model, and what you need before starting

**The model in one paragraph.** You (the owner) sign licenses offline with an
**Ed25519 private key** that never leaves your possession. The app embeds only
the **public key** and validates each license locally — no server, no backend.
A license is a compact two-part token, `base64url(payload).base64url(signature)`;
the customer pastes it into **Settings → Billing → Activate**. Losing the
private key loses the ability to issue — and every previously issued license
becomes unverifiable if you ever switch keypairs — so the ceremony is once,
careful, and offline.

**The pieces (the file map):**

| piece | file | role |
|---|---|---|
| The generator (dev-only CLI) | `scripts/license-gen.ts` | Mints the keypair; signs license tokens. Node's built-in crypto only. |
| The embedded public key | `src/main/license-public-key.ts` | The one file you edit in STEP 2. Empty placeholder until the ceremony. |
| The verification core | `src/main/license.ts` | `verifyLicense(...)` — signature, product, machine, expiry. Zero network. |
| The persistence | `src/main/license-store.ts` | The activated token, safeStorage-encrypted at rest (`license-token.json`). |
| The activation UI | `src/renderer/SettingsModal.tsx` (Billing tab) | Paste → Activate → the status readout. |

**Before you start:**

- A checkout of this repository (the CLI lives at `scripts/license-gen.ts`) and
  a terminal **open at the repo root**. All commands below run from there.
- **Node 22.6 or newer** (the version that ships `--experimental-strip-types`;
  verified on Node 26). Check with `node --version`.
- An **offline key folder** for the private key: a USB drive
  (e.g. `E:\jobly-keys\`) and/or a password-manager secure note. Decide where
  the private half lives BEFORE generating — do not improvise afterward.
- Roughly 15 minutes. **No network needed** — the ceremony is offline by design;
  the only online steps later are the ordinary git push and license delivery.

**The rules (read once, obey always):**

- The **private key never** goes into the repository, a pull request, a test
  file, an issue, a screenshot, or any cloud-synced folder. The public key is
  safe to commit — it is designed to be embedded in a shipped app.
- The CLI prints **both halves to the same terminal**. Copy them apart
  immediately (private → key folder, public → the paste buffer), then clear the
  scrollback (`cls` in PowerShell) before doing anything else.
- Every `--generate-keypair` run mints a **brand-new pair**. Run it once; if
  you re-run it after issuing licenses, the old licenses die (see STEP 1).

---

## STEP 1 — Generate the keypair (once, offline)

Run, from the repo root:

```powershell
node --experimental-strip-types scripts/license-gen.ts --generate-keypair
```

It prints four sections — the sample below shows the FORMAT with TEST-material
placeholders (your values will differ):

```
# Ed25519 license keypair — the PRIVATE half never leaves this machine.
# PUBLIC (paste into src/main/license-public-key.ts and commit):
-----BEGIN PUBLIC KEY-----
<base64 body — the PUBLIC half>
-----END PUBLIC KEY-----
# PRIVATE (password manager / offline file — NEVER in the repo):
-----BEGIN PRIVATE KEY-----
<base64 body — the PRIVATE half>
-----END PRIVATE KEY-----
```

**Where each half goes:**

- **The PRIVATE half** (`BEGIN PRIVATE KEY` block) → your offline key folder:
  the password-manager secure note is the primary copy (survives disk death,
  searchable); an encrypted copy on the USB drive is the backup. Name it
  consistently — e.g. `jobly-license-private-key` — and record the date. If you
  save it as a file for STEP 3, save it as plain text (UTF-8/ASCII), e.g.
  `E:\jobly-keys\jobly-license-private.pem`, containing ONLY the PEM block.
- **The PUBLIC half** (`BEGIN PUBLIC KEY` block) → you'll paste it into the app
  in STEP 2. It is not secret; committing it is the plan.

Then **clear the terminal** (`cls`) so the printed private key doesn't linger
in scrollback.

**Verify the pair matches.** Save the following as `check-keypair.ts` in a
scratch folder (NOT inside the repository — it's a one-off tool; the folder you
keep it in should be the same offline key folder or anywhere outside the repo):

```ts
// check-keypair.ts — the key ceremony's pair-match check (STEP 1).
// Run:  node --experimental-strip-types check-keypair.ts <public.pem> <private.pem>
// Prints KEYPAIR MATCH and exits 0 when the two halves are one Ed25519 pair.
import { readFileSync } from 'node:fs';
import { sign, verify } from 'node:crypto';

const [pubPath, privPath] = process.argv.slice(2);
if (!pubPath || !privPath) {
  console.error('usage: node --experimental-strip-types check-keypair.ts <public.pem> <private.pem>');
  process.exit(1);
}
const pub = readFileSync(pubPath, 'utf8').trim();
const priv = readFileSync(privPath, 'utf8').trim();
const canary = Buffer.from('jobly-license-canary', 'utf8');
const signature = sign(null, canary, priv);
const ok = verify(null, canary, pub, signature);
if (ok) {
  console.log('KEYPAIR MATCH — the public key verifies what the private key signs.');
} else {
  console.error('KEYPAIR MISMATCH — these two halves are not one pair. Redo STEP 1.');
}
process.exit(ok ? 0 : 1);
```

Run it against your two saved halves (e.g. you saved `public.pem` and
`private.pem` in the key folder):

```powershell
node --experimental-strip-types check-keypair.ts E:\jobly-keys\public.pem E:\jobly-keys\private.pem
```

Expected: **`KEYPAIR MATCH — the public key verifies what the private key
signs.`** and a green exit. (Verified: a mismatched pair prints
`KEYPAIR MISMATCH — these two halves are not one pair. Redo STEP 1.` and exits
non-zero — if you ever see that, the halves got crossed; regenerate from
scratch before going further.)

**Never re-run `--generate-keypair` after issuing licenses** — a new pair
invalidates every license signed by the old private key, and there is no
revocation list to soften that (see the ops notes at the end).

---

## STEP 2 — Bundle the public key into the app

Open `src/main/license-public-key.ts` and replace the empty placeholder with
your public half. The easiest correct form is a template literal with the PEM
pasted verbatim (multi-line):

```ts
/** Ed25519 public key PEM. Set once by the owner's key ceremony
 *  (docs/LICENSE-CEREMONY.md). The private key never touches this repository. */
export const JOBLY_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
<your public-key base64 body — three lines exactly as generated>
-----END PUBLIC KEY-----`;
```

A single-line, `\n`-joined string is equally valid if you prefer it:

```ts
export const JOBLY_LICENSE_PUBLIC_KEY =
  '-----BEGIN PUBLIC KEY-----\n<line 1>\n<line 2>\n<line 3>\n-----END PUBLIC KEY-----';
```

(Both forms were verified against the real verifier — `verifyLicense` accepts
either. Do NOT strip the `-----BEGIN/-----END` armor lines; they are part of
the PEM.)

**Rebuild** so the key rides into the bundle (electron-vite copies
`src/main` → `out/main`; the running app reads the bundled copy, not the
source):

```powershell
npm run build        # the production bundle in out\
npm run dev          # or: a dev run for local testing
npm run dist         # or: the signed installer for release
```

**How you know STEP 2 took:** before it, the Billing tab shows
*“Activation is unavailable in this build (license public key not
configured).”* — that line disappearing is the observable. After the rebuild,
the input and **Activate** button go live.

Commit and push the public key change (it is public by design — this is the
commit that turns licensing on in the build). The private key commit that does
NOT happen: there is no such commit, ever.

---

## STEP 3 — Issue a license

**Give the CLI your private key via the environment variable** (PowerShell,
from the repo root — `Get-Content -Raw` keeps the PEM's newlines intact):

```powershell
$env:JOBLY_LICENSE_PRIVATE_KEY = (Get-Content E:\jobly-keys\jobly-license-private.pem -Raw)
```

(The CLI also accepts `--private-key-file <path>`, but under the
`--experimental-strip-types` runner that path currently fails with
`license-gen: cannot read --private-key-file: require is not defined` — use the
environment variable until that flag is fixed.)

Then issue (one line):

```powershell
node --experimental-strip-types scripts/license-gen.ts --licensee "Ada Lovelace <ada@example.com>" --expires 2027-12-31 --license-id JL-0001
```

**Each parameter:**

| flag | meaning | default if omitted |
|---|---|---|
| `--licensee "Name <email>"` | The customer identity written into the license and displayed in their Billing tab. Quote it — the `< >` are shell operators otherwise. | (required — this flag triggers issuance) |
| `--expires YYYY-MM-DD` | The last day the license is valid (inclusive through the END of that day, the customer's local clock). | `never` |
| `--expires never` / `perpetual` | Either word issues a perpetual license (`expires: null`). Both accepted; identical. | — |
| `--machine <sha256-hex>` | Bind to ONE machine: the 64-hex-char sha256 of the customer's per-install machine id. See the binding note below. | `any` (unbound — works on any machine) |
| `--license-id JL-0001` | Your own order/reference number, shown in the app. | auto: `JL-` + 8 random hex chars |
| `--applications <n>` | Issue #560: the applications allowance — the key covers N completed applications, then the app refuses with a refill message (the chip in the composer and Settings → Billing show the count). Emits a `jobly-license-v2` payload. | omitted → `jobly-license-v1` = **unlimited** |

**The quota rule (issue #560):** a key WITHOUT the allowance field (v1) is
UNLIMITED — that is the documented testing semantics, which is why the
existing tester key JL-TESTER-001 keeps working unchanged. New keys can carry
a quota by passing `--applications` (must be a non-negative integer; `0`
issues an exhausted-at-issue key). The pricing model decides the real numbers
later; for testing, issue generous quotas (e.g. `--applications 100`) or omit
the flag entirely.

Two things the CLI does **not** take flags for: the **product** is always
`jobly`, and the **features** are always `["apply-automation"]` — the license
gates the apply automation (the scheduler-entry gate), which is exactly the
v1.0 entitlement set. `issued` is stamped with today's date (UTC) automatically.

**What the output looks like** — one long line, the license token (TEST sample,
truncated — yours is a full line; copy it whole):

```
eyJzY2hlbWEiOiJqb2JseS1saWNlbnNlLXYxIiwibGljZW5zZWUiOiJURVNUIExpY2Vuc3NlZSA8...<more>.rFZoZc5XRNR9vq7tcGy_...<rest>
```

The first part decodes (base64url) to the payload — the anatomy, for when you
eyeball one:

```json
{
  "schema": "jobly-license-v1",
  "licensee": "Ada Lovelace <ada@example.com>",
  "product": "jobly",
  "machine": "any",
  "issued": "2026-12-28",
  "expires": null,
  "features": ["apply-automation"],
  "licenseId": "JL-0001"
}
```

The second part is the Ed25519 signature over those exact bytes. There is no
secret in the token — it's a signed public statement.

**Copy the token from the terminal, not from a redirect.** PowerShell 5.1's
`>` writes UTF-16LE files; a redirected token is fine for Notepad but will
confuse anything that reads it as UTF-8. Select → copy → paste into the email
to the customer. **Delivery is email/manual** (v1.0 has no backend by design).

**The machine binding — what's true in v1.0.** An unbound license (`machine:
"any"`, the default) is the practical v1.0 path. A **bound** license
(`--machine <64-hex>`) refuses to activate on any machine whose hash doesn't
match — that's the point — but today **no UI surfaces the customer's machine
id or its hash** (`license:status` exposes only a `machineBound` boolean, not
the hash; the one place the CLI's own header comment claims otherwise, believe
this runbook). Practical guidance:

- Issue **unbound** licenses unless you have already arranged a way for that
  customer to report their machine id (it's the `machineId` preference in their
  `settings.db` — a support-engineering ask, not a copy-paste ask).
- When you DO have the raw id, convert it to the hash form the flag wants:

  ```powershell
  node --experimental-strip-types scripts/license-gen.ts --machine-hash-of <the customer's machine id>
  ```

  prints the sha256 hex → pass it as `--machine`. (Verified: bound tokens
  activate only on the matching machine; anywhere else the Billing tab reports
  *“license is bound to another machine.”*)

**Re-issues and corrections:** the store holds one token per install — the
last activation wins. To fix a typo or extend a renewal, issue a fresh token
(reuse the same `--license-id` for your own bookkeeping) and have the customer
re-paste it; no revocation exists, so the old token keeps working until it
expires (or forever, if perpetual — this is the honest cost of no backend).

---

## STEP 4 — Verify: confirm a license validates

The verification path IS the customer path — same code, same screen:

1. On a build that includes the public key (STEP 2 done + rebuilt), open
   **Settings → Billing**.
2. Paste the token into **License key** → click **Activate**.
3. Expected: the message **“License activated.”** and the status block:

   ```
   Licensed to  Ada Lovelace <ada@example.com>  (JL-0001)
   Expires 2027-12-31        ← or: Perpetual license
                             ← plus “ · bound to this machine” when --machine was used
   ```

4. Check the three fields against what you issued: **licensee**, **license
   id**, **expiry line**. Deactivate → re-activate once to confirm the
   round-trip (Deactivate clears the encrypted store;
   `license-token.json` under the app's user-data folder).
5. Deliver the token to the customer and have them do the same paste on THEIR
   machine. That's the whole distribution channel.

**Verifying a machine-bound token:** it only activates on the machine whose
hash you baked in — on your own machine you'll see
*“license is bound to another machine”*, which is CORRECT, not a defect.
Verify unbound tokens on your machine; verify bound tokens on the target (or
trust STEP 1's pair-match plus the issuance run, which is the same signature
check the app performs).

**About the gate:** activation works whether or not the apply-automation gate
is on. The gate itself (`licenseGateEnabled` preference, default OFF — the
merge ships inert) is your separate flag flip from the design's §4.5 step 6;
the Billing tab shows *“Apply automation requires a valid license (or an
active trial).”* once it's on.

---

## STEP 5 — Issue the testers' portable keys (issue #523, the live gate)

Since #523 the gate is LIVE in released builds: the app opens on a
**first-run activation screen** ("Enter your license key") and only a valid
license unlocks it. Dev sessions (`npm run dev`, i.e. `VITE_DEV_SERVER_URL`)
and the `JOBLY_BYPASS_LICENSE_GATE=1` escape never see the gate — QA and
development stay unlocked by design.

The tester flow uses the SAME ceremony as STEP 3 with one profile: **portable,
unbound, expiring** keys.

```powershell
$env:JOBLY_LICENSE_PRIVATE_KEY = (Get-Content E:\jobly-keys\jobly-license-private.pem -Raw)
node --experimental-strip-types scripts/license-gen.ts --licensee "Jobly Tester (test cohort)" --expires 2027-03-31 --license-id JL-TESTER-001
```

- Omit `--machine` → `machine: "any"` → the key activates on ANY tester
  install (portable — the whole point for a test cohort; tests/license-seeding.test.ts
  pins this).
- Set `--expires` to the end of the testing window (the expiry is inclusive
  through that day). After expiry the app locks again on next launch; issue a
  renewal token and have the tester re-paste.
- One `--license-id` per tester (or per cohort — your bookkeeping).

**Where things go (and never go):**

| material | goes | never goes |
|---|---|---|
| The PRIVATE half | your offline key folder | the repo, a PR, chat, a report |
| The PUBLIC half | `src/main/license-public-key.ts` (STEP 2) + rebuild | — (public by design) |
| The tester TOKEN | email/DM to the tester | the repo, the PR, any file |

Before the public key is bundled (STEP 2 not done or not rebuilt), the
activation screen shows **"Activation is unavailable in this build (license
key ceremony pending)"** — a clean locked state; testers can still be unlocked
the moment you bundle the public key and ship the build.

A tester pastes the token into the activation screen at launch (or later via
Settings → Billing — both use the same `license:activate` verification and the
same safeStorage-encrypted store). Wrong key → a clear error, still locked;
correct key → the full app unlocks in place, and it stays unlocked across
restarts until Deactivate or expiry.

---

## Troubleshooting — the verified failure modes

| you see | what it means | fix |
|---|---|---|
| `license-gen: no private key — set JOBLY_LICENSE_PRIVATE_KEY (PEM) or pass --private-key-file <path>` | The env var isn't set in THIS terminal (env vars die with the window). | Re-run the `$env:JOBLY_LICENSE_PRIVATE_KEY = (Get-Content ... -Raw)` line, then the issue command. |
| `license-gen: cannot read --private-key-file: require is not defined` | The `--private-key-file` flag is broken under the strip-types runner (an ESM/`require` bug in the script). | Use the environment variable. (Candidate one-line fix for a later PR: import from `node:fs` instead of `require`.) |
| `license-gen: --machine must be a 64-char sha256 hex (see --machine-hash-of) or "any"` | The `--machine` value isn't the 64-hex hash form. | Re-derive with `--machine-hash-of <raw id>`, or omit the flag for an unbound license. |
| `license-gen: --expires must be YYYY-MM-DD or "never"` | The expiry isn't a date or the alias words. | `--expires 2027-12-31`, `never`, or `perpetual`. |
| Billing tab: *“Activation is unavailable in this build (license public key not configured).”* | The build predates STEP 2 (or the rebuild didn't happen). | Paste the public key into `src/main/license-public-key.ts`, `npm run build`, relaunch. |
| Billing tab: *“license signature verification failed.”* | The token doesn't match the bundled public key — usually a stray `--generate-keypair` re-run, or a token from an older keypair. | Re-check the pair (`check-keypair.ts`), make sure the committed public key is the matching half, rebuild, re-issue. |
| Billing tab: *“license is bound to another machine.”* | A `--machine`-bound token on a machine whose hash doesn't match. | Expected off-target. On the target machine it activates; otherwise re-issue unbound. |
| Billing tab: *“license expired on YYYY-MM-DD.”* | Past the expiry day (the expiry is inclusive through that whole day, local clock). | Issue a renewal and have them re-paste. |
| Billing tab: *“unsupported license schema: …”* | The token wasn't produced by this generator version. | Re-issue with the current CLI. |
| `KEYPAIR MISMATCH` from `check-keypair.ts` | The two saved halves aren't one pair (a copy-paste cross or an old half). | Regenerate — BEFORE issuing anything. If licenses were already issued on the old pair, see the ops note below. |

---

## The ops notes (read once a year)

- **The private key is the business.** It's not in any repo, backup, or CI
  system — it exists ONLY in your key folder. Losing it means: generate a new
  pair, commit the new public key, rebuild, and re-issue to every customer
  (their old tokens stop verifying the moment the new key ships). There is no
  revocation list and no recovery — treat the USB/password-manager copy
  accordingly.
- **No key material in code, tests, PRs, issues, or screenshots — ever.** The
  generator's output is the ONLY place the private key should ever appear.
- The customer's activated token lives safeStorage-encrypted
  (`license-token.json`); the plaintext is never in `settings.db` and never
  leaves the app. Support questions about "where is my license stored" end
  there.
- The format is deliberately future-proof (the design's §3 upgrade paths): an
  online-activation receipt, an account attachment, and subscription-issued
  tokens can all attach later without re-issuing — `schema` is the version
  field to watch if that day comes.
