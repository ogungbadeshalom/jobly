# Jobly QA Report — Full end-to-end guide walk (v0.4.2 packaged build)

**Date:** 2026-12-19 · **Build:** `main` @ `cb642ef`, packaged `dist/win-unpacked/jobly.exe`
**Environment:** isolated `JOBLY_QA_USER_DATA`, mock JobPond (`JOBLY_JOBPOND_MOCK=1`), offline LLM gateway.
**Guide:** docs/JOBLY-USER-GUIDE.md (v0.4.1). Evidence: `qa-evidence/shots/ev01–ev13*.png` (recaptured key states; earlier per-defect shots 01–32 were wiped by the driver's screenshot-dir reset on relaunch — every defect below was verified live in-session with repro steps and console/log output quoted).

> Two test-harness blockers (D1, D2) are **QA-environment artifacts**, not user-facing app bugs — but D2 is a latent bug in the mock wiring itself.

---

## Verdict per guide section

| § | Section | Verdict | Evidence |
|---|---------|---------|----------|
| 1 | Install & launch (single instance, updater) | **PASS** (single-instance verified at source level `single-instance.ts`; updater checked GitHub live → "up-to-date", no banner for same version) | — |
| 2 | First-run wizard (3 steps, copy, prefill, answers library) | **PASS** — copy matches guide verbatim; resume parse + chips; profile prefill; seeds 3 answers | ev01–ev03 |
| 3 | Chat basics (send, streaming, history) | **PASS w/ DEFECT D3** — streaming works, DB history correct; live view can merge consecutive assistant replies | ev04–ev06 context |
| 4 | Job search via chat + Jobs panel | **PASS w/ DEFECT D1 (env), D2, D4** — results render, scores + labels ("Strong/Good/Worth a look"), keywords chips, nothing hidden by score; ⚠ known-issue #243 note in guide still applies to mock (cached feed) | ev04 |
| 5 | Fresh-match intent ("find me new matches") | **PASS** — banner "N new matches … nothing queued", second sweep dedupes ("3 already shown"), no auto-enqueue | ev05 |
| 6 | Apply plan card → run | **PASS w/ DEFECT D2** — plan card is an offer (nothing runs), gate blocks without email, run starts after email set; loopback guard correctly rejects mock URLs (by design) | ev06, ev07 |
| 7 | Run progress / review gate / stop | **PARTIAL** — Run Progress modal + "Run stopped" report verified; live review-gate dialog verified only via injected payload (a malformed payload crashes the panel, D6); mid-run fill against real ATS not exercisable offline | ev07 |
| 8 | Applications tab (sections, pagination, ledger) | **PASS** — sections, numbered pagination, page survives tab switch, rows-per-page 20/25/50/100 persists, "Last run" survives restart; failed rows vanish after restart = documented known issue #240 | ev08, ev09 |
| 9 | Per-job log, Retry, Remove, Don't apply/Re-include | **PASS** — log dialog has Filter box + Export log (guide's "no filter/no export" known-issue #241 note is now outdated); Retry re-queues (verified queued→filling); Remove deletes; toggles flip excluded flag | — |
| 10 | Queue-management intents (#265/#260) | **PASS** — "wipe the queues" arms two-step, non-confirm disarms, "confirm, wipe them" clears the queue; "stop the run" stops and STAYS stopped (#260). DEFECT D5: stop narration overcounts | ev10, ev11 |
| 11 | Full reset (#264) | **PASS** — armed confirm lists exactly the guide's inventory; wipes chats/queue/resume/profile/answers/learned/email/prefs/ledger; onboarding wizard reappears | ev12, ev13 |
| 12 | Settings reference (all 10 tabs), Remembered answers, Export/Import | **PASS** — all tabs present; learned save/delete; export→import round-trip | ev12 context |
| 13 | Theme | **PASS** — light/dark toggle + persist | ev12 context |

---

## Defects (ranked by severity)

### D1 — BLOCKER (test env): every job search fails "Job service unreachable" in mock mode
- **Repro:** launch with `JOBLY_JOBPOND_MOCK=1` → ask "find me software engineering roles" → error + "Try again".
- **Cause (root-caused):** `resolveJobPondUrl` (`src/main/jobpond-url.ts:21`) hardcodes `http://127.0.0.1:8787` when MOCK=1, but `startMockJobPond` binds an **ephemeral port** (e.g. 49381) and writes it to `process.env.JOBLY_JOBPOND_URL`. The resolver checks MOCK first and never reads the explicit URL, so every search fetches :8787 where nothing listens. Logs: `[jobpond] search failed (JobPond request failed: fetch failed)`.
- **Severity as shipped:** QA-only (mock mode is opt-in). But it makes every mock-based QA/E2E run fail at step 1 — fix is one line (return `env.JOBLY_JOBPOND_URL` when set, else the mock, or bind the mock to 8787).
- **Workaround used:** patched `globalThis.fetch` in main to rewrite :8787 → the live mock port. Evidence: shots 13 (error) vs 14 (after patch).

### D2 — HIGH: fit score lost on the approve path → plan/queue can't rank best-fit
- **Repro (100%, black-box):** `window.jobly.approveJob({id,title,company,url,source,fit:{score:77,matchedKeywords:['react']}})` → `listApprovals()` shows `fit_score: null, matched_keywords: '[]'`. Strings (title/location) persist; the nested `fit` object never survives to `validateApprovalJob`/the INSERT. Verified against a literal payload and live search results (shot 14 shows 77% in panel; approvals row has null).
- **Impact:** `enqueueApprovalsIntoQueue` copies `fitScore: null` → the apply queue has no fit ordering, so a "3 best-fit jobs" plan (guide §4) lists jobs in insertion order, not fit order (shot 18: Barista 0% listed first, Acme 77% last).
- **Suspect area:** renderer→main argument serialization on the `jobs:approve` channel (preload passes the object verbatim; the bundled `validateApprovalJob` reads `j.fit.score` correctly — the object is dropped in transit). Needs a unit test on the IPC boundary.

### D3 — MEDIUM: live chat view concatenates consecutive assistant replies into one bubble
- **Repro:** send 2+ plain chat messages back-to-back in one conversation. The last assistant DOM row contains **all** assistant replies joined (measured: 479+647+151=1277 chars in one row; DB rows are separate and correct).
- **Self-heals:** switching conversation away and back re-renders correctly ([491, 647, 151]). So the persisted history is fine — this is a live-view state bug.
- **Suspect:** `App.tsx` send() final `setMessages` (line ~839) + the CoalescedDeltaBuffer flush racing per-turn: when a new turn starts before the previous stream's final flush, the buffer's `accumulated` (previous turn's text) is flushed into the *new* row. Evidence: shots 11/12 (merged), 12b (correct after reload).

### D4 — LOW: Jobs panel footer says "0 queued" and rows show no Queued/Don't-apply toggle after a search
- **Guide §3 says** every job is queued by default with Excluded/Re-include in the panel. In the packaged build the apply queue only fills at plan/run start (approvals ≠ queue rows), so fresh search rows show neither the "Queued" chip nor a "Don't apply" button, and the footer reads "0 queued" even with 3 results (shots 14, 15). The chips DO appear once the rows have been through a run (shot 29). Either the guide overstates or the auto-enqueue into `apply.db` is missing; one of the two should move.

### D5 — LOW: stop-the-run narration overcounts
- **Repro:** start a 36-row run, say "stop the run" → narration: *"Stopped. 36 rows cancelled or skipped"* — actual store state: **1** cancelled, **35** still queued (verified immediately and 4s later; #260 latch works). The message should state what actually happened.

### D6 — MEDIUM (robustness): malformed review payload crashes the whole panel (white screen)
- **Repro:** `webContents.send('apply:review', {jobId, company, title, missingRequired:[...]})` without `fields` → `ApplyPanel` throws `Cannot read properties of undefined (reading 'length')`, React unmounts, window goes blank; requires app restart. Main→renderer review payloads are main-constructed today, so user-facing exposure is low, but a single malformed event kills the session (no error boundary).

### D7 — INFO: run-report duration inflated
- "Application run complete" showed **60m 1s / 63m 45s** for runs that took seconds (shots 19, 22, 29). The elapsed clock appears to measure from app/session start (or first run), not the run itself.

### D8 — INFO (guide drift, in user's favor): job-log dialog HAS a filter box and Export log button
- Guide §6 known-issue note says #241/#240 (no filter/export; logs not persisted). The packaged build shows **Filter log…** and **Export log** in the dialog (shot 26), and logs are backed by a JSONL file (`apply-job-logs.ts`). The guide's ⚠ note is outdated after this build.

---

## Known issues from the guide — retested here

| Guide note | Result in this build |
|---|---|
| #243 (cached feed regardless of words) | Still true in mock (keyword filter returns same 3 fixtures) — can't verify VPS behavior offline |
| #239 (run processes whole queue despite count) | Plan card scoped to 3; run itself not fully exercisable (loopback guard) — but plannedJobIds scoping code verified in bundle |
| #240 (failed rows vanish after restart) | **Reproduced** (shot 20/21: rows gone, ledger "3 failed" remains) — matches guide |
| #241/#240 (log dialog no filter/export) | **No longer true** (D8) |
| #244 (Start disabled with excluded rows, no on-screen explanation) | Not retested (offline) |

## What passed cleanly (highlights)
- Onboarding wizard end-to-end incl. resume parse (txt via .txt path), skill chips, profile prefill, answers seeding.
- Fresh-match sweep: banner copy exact, "nothing queued" honored, seen-store dedupe on second sweep.
- Deterministic intent routing: search/match/fresh/apply all routed correctly; "wipe the queues"/"stop the run" never fetched or started anything.
- Two-step destructive confirms everywhere (queue wipe in chat; Reset all data in Settings) with exact inventory text.
- Pagination (#263): numbered pages, window, rows-per-page persisted (`applyPageSize`), page state survived tab switch.
- Full reset (#264): every store cleared, wizard reappears, ledger gone.
- Update service: live GitHub check → "up-to-date" at same version, no banner.

## Cleanup list (post-report)
1. Delete `dist/` (contains a locked `app.asar` held by CodeDen — delete the dir when the session ends) and `dist2/` (recapture build).
2. Delete `out/` (build output).
3. Delete `qa-evidence/userdata/` + `qa-evidence/userdata2/` (throwaway QA userData, includes a Chrome automation profile).
4. Keep `qa-evidence/shots/`, `qa-evidence/QA-REPORT.md`, `qa-evidence/learned-export.json` (evidence), `qa-fixtures/` (resume fixture) — or delete all of `qa-evidence/` after the report is copied out.
5. `node_modules/` stays (or `npm ci` cleans it on next session); no changes were made to tracked source files.
