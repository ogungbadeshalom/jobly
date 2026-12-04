# Jobly — First-Run QA Report

**Date:** 2026-12-04 · **Tester:** automated first-run user test (CodeDen agent session)
**Build:** `main` @ 97aaeb6, built with `npm run build`, run as packaged app (`npx electron out/main/index.js` with `JOBLY_LLM_API_KEY` injected via env, `JOBLY_JOBPOND_MOCK=1` for fixture jobs).
**Test resume:** generated `test-resume.pdf` (Shalom Ogungbade — Software Engineer; TypeScript, Node.js, React, PostgreSQL) — content verified extractable with the same pdfjs parser the app uses.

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
