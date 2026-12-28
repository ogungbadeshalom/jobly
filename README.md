# jobly

jobly is a Windows-first desktop AI chat app for job applications. You chat ("find me software engineering roles to apply for"), the assistant sources real jobs from the project's JobPond service, shows them in a review modal, and — after you approve — an embedded Chrome automation agent applies for them on your own machine, using your own browser sessions.

**Local-first privacy:** your resume, parsed profile, learned answers, and application history never leave your PC. The VPS serves only the job pool and app config — it never sees your personal data. Licensing is validated **locally** (offline signed keys — no license server, no phone-home).

## Target platform

- **Windows only** (Electron desktop app). macOS/Linux ports come later.
- No API keys, config, or terminal use required for end users.

## How it works (high level)

```
Chat UI (renderer)
   │  IPC
   ▼
Main process ──── JobPond client ──── JobPond (VPS, public ATS APIs)
   │                                     (Greenhouse / Ashby / Lever)
   ▼
Jobs review modal  →  user approves
   ▼
Embedded Chrome automation agent  →  applies on the user's machine
```

1. **Chat UI** streams messages (fork of the faster-chat base (MIT) — chat streaming, SQLite persistence, memory).
2. **Main process** handles job search via a JobPond HTTP client; fit-scoring runs client-side.
3. **Jobs modal** lets the user review matches before anything is submitted.
4. **Automation agent** (embedded Chrome) applies after approval, gradually earning autonomy — early runs pause for approval more often.

The LLM backend is a hard-coded OpenAI-compatible endpoint — not user-configurable, by design.

## What was stripped from the faster-chat fork

RAG knowledge bases, image/video generation, themes, and white-labeling — per the vision, these are out of scope and removed from the base.

## Documentation

- [docs/JOBLY-USER-GUIDE.md](docs/JOBLY-USER-GUIDE.md) — the user guide: install, first run, applying, the ledger, settings, troubleshooting.
- [docs/architecture.md](docs/architecture.md) — module boundaries and the chat UI ↔ main process IPC contract.
- [docs/DESIGN-auth-and-licensing.md](docs/DESIGN-auth-and-licensing.md) — the auth/licensing design (v1.0: offline signed license keys, no backend).

## Build installer (Windows)

Prereq: `npm install` (installs electron-builder).

1. Copy `resources/jobly.env.example` to `resources/jobly.env` and put the real key in it:

   ```
   JOBLY_LLM_API_KEY=<your key>
   ```

   This file is gitignored — it will never be committed. The packaged app reads it at launch (env var `JOBLY_LLM_API_KEY` still takes precedence if set).

2. Build the unpacked app (fast, for verification):

   ```
   npm run dist:dir
   ```

   Output: `dist/win-unpacked/jobly.exe` — run this directly to test.

3. Build the NSIS installer:

   ```
   npm run dist
   ```

   Output: `dist/jobly Setup 0.1.0.exe` (name follows `productName` + version).

Both commands run `electron-vite build` first, then electron-builder. Config lives in `package.json` under the `build` key (appId `com.jobly.app`, x64, NSIS target).

## JobPond modes

The job-search backend has two modes:

| Mode | When | Behaviour |
|------|------|-----------|
| **Mock** (default) | `JOBLY_JOBPOND_URL` unset (or `JOBLY_JOBPOND_MOCK=1`) | App starts a local loopback server (`src/main/mock-jobpond.ts`) serving fixture jobs and Greenhouse-style application form pages, so search *and* the apply agent work fully offline. Force off with `JOBLY_JOBPOND_MOCK=0`. |
| **Live** | `JOBLY_JOBPOND_URL=http://167.233.41.251:3120` (or unset — it's the default) | Search hits the real JobPond VPS on **:3120**. Fixture URLs are replaced with real ATS pages the embedded agent can load. (:8787 is the local mock port only.) |

### URL resolution and fallback chain

The JobPond base URL is resolved by `resolveJobPondUrl()` (`src/main/jobpond-url.ts`), used by every JobPond caller in the main process:

1. `JOBLY_JOBPOND_MOCK=1` → the local loopback mock server at the **actually bound port** (`startMockJobPond` binds an ephemeral port and writes it to `JOBLY_JOBPOND_URL`; before the mock has started, the legacy fixed port `http://127.0.0.1:8787` is used — issue #282 D1)
2. `JOBLY_JOBPOND_URL` set → that URL
3. neither set → the production default: `http://167.233.41.251:3120` (the live JobPond VPS, `/healthz` for status)

### Pool-mark writes

`POST /pool/mark` on the VPS is an authenticated write endpoint. Set `JOBLY_POOL_MARK_TOKEN` (see `resources/jobly.env.example`) and the client sends it as `Authorization: Bearer <token>`; without a token the header is omitted and the VPS rejects the write.

## Out of scope

- macOS/Linux support (Windows-first)
- LinkedIn scraping or any platform that prohibits automation — job sources are public ATS APIs via JobPond only
- Multi-user accounts / social features
- RAG, image/video generation, themes, white-labeling
- Storing resumes or answers on the VPS
- Changing the LLM provider or making it user-configurable

## Automation honesty

The apply-er v2 drives a **real Chrome browser** (not Electron's internal window) via `playwright-core`, so the app you watch is the same browser a human would use — real window, real fingerprint, real keyboard-driven filling.

### Browser requirements and fallback chain

- **Chrome** (installed) is used if present — preferred channel.
- **Edge** (`msedge`) is the fallback if Chrome is not installed.
- **Bundled Chromium** is the last resort; if neither Chrome nor Edge is installed, run `npx playwright install chromium` once. The chat shows a status line telling you which browser is in use.

### Persistent profile

The agent launches Chrome with a dedicated profile directory under the app's user-data folder (`chrome-profile`). Site **logins and cookies persist across restarts** — sign in to a job board once inside the agent's Chrome window and later applications start already authenticated.

### File uploads

Unlike the old Electron-window path, v2 attaches your resume to file inputs natively via Playwright's `setInputFiles` — the "file inputs must be attached natively" stub is gone.

### Not a stealth product

The agent uses **input realism** (human-paced mouse movement, typing jitter on short identity fields, human reading pauses between form pages) and **one automation-flag mitigation** (`--disable-blink-features=AutomationControlled` on the spawned browser). It still runs your real Chrome with its real fingerprint, stays fully user-visible, and makes **no attempt to actively evade anti-bot detection** beyond that. It fills structured application forms, pauses for your review before submitting, and stores everything (resume, learned answers, application history) locally on your machine. (Posture updated 2026-12-21, owner-approved.)

### CAPTCHA handling

CAPTCHAs are attempted automatically: the self-hosted OhMyCaptcha solver runs FIRST (free — the owner’s VPS deployment, configured via JOBLY_CAPTCHA_SOLVER_URL), and the built-in 2Captcha solver is the paid fallback (the key ships with the app — no setup on your side; standard solve fees apply). The solver that produced the token is recorded in the job’s log. When no token can be obtained — no key, a solver error, or a captcha class the solver can't crack (e.g. some enterprise checkbox widgets) — Jobly **skips that job**: the row moves to **Skipped** in the Applications ledger with the reason recorded (the captcha class and what was tried), and the run continues with the next job. Nothing parks and nothing is submitted without a token. You can always apply manually on the company site.

### Licensing

jobly v1.0 uses **offline license keys** — no license server, no account, no phone-home. Paste your key in **Settings → Billing → License key → Activate**; it is verified locally (a machine-bound Ed25519 signature check) and stored encrypted on your machine. The Billing tab shows the licensee, the expiry, and the trial state. When the license gate is enabled, the apply automation requires a valid license (or an active trial) — browsing and chat stay free. Keys are generated and issued by the maintainer.

### Resume tailoring

Optional (off by default — flip **Settings → Preferences → Tailor my resume per application**): before each application, jobly tailors your resume to that job's description — sections reordered, matching skills emphasized, the summary adjusted — and the **tailored document is what attaches and what the review gate shows**. Your original resume file is never modified, and the tailoring is strictly constrained: it can only reorder, emphasize, and rephrase what's already in your resume — invented experience is rejected automatically, and if tailoring fails for any reason the original resume attaches and the review notes it.

## Protected areas

The following are **out of bounds for ordinary PRs** — changes here require explicit approval:

- `**/auth/**`
- `**/migrations/**`
- `.github/workflows/**`
- `LICENSE`
- `payments/`, `licensing/`, pricing tiers and credit amounts
- The LLM endpoint, model name, and API key handling (never in the repo — env/config only, injected at packaging)
- VPS/JobPond deployment and server infrastructure
- Anything that sends user PII off-device

## Contributing

Small, well-tested changes only. Every behaviour change ships with tests; CI must be green before merge, and the Electron app must build and launch on Windows before any feature PR merges. See [docs/architecture.md](docs/architecture.md) before starting feature work.
