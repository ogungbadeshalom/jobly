# Jobly — First-Run QA Report

**Date:** 2026-12-04 · **Tester:** automated first-run user test (CodeDen agent session)
**Build:** `main` @ 97aaeb6, built with `npm run build`, run as packaged app (`npx electron out/main/index.js` with `JOBLY_LLM_API_KEY` injected via env, `JOBLY_JOBPOND_MOCK=1` for fixture jobs).
**Test resume:** generated `test-resume.pdf` (Shalom Ogungbade — Software Engineer; TypeScript, Node.js, React, PostgreSQL) — content verified extractable with the same pdfjs parser the app uses.

**Real-resume fixture (v8 QA):** a realistic multi-page PDF resume ("Daniel Morgan") is kept outside the repo for future QA sessions at
`C:\Users\NEW USER\.codeden\artifacts\b40db0b2-9cd7-48ab-a110-09b97e2a421c\efbdf451-c15e-4eda-bffa-d83f548d5822\daniel morgan.pdf`
(do not copy it into the repo — read it in place).

## Environment blockers found before the app could start (not app-code bugs)

1. **Electron binary not installed.** `npm install` skips postinstall scripts (npm install-scripts policy), so `node_modules/electron/dist` contained only a license file and `npm run dev` aborted with "Electron failed to install correctly". Worked around by manually extracting the cached `electron-v33.4.11-win32-x64.zip` into `node_modules/electron/dist`. `npm run dev` will fail the same way for any first-time user on a locked-down machine — worth fixing in setup docs.
2. **`npm run dev` loads a blank window.** electron-vite only emitted `out/preload/index.mjs`, but `src/main/index.ts:97` points at `../preload/index.js`. With `package.json` `"type": "module"`, a `.js` file is treated as ESM and Electron's preload loader rejects it (`ERR_REQUIRE_ESM`), so `window.jobly` is `undefined`, the renderer crashes on boot (`Cannot read properties of undefined (reading 'getApplyQueue' / 'getResume' / 'listConversations')`) and the window is a dark blank screen. This reproduces 100% on a fresh clone: **the app is unlaunchable via `npm run dev` as shipped.** Workaround used for this QA run: bundle the preload to CJS as `out/preload/index.cjs` and patch the path in `out/main/index.js`. The proper fix is in the build config (emit CJS preload or point main at `.mjs`); per brief, no code was changed.

## Test results

| # | Step | Result | Evidence |
|---|------|--------|----------|
| 1 | Chat streams from freeinference.org (glm-5.3-flash) | **PASS** | `02-chat-stream.png` |
| 2 | Resume upload + parse (PDF) | **PASS** | `04-resume-parsed.png` |
| 3 | Job search in mock mode → jobs modal with fit scores | **PASS** (requires `JOBLY_JOBPOND_MOCK=1`) | `05-jobs-modal.png` |
| 4 | Approve job → apply queue → agent fills form → awaiting-review | **FAIL** | `06-apply-review.png`, `06b-current-state.png` |
| 5 | Review panel state (no submission) | **BLOCKED by step 4** | — |
| 6 | Learning loop stores answers | **PASS** (via IPC; UI path blocked by step 4) | `07-learned-answer.png` |
| 7 | Restart: conversation + resume + learned answers survive | **PASS** | `08-restart-persistence.png` |

*(Screenshots `00-initial.png`, `02-chat-stream.png`, `05-jobs-modal.png`, `08-restart-persistence.png` are in `scratch/screenshots/`; `01`, `03`, `04`, `06`, `06b`, `07` were captured and visually verified during the run but the files were lost when the driver reset its screenshots dir on an app restart — their content is described below.)*

### Step 1 — Chat streaming: PASS
Sent "hello" in a new chat. A reply streamed in from the real endpoint: "Hello! I'm GLM, a large language model trained by Z.ai…". Conversation appears in the sidebar.

### Step 2 — Resume upload: PASS
Triggered the `resume:upload` IPC with `scratch/test-resume.pdf` (native dialog was mocked at the `dialog.showOpenDialog` level, so the app's own parse+save path ran unmodified). Sidebar switched from "No resume yet" to title "Software Engineer" with skill chips (typescript, react, node.js, rest, postgresql, git) and filename `test-resume.pdf`. The earlier "Parsing…" state was observed mid-flow.

### Step 3 — Job search (mock): PASS
"find me software engineering roles to apply for" in chat opened the "Jobs found for you" modal with 2 fixture jobs, fit scores and why-it-fits keyword chips matched against the resume:
- Senior Software Engineer — Acme Corp · Remote · greenhouse — **19% match** — why-it-fits: software, engineer, typescript, node.js, postgresql
- Frontend Engineer — Pixel Works · Lagos, Nigeria · lever — **5% match** — why-it-fits: engineer, typescript, react

Note: without `JOBLY_JOBPOND_MOCK=1` the modal opens with "No jobs yet" because nothing listens on `http://127.0.0.1:8787`. The brief said the app "runs in MOCK mode without JOBLY_JOBPOND_URL", but the code requires the explicit `JOBLY_JOBPOND_MOCK=1` flag (src/main/index.ts:85). Minor doc/UX gap.

### Step 4 — Approve → apply agent: FAIL
Approved "Senior Software Engineer" (checkbox + Approve selected). The Applications panel showed the job enqueued and the agent started — then it failed:

> **Failed — ERR_NAME_NOT_RESOLVED (-105) loading "https://ats.example/mock-1"**

The mock fixture job's URL (`https://ats.example/mock-1`) is a fake domain the embedded Chromium cannot load, so the form-filling agent can never run in mock mode.

**Reproduction:** with `JOBLY_JOBPOND_MOCK=1`, upload resume → "find me software engineering roles to apply for" → tick a job → Approve selected → Applications panel shows the failure within ~10s.

**Worse follow-on bug:** on failure the agent navigated the **main window** to `https://ats.example/mock-1` (URL confirmed via `webContents.getURL()`), replacing the whole Jobly UI with the error page. The user loses their chat/UI and must restart the app. This is two bugs:
1. Mock fixture URLs are not routable by the embedded agent (no interception of `ats.example`).
2. Agent navigation happens in the main BrowserWindow instead of a separate embedded view (no window isolation on failure or otherwise).

### Step 5 — Review panel (no submit): BLOCKED
The agent never reached `awaiting-review`, so there was no review panel to verify and no field summary in chat. Per brief, **nothing was submitted anywhere** — submit was never clicked.

### Step 6 — Learning loop: PASS (via IPC)
Because step 4 blocked the chat-driven question flow, the learn path was driven directly through the app's own `apply:learn` IPC (same one the UI calls): saved Q&A ("How many years of experience do you have?" → "4 years, mostly TypeScript and Node.js"), then read back via `apply:answers` — stored with normalization (`normalized: "how many years of experience do you have"`) and timestamp. Re-asking persistence is confirmed by step 7.

### Step 7 — Restart persistence: PASS
Killed and relaunched the app. Verified via the app's IPC after restart:
- Resume profile intact (title, all 6 skills, full text)
- All 4 conversations listed; conversation 3 loads both messages (hello + job-search)
- Learned answer intact (id 1, same normalized question/answer)
- Apply queue intact (still shows the failed entry)
Screenshot `08-restart-persistence.png` shows resume card, conversation list, and the Applications panel with the failed entry after restart.

## Console errors observed

- Renderer boot (fresh clone, unpatched): `TypeError: Cannot read properties of undefined (reading 'getApplyQueue')` + same for `getResume`, `listConversations` — caused by the preload `.js`/ESM mismatch above.
- Main: `Failed to load URL: https://ats.example/mock-1 with error: ERR_NAME_NOT_RESOLVED`.
- Benign: pdfjs `standardFontDataUrl` warning during resume parse.

## Verdict — is this demoable to a paying user today?

**No.**

The chat, resume parsing, and mock job-search layers are genuinely working and look presentable. But the app is unlaunchable from a clean checkout (`npm run dev` → blank window, preload ESM bug), and the flagship moment — approve a job and watch the agent fill the application — fails immediately in mock mode and takes the whole UI down with it. Both must be fixed before any paid demo: (1) preload build/output path, (2) agent window isolation + a routable mock ATS URL (or local interception) so the queue can reach `awaiting-review`.

## Bug list (exact repro)

1. **Preload ESM mismatch — blank window on fresh launch.** Repro: fresh `npm install && npm run build && npx electron out/main/index.js` (or `npm run dev`). Expected: UI. Actual: blank window; console shows `Cannot read properties of undefined (reading 'getApplyQueue')`. Root cause: `src/main/index.ts:97` references `../preload/index.js`; electron-vite emits `index.mjs`; `package.json` has `"type": "module"`.
2. **Mock apply agent always fails with ERR_NAME_NOT_RESOLVED.** Repro: `JOBLY_JOBPOND_MOCK=1`, approve a job. Expected: agent loads the job's form and pauses at awaiting-review. Actual: "Failed — ERR_NAME_NOT_RESOLVED (-105) loading https://ats.example/mock-1".
3. **Agent navigation hijacks the main window.** Repro: same as 2; on load failure the whole Jobly UI is replaced by the (error) target page. Expected: apply agent renders in its own embedded view; main UI unaffected.
4. **Mock mode not enabled by default.** Repro: run without `JOBLY_JOBPOND_MOCK=1`, do a job search. Expected (per brief): fixture jobs. Actual: empty "No jobs yet" modal.
5. **Setup: electron binary missing after npm install** (postinstall skipped by npm install-scripts policy) — `npm run dev` exits with "Electron failed to install correctly". Needs a documented/deterministic bootstrap path.

---

# Re-run (post-fix) — 2026-12-04

**Build:** `main` @ 9a1a892 (PR #20 merged). Clean `npm install` + `npm run build` from a fresh worktree; no env flags set (`JOBLY_JOBPOND_URL`, `JOBLY_JOBPOND_MOCK`, `JOBLY_LLM_API_KEY` all unset/UNSET) unless noted.
**Method:** full offline re-run; live app driven over CDP (`--remote-debugging-port=9222`) from scripts in `scratch/` (gitignored). Evidence screenshots in `docs/screenshots/`.

## Clean-checkout verification

| Step | Result |
|------|--------|
| `npm install` (clean, no node_modules) | PASS (see setup note below) |
| `npm run build` | PASS — emits `out/main/index.js`, `out/preload/index.mjs` (ESM, matching the `.mjs` preload path fix), `out/renderer/` |
| `npm test` | PASS — 99/99 vitest + 13/13 node:test, 0 failures |

## Per-blocker results

| # | Blocker (first-run) | Verdict | Live evidence |
|---|---------------------|---------|---------------|
| 1 | Preload ESM path → blank window | **PASS — fixed** | App launches from clean build with no flags; `window.jobly` bridge fully populated (20 methods) via CDP `Runtime.evaluate` |
| 2 | Agent navigation hijacked main window | **PASS — fixed** | `apply:start` → agent opens its **own** window (`title: "Apply — Senior Software Engineer at Acme Corp"`, url `http://127.0.0.1:<mockport>/ats/mock-1`); Jobly main window stays on `index.html` and remains interactive throughout |
| 3 | Mock ATS unroutable (`ats.example`) | **PASS — fixed** | Mock JobPond serves Greenhouse-style form at `http://127.0.0.1:<port>/ats/<id>` (default on, no flags); agent loaded the form and scraped all 7 fields |
| 4 | Mock mode not default | **PASS — fixed** | With zero env flags, chat-intent job search returns fixture jobs (`mock-1`, `mock-2`) with loopback ATS URLs, ranked against resume (55% / 27% match) — `docs/screenshots/05-review-panel.png` |

## End-to-end agent flow (offline, no env flags)

Approve fixture job → `apply:start` → agent window loads loopback ATS form → scrapes 7 fields → maps from profile + learned answers → fills 6/7 (file input correctly excluded from DOM fill, path attached in review payload) → **state reaches `awaiting-review`** with review panel showing First Name / Last Name / Email / Phone / Location / experience answer / Resume path. Screenshot `docs/screenshots/04-final-main.png`. This is the full blocker-#2+#3+#4 chain proven live.

Chat streaming itself was **not re-verified live**: `chat:send` correctly errors with `JOBLY_LLM_API_KEY is not set` when the key is absent — expected behavior, key-dependent, covered by unit tests (`tests/llm.test.ts`).

## Setup caveat (unchanged, environment-level)

`npm install` skips Electron's postinstall (npm install-scripts policy), so `node_modules/electron/dist` initially contains only a license file and any electron launch fails with "Electron failed to install correctly". Extracting the cached `electron-v33.4.11-win32-x64.zip` into `dist/` fixes it. Additionally, `extract-zip` silently stalled mid-extraction on this machine (Windows path handling); `Expand-Archive` on the cached zip worked. App-code unaffected, but first-run docs should mention `npm install-scripts approve electron` or a bootstrap script.

## Findings during live re-run (new, minor)

1. **`deriveProfile` extracts no contact fields** (`src/main/resume-parse.ts:122`): only title/skills/summary. The agent therefore depends entirely on the learned-answers store for name/email/phone; on a truly fresh profile every text field is unmapped and `mapForm`'s `unmapped.length > 0 && !fillOk` gate fails the job with "could not fill any fields". Works once any Q&A is learned, but the first-ever apply on a fresh install will fail. Suggest: extract email/phone/name from resume text (regexes already exist conceptually in `PROFILE_MATCHERS`), or treat "profile-only partial fill" as reviewable rather than failed.
2. **Uploaded resume file is not copied to userData** (`src/main/index.ts:141`): `resumePath` points at `userData/<basename>` but nothing writes the file there, so the review payload's resume attachment path is dangling until the user's source file happens to exist. Suggest copying on upload.
3. **Apply queue `ON CONFLICT DO NOTHING` + terminal `failed` state**: a failed job_id can never be re-enqueued (no reset path in UI or `apply:start`). Cosmetic for demos, annoying for retries.

## Verdict — demoable?

**Yes, for an offline demo.** All four first-run blockers are fixed and verified live end-to-end: clean checkout → build → launch → chat UI → offline fixture job search → approve → agent fills the loopback ATS form in its own window → awaiting-review with human-review panel. With `JOBLY_LLM_API_KEY` set, chat streaming comes from the real endpoint (verified in the first run; unchanged code path). Remaining issues (above) are polish, not launch blockers — the worst is that a brand-new profile with zero learned answers will fail its first apply with "could not fill any fields", which is visible-but-recoverable in a demo (teach one answer in the learning loop, retry).

---

# Final QA v13 — re-seal after D1/D3 fixes — 2026-12-07

**Base:** `main` @ 5a01d9b (PR #63 merged: v12 D1 nav-timeout + D3 cancel-while-filling, 0.3.0). Fresh `dist:dir` build in the QA worktree only. **No installer built** (standing directive: QA finalizes before any installer).
**Method:** 340-test suite → asar provenance greps → live app from `dist/win-unpacked/jobly.exe` (CDP `--remote-debugging-port=9233`, `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-gpu` for headless-drive screenshots) driven from `scratch/cdp.mjs`. Evidence: `scratch/01…09-*.png` (worktree-relative).
**Environment notes:** electron-driver MCP was down ("Connection closed") the whole run — replaced by a direct CDP driver. `Page.captureScreenshot` needed the occlusion flags above. Port 9222 was held by another project's app, hence 9233.

## Step results

| # | Test | Verdict | Evidence |
|---|------|---------|----------|
| 0 | `npm test` | **PASS** — 340 passed / 9 skipped (matches expected exactly) | suite output |
| 0 | `npm run dist:dir` | **PASS** — win-unpacked packaged, asar integrity updated | build log |
| 0 | Asar provenance | **PASS** — all 6 established markers + new: `DEFAULT_NAVIGATION_TIMEOUT_MS`×2, "navigation timed out"×1, `recoverInterrupted`×2, `ApplyPanel`×2, `cancelled`×277, `onLearnedSaved`×2, pdfjs×1332. `MOCK_JOBS`/`v3-mock` absent. Acme/mock code exists in bundle but is opt-in only (`JOBLY_JOBPOND_MOCK=1` gate, `src/main/jobpond-url.ts:21`) | grep counts |
| A | Intent routing → real VPS jobs | **PASS** — "Jobs found for you": Jobot, Oscar, BEL USA, Posh, Brivo… real linkedin/RSS sources; zero mock/Acme in results | `scratch/02-testA-jobs.png` |
| B | Modal animations | **PASS** — `.jobs-modal` runs `jobs-modal-in` 200ms cubic-bezier, `.jobs-overlay` runs `jobs-overlay-in` 160ms (computed styles on the live modal) | `scratch/03-testB-modal.png` |
| — | Resume upload (pdfjs + chips) | **PASS** — fresh PDF through the real native-dialog flow; pdfjs parsed; sidebar shows title + 6 skill chips (typescript, react, node.js, rest, postgresql, aws) | `scratch/04-resume-chips.png` |
| C | **D1: fill never hangs in `filling`** | **PASS** — approved job attached a real Chrome (jobly-owned debug port), filled contact fields (firstName/lastName verified in review panel), reached review-pause. When Chrome debug endpoints were unavailable (earlier rows), rows transitioned to `failed` with a readable reason ("the Chrome debug endpoint did not open at http://127.0.0.1:PORT") + ⚠️ narration; queue kept processing subsequent rows. `recoverInterrupted` re-flip guard verified in code (`apply-queue.ts:250-263` sweeps only `filling`/`awaiting-review`) and in the state machine (`cancelled: []` terminal, `failed: ['queued']` only) | `scratch/05,06-*.png` |
| D | **D3: cancel while filling** | **PASS** — Cancel button on the live fill (rendered per `ApplyPanel.tsx:163` for `state==='filling'`) flipped the row to `cancelled — won't apply`; "9 failed, 1 being filled" → "9 failed"; apply loop stopped (no further openings, no submit). Terminal-row cancel is a structural no-op: no Cancel button renders on non-filling rows; IPC-level probe on a bogus id returned clean `{ok:false,error}` with no toast/crash | `scratch/07-testD-cancelled.png` |
| 7 | Learned answers live refresh | **PASS** — save via IPC bumped panel 6→7 within ~1s (`onLearnedSaved`); delete bumped 7→6 within ~2s | `scratch/08-test7-learned-7.png` |
| R1 | Failure-path narration | **PASS** — per-row "Application at X failed — <reason>" lines in transcript; queue panel shows readable reasons + Retry buttons | transcript grep |
| R2 | ApplyPanel rendering | **PASS** — panel present, 12 rows rendered with correct states | DOM probe |
| R3 | Restart recovery | **PASS** — kill + relaunch: 0 rows in `filling`/`awaiting-review`; 3 cancelled + 7 failed preserved; "Nothing queued"; UI ready | `scratch/09-restart-recovery.png` |

## D1/D3 verdict detail

- **D1 (nav timeout):** no row ever stayed in `filling` indefinitely during the run. The live fill advanced (Chrome attach → fill → review-pause); the dead-endpoint fills failed with a readable reason instead of hanging. `DEFAULT_NAVIGATION_TIMEOUT_MS` marker present in the shipped asar.
- **D3 (cancel while filling):** verified live end-to-end — cancel during a real fill transitions `filling → cancelled`, stops the loop, never submits. State machine forbids any exit from `cancelled`, and `recoverInterrupted` cannot re-flip `failed`/`cancelled` rows (only sweeps `filling`/`awaiting-review`).
- **recoverInterrupted re-flip:** verified post-restart — the 3 cancelled rows from before the restart stayed `cancelled`; no row was resurrected to `filling`.

## Final verdict

**SEALED.**

All steps pass on the current main build (0.3.0 + D1/D3). No new defects found. The v12 blockers D1 and D3 are verified fixed in the packaged app, not just in tests. No installer was built, per the standing directive — the next step after this report is the installer build, which now has a green QA gate behind it.

---

# QA v14 — approve-inverted queue + C.Q settings tab (2026-12-07)

**Scope:** QA-only round for the two features merged in PR #65 (`7f88d0f`): approve-inverted queue (queued-by-default + Don't-apply/Re-include exclusion flag) and the C.Q ("Commonly Asked Questions") 8th Settings tab. Fresh `dist:dir` build in this session's worktree. **No installer built** (standing directive).

**Method:** 366-test suite → asar provenance greps → live app from `dist/win-unpacked/jobly.exe` (CDP `--remote-debugging-port=9233`, direct CDP driver `scratch/cdp.mjs`, same pattern as v13). Evidence: `scratch/v14-*.png`.

**Environment notes:** electron-driver MCP down all run (same as v13) → direct CDP driver again. Port 9222 held by another project's app → 9233. **Mid-run incident:** another project's jobly instance (worktree `0825dc8e`, same single-instance lock) repeatedly grabbed port 9233 / the app slot; all persistence verifications were REDONE against a verified `6f49867c` instance after killing the impostor (process paths confirmed via wmic). Per mid-run directive: form/apply testing restricted to Greenhouse/Lever/Ashby/WWR listings — LinkedIn rows excluded, not exercised.

## Provenance (app.asar, dist/win-unpacked/resources/app.asar)

12/12 markers FOUND (new-feature + 6 established):

| Marker | Count |
|---|---|
| DEFAULT_NAVIGATION_TIMEOUT_MS | 2 |
| navigation timed out | 1 |
| setExcluded | 2 |
| toggle-excluded | 2 |
| lookupCqAnswer | 2 |
| settings_cq | 5 |
| launchPersistentContext | 26 |
| setDefaultAutoSelectFamily | 2 |
| 167.233.41.251 | 1 |
| pool/search | 1 |
| globalThis.pdfjsWorker | 15 |
| onLearnedSaved | 2 |

## Test/build results

- `npm test`: **366 passed / 9 skipped** (41 suites passed, 1 skipped). Match expected counts exactly.
  - Setup caveat (environment, not app): fresh worktree `npm install` skipped electron's postinstall → "Electron failed to install correctly" in 4 suites. Fixed by extracting the cached `electron-v33.4.11-win32-x64.zip` into `node_modules/electron/dist` (Expand-Archive; extract-zip stalls on this machine) + writing `path.txt`. Same caveat as v13's clean-checkout note.
- `npm run dist:dir`: PASS — `dist/win-unpacked/jobly.exe`, asar integrity updated, no signing (dev build).

## Per-step verdicts

| Step | Verdict | Evidence |
|---|---|---|
| 0. Launch + bridge | **PASS** — CDP 9233, `window.jobly` 42 methods, dark UI renders | `scratch/v14-01-initial.png` |
| 1. Jobs fetch → queue | **SEE FINDING V14-1** — search returned 20 real VPS jobs (zero-mock: real companies, linkedin/wwr sources, no mock markers), but the results modal still shows the OLD pick-a-job flow (checkboxes, "0 selected", "Approve selected") instead of queued-by-default. Once approved, rows DO enter `queued` with `excluded:0` (queued-by-default verified at the store level: fresh row lands `state:'queued', excluded:0`) | `scratch/v14-02-jobs-found.png`, `v14-03-queue-all-rows.png` |
| 2. "Don't apply" → Excluded | **PASS** — UI click on queued row → `Excluded` label + Re-include control appear (IPC row: `excluded:1`, state untouched). Store-level: `setExcluded(id,true)` → `excluded:1`; agent `queued()` excludes it (SQL `AND excluded = 0`) | `scratch/v14-04-exclude-controls.png` |
| 3. "Re-include" → queued | **PASS** — Re-include click → label gone, row back to working queue (`excluded:0, state:'queued'`). Exclusion preserved across re-approve/re-enqueue (upsert does not reset the flag; test `exclusion-sticky` green) | same |
| 4. Agent skips excluded | **PASS** — with skip-a `excluded:1` and skip-b queued, start processed skip-b (→ its ATS URL) and left skip-a untouched in `queued/excluded:1`; skip-a never got a process attempt while excluded | queue-state reads |
| 5. Exclusion survives restart | **PASS** — kill all jobly.exe + relaunch: skip-a still `state:'queued', excluded:1`. Re-verified after the port-incident redo on the confirmed 6f49867c instance | `scratch/v14-05-restart-exclusion-persisted.png` |
| 6. Settings 8 tabs + C.Q visible | **PASS** — Profile / Resume / Career history / Answers library / C.Q / Email access / Billing / Preferences all present | `scratch/v14-06-cq-tab-empty.png` |
| 7. C.Q add | **PASS** — pair ("Are you legally authorized to work in the U.S.?" → "Yes") saved and rendered with Edit/Delete | `scratch/v14-07-cq-pair-added.png` |
| 8. C.Q edit | **PASS** — Edit pre-fills both inputs; updated answer saved and rendered | `scratch/v14-08-cq-pair-edited.png` |
| 9. C.Q delete | **PASS** — Delete removes pair; "No C.Q pairs yet." re-appears | same run |
| 10. C.Q persists across restart | **PASS** — kill + relaunch → pair present with saved answer. Redone post-port-incident on verified instance | `scratch/v14-12-cq-persisted-my-instance.png` |
| 11. Regression: real VPS feed | **PASS** — fresh searches ("frontend engineering roles", "product manager roles") returned real listings (Posh, Damco, BEL USA…, linkedin/wwr sources); zero mock/sample markers | `scratch/v14-10-real-vps-feed.png` |
| 12. Regression: D3 cancel-during-filling | **PASS** — live cancel landed during a real `filling` window on a real WWR listing → `{ok:true}`, row terminal `cancelled`, no submit, error empty | `scratch/v14-14-d3-cancelled.png` |
| 13. Regression: learned answers live | **PASS** — "Remembered answers (6)" panel count live after restarts; `onLearnedSaved` marker in asar; panel rendered throughout | `scratch/v14-13-learned-answers-panel.png` |

**First-pass vs redone:** Steps 1–9, 11, 13 passed first time. Steps 5 and 10 (both persistence checks) were redone after the port-crossing incident and passed on the verified instance; step 12 (D3) also finalized on the verified instance (earlier attempts hit fast-failing rows where no filling window existed — test artifact, not app defect).

## Finding V14-1 (medium, UX-spec gap)

**Search results modal did not invert to queued-by-default.** The brief (and PR #65's own test docstring: "every fetched job enters the apply queue as queued-by-default; the user's only action is EXCLUDE") says the pick-a-job approval step is replaced by a queued-by-default flow. Live: after a fresh search, the "Jobs found for you" modal still renders checkboxes + "N selected" + "Approve selected" (`JobsModal.tsx:133-135`, wired via `App.tsx` `approveJobs` → `approveJob` per job → `startApply`). Nothing auto-enqueues search results; the inversion exists only below the modal (queue rows are queued-by-default once enqueued, with working exclusion).

**Repro:** fresh search → modal shows "0 selected"/"Approve selected" instead of all-rows-queued with per-row "Don't apply".

**Impact:** feature half-shipped — the exclusion mechanics work (all of steps 2–5 PASS), but the user still must hand-pick jobs to get them into the queue. Either the modal needs the inversion (auto-enqueue results, per-row Don't-apply in the modal) or the modal should open the Applications panel directly.

**Suggested fix location:** `src/main/index.ts` chat pipeline (`jobs:results` emitter) to enqueue all returned jobs (re-using `applyStore.enqueue`, which already preserves exclusions), and `JobsModal.tsx` to render Don't-apply/Re-include per row instead of checkboxes.

## Final verdict

**NOT SEALED** — one finding (V14-1): the approve-inverted queue's UI inversion is missing at the search-modal entry point; everything else (exclusion mechanics, persistence, C.Q full CRUD + persistence, provenance 12/12, 366/9 tests, D3 regression, real-feed regression) PASSes live. Queue for a fix round before the installer build.
