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

# FINAL QA v12 — v2 Seal Test

**Date:** 2026-12-07 · **Tester:** CodeDen agent session (v12 seal run)
**Build:** fresh `npm run dist:dir` off current `main` (worktree 49a9434c, branch `codeden/final-qa-v11-v2-seal-49a9`), driven as packaged `dist\win-unpacked\jobly.exe --remote-debugging-port=9232`.
**Provenance:** all 6 markers present in `dist/win-unpacked/resources/app.asar` — `launchPersistentContext` (×25), `setDefaultAutoSelectFamily` (×2), `167.233.41.251` (×1), `pool/search` (×1), `onLearnedSaved` (×2), `connectOverCDP` (×26). **Correct build.**

## Environment blockers (not app bugs)

1. npm install-scripts policy blocked the electron postinstall on fresh install; `node node_modules/electron/install.js` manually + writing `node_modules/electron/path.txt` fixed it. Same class as the v11 blocker — first-run docs should cover it.
2. QA harness notes (do not affect end users): CDP screenshots of an occluded Electron window hang until the window is minimized/restored once; native file dialogs cannot be driven from CDP and were driven via SendKeys.

## Per-step verdicts

| # | Step | Result | Evidence / notes |
|---|------|--------|------------------|
| 1 | `npm test` + build + 6-marker provenance | **PASS** | node: 14/14, vitest: 331 passed / 8 skipped (40 files, 0 failed). All 6 markers found. |
| 2 | Launch win-unpacked exe, dark Linear-clean UI | **PASS** | `scratch/step2-launch.png`. Startup recovery lines: "recovered 1 interrupted application(s)", "swept 2 stale loopback application(s)". |
| 3 | Test A — intent routing to /pool/search + VPS jobs | **PASS** | "find me software engineering roles to apply for" → status narration ("I searched the job feeds and found 20 roles…") + jobs modal with REAL VPS listings: Jobot, Brivo, Arkana Laboratories, Posh, Motion Recruitment, Hillwood, Cognizant, ServiceNow, Autodesk, Smartsheet, ZoomInfo, Travelers, Maven Clinic. **Zero Acme Corp. Zero refusal.** `scratch/step3-testA.png`, `scratch/step4-testB-modal.png`. |
| 4 | Test B — modal fade/slide entrance | **PASS** | Live DOM: `.jobs-overlay` runs `jobs-overlay-in` (160ms ease-out fade); `.jobs-modal` runs `jobs-modal-in` (200ms cubic-bezier(0.16,1,0.3,1) fade + translateY(14px) scale(0.98)). `src/renderer/styles.css:130-148`. |
| 5 | Resume upload (pdfjs D1 fix live) | **PASS** | Fresh upload of generated `test-resume.pdf` through the real native dialog → skill chips typescript/react/node.js/rest/postgresql/git, title "Software Engineer", file name shown; `resume.db` mtime updated at parse time (fresh pdfjs parse, no stale data). |
| 6 | Test C — approve → real Chrome CDP-attach → fills | **PARTIAL → DEFECT** | See defects D1–D3 below. |
| 7 | Test D — cancel path | **PARTIAL → DEFECT** | See defect D3. |
| 8 | Test 7 — learned answers (B2 onLearnedSaved wiring live) | **PASS** | `learnAnswer("QA v12 seal test - favorite editor?", "Neovim")` → `{ok:true}`; renderer `onLearnedSaved` listener fired; Settings "Remembered answers" count refreshed immediately 5→6 and expanded panel shows the new entry. |

## Test C/D findings (defect list)

- **D1 (major, reproducible): queue-wide "filling" deadlock after CDP-attach navigation stall.** Approving Cognizant ("Senior Software Engineer – Node.js, TypeScript & Apigee") with the apply gate satisfied: `startApply` → `{ok:true,started:true}`, row created and reached `filling`; a REAL `chrome.exe` process launched via CDP-attach (verified via `tasklist` — **the B1 profile-lock failure is gone**; no `launchPersistentContext: Opening in existing browser session` on the new attempt). The attached Chrome opened `Untitled - Google Chrome` and sat on the LinkedIn job URL (auth/redirect wall). The job then stayed `filling` for 15+ minutes with no progress, and **the startup recovery sweep had already flipped every other interrupted row to `filling` at the same timestamp (10:29:19)** — 9 rows stuck simultaneously. The apply agent appears to wait indefinitely on page navigation with no timeout.
- **D2 (minor): stale pre-existing failures only.** All `launchPersistentContext` profile-lock failures in the Applications panel are rows from previous QA sessions (2026-12-06, before this build). No new row reproduced that failure in this run — B1 fix confirmed live.
- **D3 (major): Cancel unavailable in `filling` state.** `cancelApplication(60)` returns `{ok:false, error:"job 60 is not awaiting review"}` and the UI shows no Cancel affordance on a `Filling…` row. Combined with D1, a stuck job cannot be cancelled — it blocks re-approval (dedupe) and never reaches awaiting-review. Cancel→queued→re-approve cycle untested end-to-end because no job could reach `awaiting-review` in this run (LinkedIn auth walls on the test jobs; not an app-code failure on its own, but the missing timeout is).
- **Field-fill check (informational):** not reachable in this run — every real ATS reached required LinkedIn sign-in first, so no field map was exercised. The earlier Chime/EnableComp Chrome windows (10:54, from a prior session's runs) show real ATS pages DO open on other jobs.

## Other observations

- Apply gate works as designed: applications blocked until profile name+email and email access configured; banner + `checkApplyGate` consistent. QA unblocked it with dummy profile + dummy IMAP creds (no real mail touched).
- `learnAnswer` signature is `(question: string, answer: string)`; calling it with an object throws `TypeError: q.toLowerCase is not a function` — renderer always calls it correctly, but the preload JSDoc could be clearer (nit).
- Console: no renderer errors observed during the session (probe returned none).

## Verdict — v2 SEALED?

**NOT SEALED — two blockers to fix before seal:**

1. **D1:** apply agent needs a navigation timeout (e.g. 60–90s) that transitions a `filling` job to `failed` with a narration line, instead of hanging forever.
2. **D3:** Cancel must be available in `filling` state (or a stuck job must return to a cancellable state automatically).

Everything else in the v2 scope works live: real-VPS search via `/pool/search` (PR #46/#45), modal entrance animation, pdfjs resume parse (D1 fix), CDP-attach real-Chrome launch (B1 fix — profile-lock failure NOT reproduced on new attempts), and the B2 `onLearnedSaved` immediate panel refresh. Screenshots: `scratch/step2-launch.png`, `scratch/step3-testA.png`, `scratch/step4-testB-modal.png`, `scratch/step5-resume.png`, `scratch/step5-resume-card.png`, `scratch/step8-learned-answers.png`.
