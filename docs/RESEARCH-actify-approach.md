# RESEARCH — the Actify AI approach (the owner's extracted build)

> **Superseded on the method question (2026-12-29):** the string tables this pass could not
> decode were decoded statically in the follow-up — see
> `docs/RESEARCH-actify-form-fill-method.md`. The method **was** recoverable: a bundled Python
> nodriver agent driving the user's real Chrome. This doc's console-architecture findings
> (§3.1–3.3) stand; its "no form-filling implementation / unrecoverable" headline does not.

*Research date: 2026-12-28. Materials: `C:\Users\NEW USER\Desktop\REA ACTIFY\` —
`actify-extracted/` (the Electron build: `dist/`, `dist-electron/`, `node_modules/`,
`package.json`), `rea/` (the REA analysis tooling), `actify-evidence.json` (EMPTY — 0 bytes),
`actify-rea-stderr.log` (the REA run's UTF-16 stderr — the analysis reached "processing 21297
selected application files" and stopped; no result output landed in the folder). READ-ONLY pass
via file tools (Grep/Read); nothing executed.*

**The headline finding, stated first:** the extracted materials do **not** contain a
form-filling implementation. The automation core is obfuscated beyond string-grep, the node
modules contain no browser-automation library, and the readable surfaces describe an
**outreach-console** architecture (SSE job events + mail/OTP tooling), not an ATS form-filling
engine. There is no radio/checkbox/select method to mine from this build. What the materials DO
reveal — the console architecture, the event-bus design, and the device OTP scrapers — is
documented below with the adoptable patterns for jobly.

---

## 1. What Actify is (the build inventory)

`actify-extracted/package.json`: **actify 2.1.75**, an Electron app. The renderer deps: Radix UI
across the board (checkbox, select, dialog, switch — the same Radix components jobly's ladder
fights), Firebase, gRPC/protobuf, visx. `dist-electron/` = 90 modules, **all obfuscated** with
the javascript-obfuscator string-table cipher (the single-line `_0x…(0x…)` pattern; the string
tables are base64+percent-decoded via the in-file decoder — e.g. `eventRingBuffer.js`'s
`_0x4be4['tqoVvq']` = atob → decodeURIComponent).

Module inventory (the readable names): `automation-manager.js`, `automation-run-mode.js`,
`automation-state.js`, `automation-stdout-handler.js`, `automation-finalReason.js`,
`automation-env-filter.js`, `job-answers-store.js`, `run-outcomes-store.js`,
`company-applications-store.js`, `failed-jobs-store.js`, `supported-boards.js`,
`extension-listener.js`, `browser-lock-state.js`, `chrome-profile-lock.js`, `browser-reaper.js`,
`browser-profile-parser.js`, `mailbox-manager.js`, `mail-sender.js`, `mail-batch.js`,
`apple-device-otp-scraper.js`, `imessage-otp-scraper.js`, `sse/` (the event bus),
`security/`, `screen-capture.js`, `device-identity.js`, `single-instance`-style guards.

The `node_modules/` (366 packages): **no Playwright, no Puppeteer, no CDP client, no
browser-automation library** — the only automation-adjacent dependency is `bytenode` (the V8
bytecode compiler, i.e. part of their own protection). This is the decisive negative: the
Electron app cannot be driving external sites through a shipped browser-automation stack.

## 2. The architecture the materials reveal

**An Electron console around a remote/managed automation, streaming progress over SSE:**

- `sse/`: `eventRingBuffer.js` (the bounded event log with the byte/event caps and the snapshot
  redirection), `snapshotCache.js`, `snapshotMaterializer.js`, `sseClientRegistry.js`,
  `eventId.js` (the comparable event ids for the resume-after-reconnect semantics). The events
  ride a ring buffer; oversized payloads are replaced by a **reference to a snapshot route**
  (`/v1/jobs-snapshot` — the route survives in plaintext); the dismissal events are
  **`bulk-dismiss`** and **`bulk-status-changed`** (both survive inline — the encoded table
  holds the rest).
- `automation-run-mode.js` retains the mode vocabulary in plaintext: **`outreach`**,
  **`sessions`**, **`outreach_already_running`**, **`conversation_busy`**, **`stopping`** — the
  run modes are outreach/conversation states, not form-step states.
- The local stores mirror cloud state: `job-answers-store.js`, `run-outcomes-store.js`,
  `company-applications-store.js`, `failed-jobs-store.js` — the console keeps the answers, the
  outcomes, the per-company application history, and the failures locally.
- `automation-stdout-handler.js` + `automation-manager.js` + `automation-env-filter.js`: the
  manager owns a child/outbound channel whose stdout is parsed line-by-line (the same
  line-protocol pattern jobly's sidecar bridge uses) — but the payloads are behind the encoded
  table.
- The mailbox/mail modules (`mailbox-manager`, `mail-sender`, `mail-batch`) + the OTP scrapers
  (`apple-device-otp-scraper`, `imessage-otp-scraper`) + `device-capacity`/`battery-watcher`/
  `screen-lock-watcher`: the app manages the user's OWN communication channels and device state —
  the outreach automation's delivery and verification infrastructure.

**The form-filling question:** the ATS form interaction — if Actify does it — happens
**server-side or in a bytenode-compiled module not present in this extraction**. The evidence:
no browser-automation library ships in the 366 modules; the obfuscated modules' plaintext
survivors are console/state vocabulary (the SSE events, the outreach modes), not DOM-driving
code (`grep` for the locator/click/select/dispatch/CDP vocabulary across `dist-electron` and
`dist/assets` finds only the UI's own React handlers); and the renderer chunks
(`CareerAgent-*.js`, minified Vite) contain the career-agent console UI, not a form engine.

## 3. The adoptable patterns for jobly

### 3.1 The SSE event bus with the snapshot materialization (ADOPT — the design fits jobly 1:1)

Actify's console keeps a **bounded event ring buffer** (the id-ordered entries, the byte/event
caps, the trim) where oversized payloads are replaced by a **snapshot reference** the client
re-materializes from a route (`/v1/jobs-snapshot`), plus the comparable event ids so a client
reconnecting after a crash resumes EXACTLY where it left off (the `eventId.compareEventId`
ordering). jobly's equivalent surface: the apply run's activity feed/job log. jobly already
persists the job log to disk (§ the per-job log) — the adoptable piece is the **event-id
ordering + the capped ring + the snapshot-reference pattern** for the LIVE run cards, so a
reload/reconnect of the chat UI replays the run events without unbounded growth. jobly's
`activityEvents` array currently grows unbounded in memory during a run.

### 3.2 The device OTP scrapers (ADOPT for jobly's OTP flow — the alternative verification channel)

Actify ships `apple-device-otp-scraper.js` and `imessage-otp-scraper.js`: the extraction of
verification codes from the user's OWN device message stores (the digit-filter constants
`012345`/`6789` survive inline — the OTP digit extraction from message text). jobly's OTP flow
today polls the user's IMAP inbox (`email-imap.ts`) and pauses when the code never arrives. The
adoptable pattern: a SECOND OTP source — reading the verification SMS from the user's paired
Apple devices/iMessage store (with the permission gates Actify pairs it with: `screen-recording-
gate`, `permissions-gate`, `full-disk-access-gate` — the explicit user grants BEFORE the scraper
runs). jobly's permission-gate infrastructure (the #123/#157 gate style) makes this a natural
extension: "the code didn't arrive by email → check your paired iPhone messages (grant access)".
The transport details are obfuscated; the PATTERN (the device-message OTP source behind an
explicit permission gate) is the mined idea.

### 3.3 The permission-gate pairing (ADOPT — the pattern jobly already half-has)

Every sensitive scraper in Actify sits behind a dedicated gate module (`permissions-gate.js`,
`screen-recording-gate.js`, `full-disk-access-gate.js`, `accessibility-gate.js`) — the gate
module, the gate HTML page, and the policy check are separate files. jobly's permission policy
(`permission-policy.ts` exists in main) can adopt the one-gate-per-capability structure: the
capability (the screen capture, the device messages, the automation env) → its own gate module
+ its own consent surface, rather than the interleaved checks.

### 3.4 The answers/outcomes store separation (ALREADY MATCHED)

Actify's `job-answers-store.js` / `run-outcomes-store.js` / `company-applications-store.js` /
`failed-jobs-store.js` mirror jobly's answers library / run-outcomes ledger / company-applications
/ failed-jobs-store — the same domain decomposition, independently derived. Nothing to adopt;
confirmation the storage model is right.

### 3.5 What does NOT transfer

- **The form-filling approach**: absent from the materials (§2). The radio/checkbox/select
  method the owner asked for cannot be mined — Actify's automation core is obfuscated beyond
  static-grep recovery, and the shipped library set rules out the Playwright/Puppeteer/CDP stack
  the question presumes.
- **The anti-bot posture**: nothing measurable in the build. The only detection-adjacent pieces
  are the obfuscated `automation-env-filter.js` (the env scrubbing) and the general Electron
  hardening (the gates). No fingerprint injection, no proxy/session pool, no stealth stack ships
  with the app.
- **The cloud-console split**: Actify's automation runs remotely (the console + the SSE + the
  firebase/gRPC stack); jobly's local-first design is the deliberate opposite — the mined
  patterns (§3.1–3.3) are the console-side improvements that don't compromise local-first.

## 4. The implication for jobly's radio/checkbox fix (the owner's actual question)

The Actify materials provide no method to adopt for the Radix 0×0 checkbox problem — the fix
remains in jobly's own ladder, which the recent PRs already extended (the label-match rung for
checkboxes, the verified-`checked` commit, the state-aware toggling, the drift sweep re-filling
reverted commits before the click). The one NEW lead this research adds: Actify's choice
handling — like everything in its automation — is not in the Electron client, reinforcing that
the client-side synthetic-click problem is jobly-specific to solve. The remaining ladder lever
(from the r40 finding) stays: **the locator-based trusted clicks on the label/wrapper** (already
the ladder's rung for visible boxes) versus the in-page synthetic clicks (the current
CHECKBOX_CLICK_SCRIPT route) — promoting the locator click for the visible-label case is the
untried rung, and it is jobly-internal work, not an Actify adoption.

---

## Sources & method

- The materials: `C:\Users\NEW USER\Desktop\REA ACTIFY\` (READ-ONLY; traversed via Grep/Read —
  nothing executed against the Actify code).
- `actify-extracted/package.json` (actify 2.1.75; the Radix/Firebase/gRPC/bytenode dependency
  set), `dist-electron/` (the 90 obfuscated modules + the sse/ bus), `dist/assets/` (the
  CareerAgent console chunks), `node_modules/` (366 packages — no automation library).
- `actify-evidence.json`: EMPTY. `actify-rea-stderr.log`: the REA "analyze-java" run's progress
  lines, stopped at the file-processing phase. `rea/`: the REA tool itself (morluto/rea, MIT —
  the analysis harness, not analysis output).
- The decoding limit: the javascript-obfuscator string tables (base64 + the percent-decode
  decoder visible in-file) were NOT executed (the file-tools-only rule); only the inline
  plaintext survivors (the event names, the routes, the mode vocabulary) were mined.
