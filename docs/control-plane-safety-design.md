# Control Plane + Safety — Design (2026-12-20)

- **Intent:** make STOP absolute (no resurrected Chrome, no ghost applies), make submit outcomes honest (UNKNOWN_SUBMIT instead of false success/retry), close the LLM's degrees of freedom, and pace automation realistically.
- **Approval:** approved by the owner 2026-12-20. v0.4.3 checkpoint release lands after PR-C/D merge.
- **Goals:** the 11 work items below, each shipped as one stacked PR.
- **Non-goals:** proxy routing, headless mode, stealth beyond the explicitly listed launch flags.
- **Anti-goals:** a stop that doesn't stop; retries that can duplicate applications; LLM free-text answers reaching form fields.

## Approach

Eleven stacked PRs in the owner's priority order:

- **Safety core (PR-A–D)** → v0.4.3 checkpoint
- **Robustness (PR-E–G)**
- **Structure (PR-H–K)**

Rejected alternatives:

- **(A) One mega-PR** — unreviewable, violates the repo's stacked-PR discipline, and one bad test blocks everything.
- **(C) Chaos-first** (driver abstraction before safety) — the owner's acceptance criteria for stop/submit are user-facing safety wins; abstractions can come after.

---

## PR-A — Stop epoch + CAS queue state machine

**Problem.** STOP today is best-effort: in-memory flags, a Chrome crash-handler that can relaunch the very Chrome we just killed, and queue ticks that never re-check whether autopilot is still on. A stop must be a durable, atomic fact that every code path must re-prove before it may act.

**Design.**

### 1. SQLite `control` table

```sql
CREATE TABLE control (
  id INTEGER PRIMARY KEY CHECK (id = 1),   -- singleton row
  autopilot_enabled INTEGER NOT NULL DEFAULT 0,  -- 0/1
  stop_epoch INTEGER NOT NULL DEFAULT 0          -- bumped on every STOP
);
```

- Single row, created on first run. All reads/writes go through one small module (`controlStore`) so there is exactly one place that owns it. No other table or code may write `autopilot_enabled` or `stop_epoch` directly.
- `autopilot_enabled` is the *runtime* gate. It is read **from the DB, every time** — never cached in memory by scheduled ticks, queue poppers, or the apply loop. A stale in-memory copy is exactly the bug class this PR kills.

### 2. Queue item state machine

Queue items gain columns: `state`, `run_id`, `epoch`, `lease_heartbeat_at`, `attempts`. Full state enum:

```
QUEUED → CLAIMED → FILLING → READY → SUBMITTING → SUBMITTED
                                                     (terminal)
side-exits from any non-terminal state:
  FAILED_BLOCKED_ANTIBOT | FAILED_CAPTCHA_FAILED | FAILED_FORM_VALIDATION
  FAILED_SESSION_AUTH | FAILED_JOB_CLOSED | FAILED_DUPLICATE
  FAILED_RECIPE_BROKEN | FAILED_INFRA
  CANCELLED
  NEEDS_USER
  UNKNOWN_SUBMIT
```

Terminal states: `SUBMITTED`, all `FAILED_*`, `CANCELLED`, `UNKNOWN_SUBMIT` (terminal pending manual resolution — see PR-C). `NEEDS_USER` is non-terminal: the user can push it back to `QUEUED`.

**Relationship to the pre-existing paused/queued states from #248/#260.** Those states predate this enum and are used by shipped code. Builder's call between two options — document the choice in the PR:

1. **Map:** `paused` becomes a *sub-state* of `CANCELLED-pending-user` — a `paused_reason` column on `CANCELLED` items; migrations rewrite existing paused rows. Cleanest end state, larger migration.
2. **Keep:** leave `paused` as-is, add a mapping function from old→new enum at the boundary, migrate lazily. Less churn now, an extra mapping to maintain.

Either is acceptable; option 1 is preferred if the #248/#260 surface is small (check `grep -r "paused"` first). What is *not* acceptable is two parallel enums.

### 3. STOP = one transaction, then teardown

STOP is a single SQLite transaction:

```sql
BEGIN;
UPDATE control SET stop_epoch = stop_epoch + 1, autopilot_enabled = 0 WHERE id = 1;
UPDATE queue_items SET state = 'CANCELLED'
  WHERE state IN ('QUEUED','CLAIMED','FILLING','READY','SUBMITTING');
COMMIT;
```

Every non-terminal item is cancelled in the same transaction that bumps the epoch — there is no window where the epoch moved but items didn't, or vice versa. Items in `NEEDS_USER` are *not* cancelled (the user may still resolve them); `UNKNOWN_SUBMIT` items are never touched by STOP (they carry duplicate-application risk — see PR-C).

Then, in order:

1. Graceful CDP `Browser.close` on the spawned Chrome, timeout **≤ 5 seconds**.
2. Fallback: `taskkill /PID <chromePid> /T /F` (tree-kill, force) — this catches Chrome's crash-handler children that survive a polite close.
3. The Electron apply process never relaunches Chrome afterwards because every relaunch site checks epoch (PR-B).

Kill-order matters: DB transaction **first**. If we close Chrome first, a crash between close and DB write leaves the system "stopped" in memory but running in fact.

### 4. Queue-pop CAS

Claiming a queued item is a compare-and-swap against the control row:

```sql
UPDATE queue_items
   SET state = 'CLAIMED', run_id = :run_id, epoch = :epoch, lease_heartbeat_at = :now
 WHERE id = :id
   AND state = 'QUEUED'
   AND (SELECT autopilot_enabled FROM control WHERE id = 1) = 1;
```

Proceed only if `changes === 1`. `changes === 0` means it lost a race or autopilot was switched off — either way, **do not act**; re-read control and continue the loop or exit.

### 5. Pre-submit CAS

The final gate before the submit click:

```sql
UPDATE queue_items
   SET state = 'SUBMITTING'
 WHERE id = :id AND state = 'READY' AND epoch = :my_epoch;
```

If `changes !== 1`, **abort without clicking** — no toast, no retry, no "one last one." Mark the run abandoned and exit. This is the last line of defense against a stop that raced the fill loop.

### 6. Scheduled ticks

Every scheduled tick reads `autopilot_enabled` from the DB *before* doing anything, including ticks that only *look* read-only (scraping, refreshing). If `autopilot_enabled = 0` or the epoch differs from the tick's captured epoch: exit immediately.

### Acceptance (owner-mandated)

Stop during an active apply, ×20 consecutive runs → **zero further clicks, zero relaunches, item ends CANCELLED.** This is a repeatable scripted test: start an apply against a fixture ATS, issue STOP at randomized points during fill (including between pre-submit CAS and click), count clicks via a CDP-side observer. 20/20 clean or the PR does not merge.

### Tests

- STOP transaction is atomic (crash between epoch bump and cancel is impossible — inject failure into the UPDATE and verify rollback).
- Queue-pop CAS: concurrent claimers, one winner; autopilot off → `changes === 0`.
- Pre-submit CAS: epoch mismatch → no click, no retry.
- The ×20 stop-during-apply harness.

---

## PR-B — Relaunch gating + orphan sweep + powerMonitor

**Problem.** The crash-handler-resurrects-own-kill bug: when STOP (or anything else) kills Chrome, our own crash/restart handler sees a dead Chrome and dutifully relaunches it. Also: orphaned Chrome from previous runs, and laptop sleep/resume corrupting in-flight applies.

**Design.**

### Relaunch gating

Every relaunch site (crash handler, watchdog, page-crash recovery) becomes:

```
relaunch allowed ONLY IF  state == RUNNING  &&  epoch == myEpoch
```

where `myEpoch` is the epoch the run captured at claim time. If the epoch has moved — STOP happened while we were mid-restart — the handler stands down and marks the item `FAILED_INFRA` or `CANCELLED` per the state machine. This single condition fixes the resurrection bug: the handler that observes its own kill can no longer undo it.

### `run.json` orphan sweep

Write `%APPDATA%/Jobly/run.json` at run start:

```json
{ "run_id": "...", "epoch": 3, "pid": 12345, "chromePid": 6789, "chromeCreateTime": 1234567890 }
```

On app startup, sweep: if `run.json` exists, check `chromePid` — is that PID alive **and** does its process creation time match `chromeCreateTime`? (PID reuse on Windows makes the creation-time check mandatory; `GetProcessTimes` / `wmic process where processid=X get CreationDate`.) If it's a leftover Chrome from a dead run, `taskkill /PID /T /F` it, then delete `run.json`.

The DB is the authority for *state*; `run.json` exists **only** for orphan cleanup at startup. Never read it for decisions the state machine should make.

### Lease heartbeat

The claimant renews `lease_heartbeat_at` every **~10 s** (piggyback on existing periodic work; a dedicated timer is fine). A reaper: items in `CLAIMED`/`FILLING`/`READY` whose lease is expired (> 3 heartbeats missed) are either marked `FAILED_INFRA` or returned to `QUEUED` with `attempts + 1` (cap attempts at 3, then `FAILED_INFRA`). This prevents a crashed apply process from wedging an item forever.

### powerMonitor

- `suspend`: pause the run — set item to a held state (`NEEDS_USER`-adjacent "paused-by-system" flag on the item, not a new enum value) and stop interaction.
- `resume`: **revalidate** — is the ATS page still alive and logged in? If yes, continue from a *page-level* checkpoint. If no, abandon to `FAILED_SESSION_AUTH` or `NEEDS_USER`. **Never resume mid-form generically** — half-filled Workday forms resumed blind produce wrong submissions.
- Same lifecycle rules as relaunch: on resume, re-check `epoch == myEpoch` and `state == RUNNING` before doing anything.

### Acceptance

Same as PR-A: **stop during an active apply ×20 consecutive runs → zero further clicks, zero relaunches, item ends CANCELLED** — but this PR's harness additionally kills Chrome *out from under* the run (simulating crash-handler triggers) and asserts no resurrection.

### Tests

- Crash handler sees dead Chrome + moved epoch → no relaunch.
- Orphan sweep: stale `run.json` with reused PID → creation-time check prevents killing an innocent process.
- Lease expiry requeues with attempt counter; attempt cap → `FAILED_INFRA`.
- Suspend/resume mid-form → revalidate-or-abandon, never blind resume.

---

## PR-C — Two-phase submit + UNKNOWN_SUBMIT

**Problem.** Today, dying between the submit click and seeing the confirmation means the system doesn't know — and guesses. A guess of "failed" causes a retry, which can **duplicate a real application**. A guess of "succeeded" is a false success. Both are lies; one is expensive.

**Design.**

### Two-phase submit

`state = 'SUBMITTING'` is set (via the PR-A pre-submit CAS) **before** the final click. From that moment, process death or any post-click anomaly → `UNKNOWN_SUBMIT`. Never `FAILED_*`, never auto-retry.

### UNKNOWN_SUBMIT resolution path

1. **Confirmation URL/text** — if the post-click page navigated to a confirmation URL or the DOM contains a confirmation string the recipe knows about, promote to `SUBMITTED`.
2. **IMAP inbox search** — search the user's connected mailbox (existing `imapflow` stack already used for OTP) for the ATS confirmation email for this application (subject/company/req-id heuristics per recipe, with a generous window — confirmation emails can lag minutes). Found → `SUBMITTED`.
3. Neither → stays `UNKNOWN_SUBMIT`, surfaced to the user in the panel and journal as **unknown**, with a one-click "I applied manually / it's confirmed" and "it did not go through" resolution pair. User resolution writes the outcome into the dedupe store either way.

### Dedupe

Key: `(user, ats, canonical_req_id)` stored in a small `applied_keys` table, written when an item reaches `SUBMITTED` **or** `UNKNOWN_SUBMIT`. Every queue-add and every retry checks it. Per-recipe "already applied" detector (e.g. Greenhouse's "you have already applied to this job" page, Workday's submitted-applications listing) also feeds the dedupe store.

`canonical_req_id` must be the recipe-normalized req id, not the raw URL slug — the same req posted twice should dedupe.

### Acceptance (owner-mandated)

Kill the process between the submit click and the confirmation → item ends `UNKNOWN_SUBMIT`. Not retried. Not reported as success. Scripted test with a fixture ATS whose confirm step is instrumented.

### Tests

- Death after CAS, before click → `FAILED_INFRA`/requeue (pre-click death is safely retryable — the click didn't happen).
- Death after click, before confirmation → `UNKNOWN_SUBMIT`, no retry, dedupe key written.
- IMAP resolution happy path and not-found path.
- Dedupe: re-adding an applied job is a no-op reporting `DUPLICATE`.

---

## PR-D — LLM layer closed vocabulary

**Problem.** The Tier-3 LLM mapping currently can return free-text values, which reach form fields. That's the LLM having degrees of freedom over what is written into real job applications. Close it.

**Design.**

### Closed vocabulary

The Tier-3/LLM mapping returns **only**:

```ts
{ field_id: string; action: { kind: 'FILL', profile_key: string } | { kind: 'ASK_USER' } | { kind: 'SKIP' } }
```

Never raw values. The application code substitutes the value from the user's profile by `profile_key`. If the LLM's output fails schema validation for any field, that field becomes `ASK_USER` — no fallback to free text, ever.

### Cache + promotion

Cache key: `(ats, normalized_label, input_type, options_hash, section_heading)` — `options_hash` covers select/combobox option lists so a cached mapping can't be replayed against a differently-shaped field.

Promotion rule: a cached entry promotes to the **Layer-2 deterministic map** only after **N ≥ 3 verified fills AND zero user corrections** for that key. "Verified" = the PR-F readback ladder confirmed the value landed and the field passed validation. Any user correction on a promoted entry demotes it back and increments a strike counter; 2 strikes retire the mapping.

### Never-auto-answer list

The LLM may never auto-answer, even with a profile field, unless that field was **explicitly user-confirmed** in the profile (not merely present):

- EEO / self-identification
- Salary expectations
- Work authorization / sponsorship
- Relocation willingness
- Criminal history
- Attestations / signatures / legal agreements

These map to `ASK_USER` unless an explicit, user-set profile field with an explicit "confirmed for auto-fill" flag exists. Default is ask.

### Hygiene

- Free-text answers are **never cached across jobs** (context-specific text is not reusable).
- Pin the model version in config; log it with every mapping so cache entries are traceable to a model.
- **Golden set:** ~200 curated `label → profile_key` cases across the four snapshot-ATSs and Workday/iCIMS, wired into CI. Regression = fail.

### Tests

- Schema-validating the LLM output; malformed → `ASK_USER`.
- Promotion/demotion counters.
- Never-auto-answer list → `ASK_USER` regardless of profile content.
- Golden set in CI.

---

## PR-E — JobPond boundary tolerance

**Problem.** The JobPond search API contract has drifted before (null `source` values). One malformed row must not take down the whole results page.

**CONTEXT (owner note):** JobPond already backfilled 1,945 null-source rows server-side (1,944 → `jobseekerhq`, 1 → `unknown`), and the search API can no longer emit null sources. This PR is **belt-and-suspenders for future contract drift** — keep it small.

**Design.**

- Response validator: `source: z.string().nullish().transform(v => v ?? 'unknown')` — tolerate missing/null, never crash.
- Bad rows that fail validation beyond that get **quarantined into `rejected_jobs` with a reason** (`contract_violation`, field path, raw value snippet); the rest of the page renders normally.
- Log quarantined rows at warn level with counts so drift is visible without being fatal.
- Add `contract_version` awareness: if/when JobPond adds a version field to responses, record it and change behavior only on mismatch (log loudly; do not guess). No speculative versioning logic now.

### Tests

- Null source → `unknown`, row kept.
- Structurally broken row → quarantined with reason, page intact.
- All-bad page → empty results + quarantine reasons, no crash.

---

## PR-F — Deterministic DOM-readback ladder (replaces the Tier-3 "vision retry")

**Problem.** The current Tier-3 retry uses screenshots/vision to decide whether a fill worked. That's slow, nondeterministic, and wrong for the actual failure mode — which is usually **occlusion** (an overlay eating the click), not a mis-read screenshot.

**Design.**

### Readback after every fill

Re-read the field deterministically:

- `value` (and for selects/comboboxes, the selected option's label)
- `aria-invalid`
- `checkValidity()` on the element
- nearby `[role=alert]` / `.error` text within the field's form group
- `locator.ariaSnapshot()` for structural sanity

A fill is "verified" only when value matches intent **and** no validation complaint. This verdict feeds PR-D's promotion counter.

### Occlusion check

`getBoundingClientRect` + `document.elementFromPoint(center)` — if the element at the field's center isn't the field or a descendant, something overlays it. Report *which* element occludes (class/id) in diagnostics — that's the real "vision" failure, caught deterministically. Check before clicking, not after.

### Retry ladder (deterministic, cheapest first)

1. `click` → select-all → `type` (with PR-G pacing on identity fields)
2. `keyboard.insertText`
3. Native value setter: `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el, v)` followed by dispatching `input`, `change`, and `blur` events (React/Angular controlled inputs need the native setter to register).

Each rung's result is re-read via the readback ladder. **Screenshots last** — only for the final diagnostic bundle, capped per run (e.g. ≤ 5) so a bad run doesn't produce 200 PNGs.

### Tests

- Fixture form with a React controlled input where normal typing fails → native-setter rung succeeds.
- Occluded field (overlay fixture) → occlusion detected, correct occluder reported.
- `aria-invalid` + `[role=alert]` fixtures → fill verdict `failed` even though value landed.

---

## PR-G — Input realism (tiered)

**Problem.** Applies are machine-fast and machine-flat. Human-shaped pacing is cheap insurance and the owner has approved the posture change.

**Design.**

### Tiered, page-level — not per-field

**Per page** before first interaction and before important clicks (submit, multi-step next):

- `mouse.move(x, y, { steps: 8–20 })` along a jittered curve (small random offsets between steps) toward the target.
- A couple of `mouse.wheel` scrolls (small deltas, small pauses) before acting.

**Identity fields** (name / email / phone): `pressSequentially` with 25–70 ms per-character jitter. These fields are short; realistic typing cost is negligible.

**Long textareas** (cover letters, bios): `keyboard.insertText` — do **not** type every character. Long fields are where per-char pacing wrecks runtime for zero realism gain.

**Workday comboboxes:** click → type → wait for the listbox to populate → `Enter`. Never `selectOption`-style shortcuts on them.

### Pacing

- **PAGE-level dwell: 20–60 s per Workday page** (randomized within that band). Dwell is measured from page-ready to first interaction.
- **NO per-field micro-pauses** beyond the identity-field typing jitter.
- **NO typing out every character of long text.**
- Global scheduling caps live in PR-J; PR-G only owns within-page behavior.

### Launch flags

Add to the spawned-Chrome flags:

- `--disable-blink-features=AutomationControlled`

Keep everything else as-is: **no `--enable-automation`**, **no headless**. Do not add further stealth flags beyond the owner-approved list.

### Honesty notes

Update the README / apply-otp "no attempt to evade detection" honesty notes to reflect the new posture: input realism and one automation-flag mitigation, still not a stealth product, still user-visible behavior. Owner approved this wording change 2026-12-20.

### Tests

- Dwell and typing jitter are within configured bands (clock-injected unit tests).
- Workday combobox recipe path.
- Flag list assertion: `--disable-blink-features=AutomationControlled` present, `--enable-automation` and headless absent.

---

## PR-H — Driver abstraction + canary

**Problem.** We are welded to `playwright-core` over CDP, which leaks `Runtime.enable` (a known bot signal via `connectOverCDP`), and we have no standing measurement of what the spawned Chrome actually looks like to detectors.

**Design.**

### Driver interface

A thin `Driver` interface in front of `playwright-core` — the operations the apply engine actually uses (goto, click, type, readback, evaluate, screenshots, CDP close). No big abstraction; just the seam.

**Evaluate Patchright** (`npm patchright`, drop-in Playwright fork, removes the `Runtime.enable` leak on `connectOverCDP`) **behind the interface.** This **SUPERSEDES the Dec-16 research rejection** of Patchright — the owner's spec explicitly asks for the evaluation. Evaluation = run the PR-H canary suite with and without Patchright against the actual spawned Chrome, record numbers, decide. If adopted, it's a dependency swap behind the seam, not a rewrite.

### Canary (on-machine, scheduled, against the actual spawned Chrome)

Not CI — a scheduled local job on the real machine, because that's the fingerprint that matters:

- **bot.sannysoft.com** — screenshot + expected-pass column assertions.
- **rebrowser-bot-detector** — the `Runtime.enable`-centric checks; this is the metric that justifies/rejects Patchright.
- **CreepJS assertions** on the specific signals we care about: `navigator.webdriver`, `window.chrome`, UA vs UA-CH consistency, `outerHeight` vs `innerHeight`, `Runtime.enable` probe.

Record results over time (append to a local log/JSONL) so drift is visible.

### CI (Windows runner, Chrome stable + beta)

- apply-cdp launch test (spawn, connect, navigate fixture, close).
- Fixture ATS forms served via `page.routeFromHAR` — no network, no live ATS.
- PR-D LLM golden set.
- **Never live-ATS tests per commit** — live-ATS checks stay manual/scheduled on the owner's machine.

### Tests

- Driver interface covered by the fixture-ATS suite.
- Canary assertions run locally; CI asserts the fixture suite on stable+beta.

---

## PR-I — Profile strategy per ATS

**Problem.** Profile hygiene across 6+ ATSs with different session models, plus Windows-specific Chrome profile pitfalls (SingletonLock, Chrome 136+ debug-port restriction).

**Design.**

### Two profile classes

- **Fresh snapshot per run** (ephemeral, no cross-run state): **Greenhouse, Lever, Ashby, Paylocity.**
- **Named persistent profile** (accounts/SSO survive): **Workday, iCIMS.**

### Snapshot composition

Snapshot = skeleton only: `Cookies`, `Local State`, `Preferences`. **Exclude** `Cache`, `Code Cache`, `GPUCache`, `Service Worker` (bloat + stale workers breaking fixture pages).

### Launch/close lifecycle

- Close via CDP `Browser.close` → wait for exit → `taskkill /PID /T /F` fallback (same ladder as PR-A).
- Keep a **known-good profile copy**; if Chrome fails to start on a profile, roll back to the known-good copy before declaring failure.
- **One Chrome per profile, behind a mutex** (named OS mutex or the DB-as-lock). Concurrent runs must never share a profile dir.

### SingletonLock hygiene

Clear a stale `SingletonLock` **only after confirming the owner PID is dead** — track the PID *and* process creation time (same PID-reuse rule as PR-B). Blindly deleting the lock can let two Chromes run on one profile.

### Workday specifics

Check login state **first** — Workday sessions die fast. If not logged in → `NEEDS_USER` immediately, don't burn a page-dwell cycle discovering it.

### Hard rule

**NEVER point `--user-data-dir` at the user's default Chrome directory.** Chrome 136+ ignores the debug port there, and it would corrupt the user's real profile. Always a dedicated Jobly profile dir. Add an assertion/test for this.

### Credentials

ATS credentials via Electron `safeStorage` (OS-level encryption), never plaintext in the profile or DB.

### Tests

- Snapshot excludes the heavy dirs.
- Mutex: second acquire while held fails fast.
- Stale SingletonLock with live PID → not cleared; dead PID (creation-time verified) → cleared.
- `--user-data-dir` never equals the default Chrome dir (regression test).

---

## PR-J — Scheduling + honest failure taxonomy

**Problem.** Bursty scheduling looks robotic and hammers domains; failures are reported as strings, so the UI/chat can't answer "why didn't this apply?" consistently.

**Design.**

### Scheduling

- **Global concurrency: 1.** One apply at a time, period.
- **Per-domain concurrency: 1.** One apply per ATS domain at a time (subsumed by global=1 today, but encode it so global can be raised later without domain pileups).
- **Jittered gaps: 2–8 minutes** between applies (uniform random in band).
- **Daily cap: ~15–25 applies/user/day** (configurable in that band; default midpoint).
- **No local-time window (issue #557, owner's final decision).** The original design's 8:00–22:00 "quiet hours" window was removed: the owner never requested it and it stalled user-started runs overnight (r38 defect; a 47-minute re-drive delay). Runs fire on demand at any hour — "I should be able to fire applications when I want." The clean run lifecycle holds independently of the hours: an in-flight row always finishes, the queue persists untouched, and no decision holds a run open on an indefinite wait (no zombie runs). Gaps, the daily cap, and per-domain serialization still apply.
- **No bursts:** nothing may batch-dispatch; the scheduler emits one item at a time through the gap.
- **NEVER route through proxies.** Non-goal, encoded as an assertion: any future proxy config fails loudly.

### Failure taxonomy

Every item's terminal state carries exactly one taxonomy value (the `FAILED_*` enums from PR-A):

`BLOCKED_ANTIBOT` · `CAPTCHA_FAILED` · `FORM_VALIDATION` · `NEEDS_USER` · `SESSION_AUTH` · `JOB_CLOSED` · `DUPLICATE` · `RECIPE_BROKEN` · `INFRA` · `UNKNOWN_SUBMIT`

Rules:

- `UNKNOWN_SUBMIT` is reported to the user as **unknown** — never as success, never silently retried (PR-C).
- Every terminal state requires a taxonomy value; no free-form-only failures. Free-form detail goes in a `detail` column *alongside* the enum.

### Apply journal

Append-only, human-readable journal — one entry per application, one line per step:

```
2026-12-20 14:03:12  job=acme-senior-eng (greenhouse/req-1234)  step=FILL  result=ok  fields=14
2026-12-20 14:04:40  job=acme-senior-eng  step=SUBMIT  result=UNKNOWN_SUBMIT  detail=process killed post-click
2026-12-20 14:07:02  job=acme-senior-eng  step=RESOLVE  result=SUBMITTED  detail=confirmation email matched
```

Purpose: the chat agent (PR-K) can answer "what happened with job X?" by reading the journal — concrete steps, results, and taxonomy, not vibes.

### Tests

- Gap/window/cap: clock-injected scheduler tests (fires only in-window, respects cap, no bursts).
- Every terminal path writes a taxonomy value (exhaustive-match test over the enum).
- Journal is append-only and readable back for a fixture run.

---

## PR-K — Chat agent control layer

**Problem.** The chat agent can call apply/queue tools in response to control-shaped requests ("stop applying"), and can re-enqueue after a stop it itself performed. Intent must be classified before any tool call, and control intents must be structurally forbidden from reaching job tools.

**Design.**

### Intent classification first

Three intents, classified **before any tool call**, on every user message:

- **MANAGE** — change or inspect the state of queues, panels, lists, settings, data. Verbs: wipe, clear, empty, purge, delete, remove, stop, pause, halt, cancel, resume, restart, reset, show, list, count.
- **ACT** — search, queue, or apply to jobs. Verbs: find, search, apply, queue, choose, get.
- **ASK** — question/explanation. No state change.

Mixed instructions split: MANAGE part first, confirm the result, then the ACT part.

### Structural enforcement

The prompt contract below is the primary layer; back it with tool-level guards where cheap: control tools and job tools are separate tool groups, and a per-turn flag records the classified intent — a turn classified MANAGE cannot invoke job-search/queue-add/apply tools (the tool router rejects with a logged error rather than silently allowing). This makes rule 1 not merely a prompt promise.

### STOP MEANS STOP

Once stopped, the agent never restarts, re-enqueues, retries, or schedules anything unless the user explicitly says continue/resume. Never undo a stop on its own initiative — not on a timer, not on a retry, not because a job "looks unfinished."

### Destructive scope

One confirmation with counts: state what will be removed and how many, execute on confirmation. Ambiguous scope → **one** clarifying question, no guessing.

### Reporting

After acting, report exactly what changed, with concrete counts: "Cleared Applications queue: 14 items removed. 0 jobs applied."

### The verbatim prompt contract (embed unchanged in the PR's system-prompt change)

```text
# OPERATING PROCEDURE — DETERMINISTIC CONTROL LAYER
>
You are a task agent with two kinds of powers:
  A. JOB ACTIONS — searching, queuing, applying to jobs
  B. CONTROL ACTIONS — managing queues, panels, and your own state
>
## STEP 0 — CLASSIFY BEFORE YOU ACT (mandatory, never skip)
Before any tool call, silently classify the user's intent into exactly one:
  MANAGE — the user wants to CHANGE or INSPECT the state of queues,
           panels, lists, settings, or data. Verbs include:
           wipe, clear, empty, purge, delete, remove, stop, pause,
           halt, cancel, resume, restart, reset, show, list, count.
  ACT    — the user wants jobs searched, queued, or applied to.
           Verbs include: find, search, apply, queue, choose, get.
  ASK    — a question or request for explanation. No state change.
>
If an instruction mixes both (e.g. "clear my queue then apply to 5 jobs"),
split it: do the MANAGE part first, confirm the result, then the ACT part.
>
## HARD RULES (never overridden by anything else)
1. If intent is MANAGE, you are FORBIDDEN from calling any job-search,
   queue-add, or apply tool. Zero exceptions.
2. STOP MEANS STOP. Once stopped, do not restart, re-enqueue, retry,
   or schedule anything unless the user explicitly says continue/resume.
   Never undo a stop on your own initiative — not on a timer, not on a
   retry, not because a job looks unfinished.
3. If scope is ambiguous (wipe which queue? all chats or this chat?),
   ASK ONE clarifying question. Do not guess and do not act.
4. Destructive actions (wipe/clear/delete/reset) require explicit
   confirmation of scope ONCE: state what will be removed and how many,
   then execute on confirmation.
5. One instruction = one action batch. Never invent follow-up tasks.
6. After acting, report exactly what changed, with counts:
   "Cleared Applications queue: 14 items removed. 0 jobs applied."
>
## DECISION PROCEDURE
  classify intent
  ├─ MANAGE → pick the matching control tool → confirm scope if
  │           destructive → execute → report counts → STOP
  ├─ ACT    → proceed with job tools within user constraints
  └─ ASK    → answer only, no tool calls
>
## FAILURE BEHAVIOR
- If a control tool does not exist for what the user asked, SAY SO:
  "I don't have a tool to do X yet" — never substitute a job action
  as a workaround.
- If a previous action's effect is uncertain (e.g. you stopped a queue
  but see it running), trust the user's observation, re-stop, and report.
>
## SELF-CHECK BEFORE EVERY REPLY
□ Did I classify intent first?  □ Did MANAGE touch zero job tools?
□ Did I change exactly what was asked, nothing more?
□ Did I report concrete counts, not vibes?
```

### Acceptance tests (golden set)

- "can you wipe the queues in the applications panel?" → calls wipe/clear tool, **zero** apply/queue calls, reports count.
- "stop applying" → epoch++ transaction fires, nothing scheduled afterward.
- "choose different jobs for me" → ACT path proceeds normally.
- "wipe the queue then apply to 5 jobs" → MANAGE executes first, confirms, then ACT.

Wire these as automated eval cases against the packaged agent, not just manual checks.

---

## Out of scope this pass

- **Code-signing the exe** (Azure Trusted Signing, ~$10/mo) — awaiting owner approval + spend authorization.
- **Deeper auto-updater audit** — artifactName pin already landed via #271.
- **Numbered pagination, wipe-all button, packaged typing fix** — already shipped (#263, #264, #261/#272).

## Ship order recap

PR-A → PR-B → PR-C → PR-D → **v0.4.3 checkpoint** → PR-E → PR-F → PR-G → PR-H → PR-I → PR-J → PR-K.
