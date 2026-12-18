# Adversarial code review — jobly main + renderer (2026-12-13)

Scope: main @ 128d690. Full read of `src/main/*` (all 40 modules), `src/preload/index.ts`, `src/jobpond/*`, key renderer files (`App.tsx`, `JobsModal.tsx`, `SettingsModal.tsx`). Report only — no fixes applied.

Test baseline: `node --test` 31/31 pass; vitest 572 passed / 8 failed — all 8 failures (and 14 file-load failures) are environmental (`Electron failed to install correctly` — the electron postinstall binary can't download in this sandbox), not code defects.

Ranking: critical/high/medium/low. Each has file:line, failure scenario, fix direction.

---

## HIGH

### H1. IMAP password stored in plaintext SQLite, bypassing the safeStorage design
- **Where:** `src/main/settings-store.ts:142-148, 293-300` + `src/main/index.ts:740-754`
- **Failure scenario:** `settings:setEmail` writes `{host, port, user, password}` straight into the `settings_email` table of `settings.db` — `password TEXT NOT NULL`, no encryption. The same handler then calls `emailWatcher.addAccount(...)`, which stores a *safeStorage-encrypted* copy in `email-accounts.json`. The result is two copies of the same credential: one DPAPI-encrypted (issue #114's requirement), one sitting in plaintext in a SQLite file that also ships a comment claiming "passwords encrypted at rest". Any backup/sync of `%APPDATA%` userData, or any process reading userData, gets the mailbox password in cleartext. `settings:resetAll` wipes only the settings copy — the encrypted copy survives (and vice versa), so the two stores can also disagree.
- **Fix direction:** store only a pointer (host/port/user) in settings and keep the password solely in `EmailCredentialStore`; or encrypt the `settings_email.password` value with safeStorage before `setEmailConfig` writes it.

### H2. Batch auto-advance is dead: `processNextQueued` always sees the agent as busy
- **Where:** `src/main/apply-agent.ts:691-703` (`singleFlight`), `1335-1339` (`processNextQueued`) + `src/main/index.ts:270-280`
- **Failure scenario:** `onStateChange` is invoked synchronously inside `doProcessJob`/`doSubmit` (e.g. the final `setState(jobId, 'awaiting-review')` → broadcast → `processNextQueued()`). At that moment the `singleFlight` guard's `.finally()` has **not yet run**, so `isBusy()` is still true and `processNextQueued` no-ops. After `finally` clears `inFlight`, nothing re-triggers it. Net effect: the Issue #23 bugs-8 contract ("chain to the next queued job once the current one reaches a stop state") never fires from the state-change hook. A batch where job A fails outright stalls — the user must manually retry/submit before job B ever starts. (Unit tests pass because they call `processNextQueued` after `await processJob(...)`, i.e. post-`finally`.)
- **Fix direction:** chain from `singleFlight`'s `finally` (after `inFlight = null`), or have `processNextQueued` defer with `queueMicrotask`/`setTimeout(0)` so it runs after the guard clears.

### H3. Startup recovery destroys the rows it just recovered
- **Where:** `src/main/apply-queue.ts:286-299` (`recoverInterrupted`), `329-338` (`clearStaleFailures`) + `src/main/index.ts:204-220`
- **Failure scenario:** startup order is `recoverInterrupted()` (sweeps `filling`/`awaiting-review` rows to `failed` so they "become retryable") → `sweepStaleLoopbackRows()` → `clearStaleFailures()` (deletes **all** `failed`/`cancelled` rows). The rows swept to `failed` by recovery in the same startup are then immediately deleted before the renderer ever fetches the queue. Net effect: an app quit mid-fill silently erases the application record entirely — the exact rows issue #23 said must become retryable vanish. `clearStaleFailures` cannot distinguish "failed last session" from "failed by the sweep milliseconds ago".
- **Fix direction:** run the recovery sweep *after* `clearStaleFailures`, or tag recovery-swept rows (e.g. `error = 'interrupted — retry'`) and have `clearStaleFailures` skip them.

### H4. Privacy-guard bypass: gateway-failure path persists unscrubbed model output
- **Where:** `src/main/chat.ts:157-164` (vs the scrubbed path at `168-171` and `187-191`)
- **Failure scenario:** when `streamChat` throws a gateway/429 error and `assistantText.length > 0`, the handler persists `assistantText` **raw** (`const partial = assistantText.length > 0 ? assistantText : narration;` → `appendMessage(..., partial)`). Every other persistence path wraps in `scrubPrivacyViolations()`. A mid-stream gateway exception after the model already emitted a vendor-name/secret string writes the blocklisted text into `jobly.db`, where it survives restarts and reloads — the streamed pane showed the scrubbed diff, but the persisted message (and the post-send replacement of the last assistant bubble at `App.tsx:610-616`) shows the raw one.
- **Fix direction:** `scrubPrivacyViolations(assistantText)` in the error-path partial too (one-line).

---

## MEDIUM

### M1. Review payload omits everything Tier 2 filled — the user approves a form they can't fully see
- **Where:** `src/main/apply-agent.ts:1122-1130` (`tier2Mapped`), `1172-1184` (`payload.fields = mapped.map(...)` only)
- **Failure scenario:** Tier 0/1 mappings and Tier 2/LLM mappings are merged into `allMapped` and filled into the real form, but the `ReviewPayload` sent to the review dialog is built from `mapped` (Tier 1) only. Fields filled from the LLM mapper, the mapping cache, or the answers bank are invisible in review — the user can hit Submit believing those questions were left blank. The review gate (the core "nothing submits without review" property) reviews a subset of the actual fills.
- **Fix direction:** build `payload.fields` from `allMapped` (label from `greenhouseLabel(m.field)`, source tagged).

### M2. JobPond feed is fetched over plaintext HTTP to a bare IP
- **Where:** `src/main/jobpond-url.ts` (default `http://167.233.41.251:3120`), contract comments in `src/jobpond/client.js:11-35`
- **Failure scenario:** job listings, descriptions, and application URLs travel unencrypted from the VPS. Any on-path attacker can rewrite a job's `url` to a phishing page that mimics an ATS; the app then loads that URL into the real-Chrome profile that carries the user's saved logins (the apply agent), and auto-fills the user's name/email/phone into it after `assertHttpUrl` — which passes for any `http://` host. The URL validation checks the scheme, not the integrity of who supplied the URL.
- **Fix direction:** move the feed behind HTTPS (or at minimum pin/verify a signature on the feed payload); treat feed-supplied URLs as untrusted even after the scheme check.

### M3. Relaunch orphans the previous Chrome process
- **Where:** `src/main/apply-agent.ts:769-813` (`spawnAndConnect`), `829-849` (`pageForJob` relaunch path)
- **Failure scenario:** when the cached context dies (`contextDestroyed` path) or `launchOverCdp` retries with a fresh dir, `spawnAndConnect` overwrites `this.spawnedBrowser` with the new child **without killing or closing the old one** (`browser()` sets `this.context = null` but never closes the old context/process). Each relaunch leaves a live chrome.exe with a `--remote-debugging-port` bound and the profile-snapshot dir locked. Repeated dead-context cycles accumulate orphaned debug-capable Chrome processes until the app is closed (and `close()` only kills the last one).
- **Fix direction:** in `browser()`/`pageForJob`, `await this.context?.close()` (and kill the saved child) before nulling; track a set of spawned children, not a single slot.

### M4. `resume:upload` can overwrite app databases via unsanitized basename
- **Where:** `src/main/index.ts:386-409`
- **Failure scenario:** the resume file is copied to `path.join(userData, path.basename(filePath))` with no collision check. A resume file named `resume.db`, `settings.db`, `apply.db`, or `email-accounts.json` (plausible — people name files after the tool) overwrites that store wholesale on the next flush/read, silently destroying chat history, the profile, or saved credentials. No error is surfaced.
- **Fix direction:** copy into a dedicated subdirectory (`userData/resumes/<timestamp>-<basename>`), and persist `resumePath` instead of the bare fileName.

### M5. More than `FETCH_LIMIT` new emails between polls are silently dropped
- **Where:** `src/main/email-watch.ts:33-43` (`FETCH_LIMIT = 20`, `fresh = m.uid > watermark`) + `src/main/email-imap.ts:86-100`
- **Failure scenario:** the fetch window is the 20 newest messages (by sequence number). If more than 20 messages arrive between polls (mailing-list burst, long offline period), the watermark jumps to the newest UID and messages 21..N (already outside the fetched window) are never fetched, never classified, never shown — permanently, with no error.
- **Fix direction:** on a large watermark delta, page the IMAP fetch (`uid > watermark` SEARCH) instead of a fixed newest-N window, or cap the watermark at the oldest fetched UID when `fresh.length === FETCH_LIMIT`.

### M6. `findApplyCandidateOnPage` CSS selector escaping misses backslash
- **Where:** `src/main/apply-agent.ts:410-415` and `src/main/apply-hop.ts:93-95` (`cssEscape` variants used for `a[href="…"]` and `#id`)
- **Failure scenario:** the href selector escapes only `"` (`href.replace(/"/g, '\\"')`); a trailing backslash in an href (attacker-influenced — it comes from the page) yields `\"` which escapes the quote and produces a broken/mismatched Playwright selector. Impact is limited (click fails → hop fails → job fails with "could not click Apply"), but the same regex used for ids misclassifies non-ASCII ranges inconsistently.
- **Fix direction:** escape backslash first (`\\` then `"`), or use Playwright's `getByAttribute`/`locator(\`a[href=${JSON.stringify(href)}]\`)`-style literal selectors.

---

## LOW

### L1. `PollState` backoff is dead code — the watcher never backs off
- `src/main/email-watch.ts:75-99` defines the failure-backoff tracker; `EmailWatcher` (`email-watcher.ts:53-58`) runs a fixed 5-min interval regardless. A downed mail server is hit every 5 minutes forever. Wire `PollState` into the poll loop.

### L2. Port list contradicts the TLS-only client
- `src/main/index.ts:776-779` accepts ports 143 and 293 ("TLS only" comment), but `email-imap.ts:41` hard-codes `secure: true` — a 143/293 account will fail the TLS handshake every poll with an opaque error. 293 is also not a standard IMAP port (likely a typo for 993/143). Either support STARTTLS explicitly or restrict to 993.

### L3. CDP debug port is unauthenticated loopback
- `src/main/apply-agent.ts:786-794` binds `--remote-debugging-port` on 127.0.0.1 with no token. Any local process can attach and drive the browser holding the profile snapshot. Standard Chrome limitation, but the window is open for the whole session (the agent never closes the browser between jobs). Consider closing the browser when the queue empties.

### L4. Profile snapshot copies credential DBs into a persistent dir
- `src/main/apply-agent.ts:172-204` copies `Cookies`, `Login Data`, `Web Data` into `userData/chrome-profile` and never deletes them at shutdown — DPAPI-encrypted material persists beyond the session in a second location. Same-user threat model, so low; add a shutdown cleanup of the snapshot dir.

### L5. `apply:start` re-enqueues the entire approvals list every call
- `src/main/index.ts:578-591`: approvals are never removed after enqueue, so the approvals table grows unbounded and every "Start applying" rewrites every row. Harmless today (upsert preserves terminal states) but the two stores drift in meaning.

### L6. Submitted ≠ verified
- `src/main/apply-agent.ts:1288-1300`: `doSubmit` clicks the form's first submit button and marks the row `submitted` without checking for a confirmation state or ATS error banner. A validation-rejected form is recorded as a successful application (and feeds the Analytics success rate). Post-click verification (URL change or confirmation text) would make the metric honest.

### L7. Duplicate field ids collide in `collectFields`
- `src/main/form-collect.ts:74`: `id = input.name || el.id || 'field_' + index` — two inputs sharing a `name` (radio groups, repeated question blocks) produce one id; `fillOne` always fills the first match, and the second occurrence is silently unmapped or double-filled.

---

## Verified clean (no finding)

- **fit_score hint rule:** server `fit_score` is passed through as a display hint only; ranking is always local (`rankJobs`, `fit-score.js`). No path lets the server score replace local scoring. ✔
- **Privacy of resume text:** resume content never crosses IPC to the renderer (`jobpond/ipc.js` whitelists params), never goes into the search request (explicit param whitelist), and classification/email content goes only to the engraved gateway. The one exception is the Tier 2 LLM prompt (labels + allowlist keys only, values constrained server-side by construction). ✔
- **IPC payload validation:** `jobs:approve` validates and drops unknown fields (`approvals.ts:10-47`); `apply:start` URLs re-validated `assertHttpUrl` at the goto boundary. ✔
- **State machine:** transition table prevents `submitted` from anything but `awaiting-review`; cancel paths don't resurrect terminal rows. ✔ (modulo H2/H3 lifecycle bugs above)
- **Renderer→main trust:** contextIsolation on, sandbox off (noted — enabling `sandbox: true` would be a hardening win), all nav to remote origins blocked, `open-external` restricted to http(s). ✔
