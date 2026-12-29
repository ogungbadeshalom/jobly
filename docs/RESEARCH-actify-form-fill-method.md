# RESEARCH: How Actify actually fills job forms (deep static-analysis pass, issue #511)

**Date:** 2026-12-29 · **Target:** `Desktop\REA ACTIFY` (read-only) + the installed Actify app (read-only)
**Verdict: the method IS recoverable.** The first pass (PR #503) failed because the extraction folder is
missing Actify's fill engine and everything in it is string-array obfuscated. This pass (a) wrote a static
decoder for the obfuscation, and (b) located the real installed app, whose packaged `auto/` folder ships
the vendor's own engineering docs, the bridge source, and 74 per-ATS field-map files.

Every path below is relative to one of these roots (never written to, nothing executed):

- `EXTRACT` = `C:\Users\NEW USER\Desktop\REA ACTIFY\actify-extracted` (the owner's extraction — incomplete)
- `INSTALL` = `C:\Users\NEW USER\AppData\Local\Programs\actify` (the real installed app v2.1.75)
- `DEC` = decoded copies of obfuscated files, produced by this session's decoder into the jobly worktree at
  `actify-analysis/decoded*/` (obfuscated originals are single-line; cite byte offsets where noted)

---

## 1. What the REA materials actually are

- `rea/` is **not** Actify code — it is the full source of [`rea-agents`](https://github.com/morluto/rea),
  a third-party reverse-engineering CLI ("Reverse engineer anything from your terminal or agent",
  `rea/package.json` lines 2-11). It is the *tool* someone ran against Actify.
- `actify-rea-stderr.log` is the stderr of that run: `npx -y rea-agents@latest analyze-javascript` which
  died during "Processing 21297 selected application files" (log lines 9-14). The REA run never got past
  inventorying `actify-extracted/node_modules` (22,759 files, most of them Babel helpers).
- `actify-evidence.json` is **0 bytes** — the run produced nothing.

## 2. The obfuscation (why greps found nothing)

All 102 JS files in `EXTRACT\dist-electron\` and 17 renderer chunks in `EXTRACT\dist\assets\` use
javascript-obfuscator **string-array encoding**: every string literal is base64(+URI) encoded into a
rotated array, indexes resolved by a decoder function. English greps (`nationality`, `dropdown`, …)
return zero hits on the raw bytes.

This session wrote a static decoder (`actify-analysis/decode.mjs`, in the jobly worktree): extracts the
string array, recovers the rotation by brute-forcing the checksum IIFE (the only step that "runs" anything
is arithmetic on integers — no target code is ever executed), then substitutes literals. **Result: 102/104
main-process files and 17/28 renderer chunks fully decoded** (the failures are unobfuscated vendor bundles
and plain preloads). Decoded copies live in the worktree for every claim below.

## 3. Actify's real architecture (evidence-backed)

```
┌─ Electron main (obfuscated) ──────────────────────────────────────────┐
│  loopback HTTP server :19532-19541  ←→  Chrome EXTENSION (job capture)│
│  WebSocket server (ephemeral port)  ←→  Python agent (the FILLER)     │
│  window pin/lock/raise, OTP scrapers, job answers store, site limits  │
└───────────────────────────────────────────────────────────────────────┘
        │ spawns: managed venv → python run_automation.py
        │         (packaged build: Nuitka-compiled run_automation.exe, 258 MB)
        ▼
┌─ Python agent (INSTALL\resources\app\auto\) ──────────────────────────┐
│  nodriver (CDP, undetected Chrome) + humanmouse/ + humantyping/       │
│  per-board clients ← BaseClient ← mappings/<Client>_mappings.json     │
│  parser/ (DOM→WebElement), captcha/ (backend-proxied solvers)         │
│  clients/universal/ = LLM fallback ("Holo" model via backend proxy)   │
└───────────────────────────────────────────────────────────────────────┘
```

### 3.1 Job capture: a Chrome extension, not scraping
- The Electron main runs a loopback HTTP server on candidate ports `0x4c4c..0x4c55` = **19532–19541**
  (`extension-listener.js`, decoded; `CANDIDATE_PORTS`). Endpoints: `/v1/handshake` (returns a random
  `SESSION_TOKEN` + endpoint map), `/add-jobs`, `/dismiss-job`, `/clear-extension-jobs`, `/v1/events` (SSE),
  `/v1/jobs-snapshot` (`handleRequest` in the decoded file).
- The client is a **Chrome Web Store extension**: baked allowlist ID
  `kfnmkagdkmjfkjbhkofjghegklpplpme` (`security/ext-allowlist.js`, decoded — `BAKED_ALLOWED_EXT_IDS`),
  validated against `chrome-extension://` origins. The extension is *not* bundled in the app; it captures
  job URLs from boards the user browses and POSTs them to `/add-jobs`.
- 25 supported board regexes ship in `dist-electron/supported-boards.js` (decoded): linkedin, indeed,
  greenhouse, ashby, workday, workable, bamboohr, breezy, pinpoint, dover, naukri, yc_workatastartup,
  glassdoor, ziprecruiter, jobvite, apple, smartrecruiters, icims, rippling, recruitee, ats-rippling
  custom domain, generic gh_jid, generic numeric, generic slug, generic boards path.

### 3.2 The filler is a Python agent driven over CDP
The vendor's own doc ships in the installed app: `INSTALL\resources\app\auto\CLAUDE.md` — quote
(line 1-7, 15-27):

> "Electron spawns this as a child process (`run_automation.py`, or the Nuitka binary in packaged builds).
> It drives a real Chrome over **CDP with nodriver**, using **human-like mouse and typing**, and fills job
> applications. … Every client subclasses `clients/base_client.BaseClient`, which holds the shared behavior
> (question answering, resume uploads, status events to the UI, …). Each `clients/<board>.py` implements its
> board's flow. … Field maps: `mappings/<ClassName>_mappings.json`, loaded by `BaseClient` by class name.
> … `clients/universal/` is the **LLM fallback agent** for unmapped ATSes. It calls the **Holo model through
> the backend proxy** (`{BACKEND_URL}/actify/v1/`), so no model key ships in the app. Non-English jobs are
> never routed to it on purpose. … `parser/`: DOM → `WebElement` model. … `captcha/`: solvers, **proxied
> through the backend**. … `humanmouse/`, `humantyping/`: human-like input."

Supporting evidence:
- `requirements.txt` (`auto/requirements.txt`): `nodriver==0.50.99` (pinned, with their own
  `nodriver_patches.py` — line 26-29), `openai==2.38.0` (line 31), `mss==10.2.0` (screenshots, line 25),
  `beautifulsoup4`+`lxml` (DOM parsing), `imap-tools` (mailbox OTP), `huggingface_hub` "Trajectory recording
  + upload (clients/universal/trajectory_recorder.py)" (line 53-56).
- The packaged binary: `INSTALL\resources\python-bin\run_automation.dist\run_automation.exe`, **258,131,456
  bytes**, Nuitka-compiled CPython 3.13 (`python313.dll` alongside). The Python *source* of the fill engine
  does not ship — only `bridge.py.orig` (271 KB, readable), the mappings, and the CLAUDE.md above.

### 3.3 How Electron launches and talks to the agent
- Renderer builds the launch env and calls `automation.start(sessionId, "run_automation.py", [], env)`
  (decoded renderer chunk `career-agent-ClSvkdpC.js`; the literal `'run_automation.py'` is visible even in
  the obfuscated original). The env contract (`qC` function, decoded chunk, byte offset ~918601):
  `JOBS_DATA` (JSON job list), `USER_DATA` (JSON full profile incl. credentials, experiences, educations,
  projects, awards, certifications, publications, references), `RESUME_PATH`, `CV_PATH`,
  `TRANSCRIPT_PATH`, `PORTFOLIO_PATH`, `BEARER_TOKEN` (Firebase ID token → agent can call the backend),
  `TAILOR_RESUME`, `TAILOR_COVER_LETTER`, `RESUME_ID`, `BROWSER_TYPE`, `BROWSER_PATH`, `USER_DATA_DIR`,
  `WORKER_COUNT`, `LOOP_MODE`, `CONVERSATION_ID`, `APPLY_TARGET`, `SUCCESS_TARGET`,
  `PRIOR_SUCCESS_JOB_IDS`, `WORKFLOW_MESSAGE_ID`.
- The user's **real Chrome profile** is used: main detects chrome/chromium/edge/brave installs, scans
  profiles, checks profile locks (`browser-profile-parser.js`, `chrome-profile-lock.js` decoded; preload.js
  `browser.*` API lines 146-172) — `USER_DATA_DIR` is passed to the agent.
- venv bootstrap in the main process (`automation-manager.js`, decoded): `python -m venv
  <userData>/automation-venv` → `ensurepip --upgrade` → `pip install -r auto/requirements.txt`, with a
  requirements-hash cache. The `auto/` folder is located by candidate list `app.getAppPath()/auto`,
  `__dirname/../auto`, `cwd()/app/auto`, `resourcesPath/app/auto`, validated by the presence of
  **`run_automation.py`, `requirements.txt`, `bridge.py`, `mappings/`** (`initializeAutoFolderPath`,
  decoded, byte offset 27860).
- The agent connects back to a **WebSocket server** the main process opens on an ephemeral localhost port
  (`new WebSocketServer({'port':0x0,'host':'127.0.0.1'})`, decoded automation-manager.js) with a
  `bridge_authenticated` handshake (5 s ack timeout, `bridge.py.orig` line 33).

### 3.4 The bridge protocol (what the agent reports and asks)
Inbound (renderer→agent), `bridge.py.orig` lines 56-77: `stop`, `ping`, `stop_agent`, `add_agent`,
`skip_job`, `retry_job`, `add_jobs`, `finish_loop`, `otp_response`, `password_response`,
`dialog_response`, `auth_token_response`, `tune_in`, `resume_agent`, `raise_browser`, `remove_job`,
`override_site_limit`.
Outbound (agent→renderer), `preload.js` lines 4-19 (unobfuscated, exact list):
`incorrect_login`, `correct_login`, `password_updated`, `password_reset`, `report_resume`, `report_cv`,
`already_applied`, `expired`, `limit_reached`, `job_details`, `agent_complete`, **`get_otp`**,
**`get_password`**, **`get_auth_token`**, **`show_dialog`**, `dismiss_dialog`, `job_email`,
`batch_exhausted`, `job_requeued`, `agent_stopped_early`, `disk_full`, `job_log`, `job_removed`,
`notice`, `site_limits` — plus `status`, `reasoning_trace`, `error`, `complete`, `exit`, `job_result`,
`sessions` (preload.js lines 666-714).
→ The agent **asks the human** for OTPs, site passwords, and confirmations mid-run, and streams LLM
`reasoning_trace` events to the UI (decoded `CareerAgent-P3l69aA6.js` renders them). OTP autofill exists:
`imessage-otp-scraper.js` and `apple-device-otp-scraper.js` (macOS, Full-Disk-Access-gated; preload.js
lines 338-348).

### 3.5 The answer/learning model
- `job_answers.json` per account (`job-answers-store.js`, decoded): `{jobs: {<jobId>: {company, title,
  updated_at, answers: [{question, input_type, answer, source, at}]}}}`, **60-day retention**
  (`JOB_ANSWERS_RETENTION_DAYS = 0x3c`). The Python agent writes it; the UI reads it back per job
  ("Questions the agent answered for one job, for the analytics job overlay", preload.js line 355-358).
- The analytics UI normalizes widget kinds (decoded `CareerAgentAnalytics-B-frl6Nm.js`):
  `input/text/textarea → written`, `select/select2/selectized/menu → dropdown`,
  `yesno → choice`, `checkbox/multiselect/pill → checkbox`, `date → date`, else `other`.
  **select2/selectized are first-class citizen names** — the agent reports per-field widget types.

### 3.6 Site limits + caps (anti-ban plumbing)
- The agent reports rate limits to the run card: `{site, siteLabel, kind, reason, until, overridable}`
  (max 50 entries; `site-limits.js`, decoded) and the user can lift one live
  (`override_site_limit`, `buildOverrideSiteLimitMessage`).
- Per-company application caps: local 30-day tally `companyApplications` (preload.js lines 247-260);
  failed-jobs ledger fed to `/jobs/query` as a soft avoid-set (lines 235-246); loop mode re-asks for the
  next batch when outstanding work drops below 10% (`LOOP_EARLY_REPLENISH_REMAINING_FRACTION = 0.1`,
  `bridge.py.orig` line 38) with a 60 s resend grace.

## 4. THE FORM-FILL METHOD, concretely

1. **Board detection by domain** → `helpers.detect_client_with_domain(url)` → `CLIENT_REGISTRY` →
   `get_board_client(...)` instantiates a per-board client (`auto/CLAUDE.md` lines 9-13).
2. **Field-map driven fill** for known ATSes. `BaseClient` loads
   `mappings/<ClassName>_mappings.json` **by class name** and matches question/label text against alias
   lists. Schema (74 files present, e.g. `mappings/AshbyClient_mappings.json`,
   `mappings/UniversalClient_mappings.json`):
   - `user_data_mappings`: `user.<field>` → list of label aliases (UniversalClient alone carries ~230
     aliases over 30 fields — first/last name, email, phone, address lines, zip, dob, ethnicity, veteran,
     disability, linkedin/github/portfolio/twitter, desired/current salary, years-of-experience, notice
     period, relocate, remote, bio, cover letter, skills, languages, resume/cv upload, referred-by).
   - `user_data_functions`: computed values — `full_name`, `full_country` (matches "nationality" and
     "country of citizenship"!), `full_state`, `full_address`, `current_location`, `current_company`,
     `gender`, `require_sponsorship`, `start_date`, `recent_school_*`, `recent_degree`, `recent_gpa`,
     `recent_job_title`, `today_date`, `birth_month/day/year`, `intl_phone`, `other_link`, `has_internship`.
   - `constants`: hardcoded answers to exact questions — e.g. Ashby: *"Will you now or in the future
     require sponsorship…" → "No"*, *"Are you able to work from our US office three days per week?" →
     "Yes"*, `Race → "Decline to self-identify"`, `Veteran status → "I am not a veteran"`.
   - `remove`: step titles to skip entirely (Ashby: `Overview`, `Autofill from resume`).
   - `skip_if_not_required`: demographic questions answered only when mandatory (Gender, Race, Veteran
     Status, Disability Status).
3. **LLM fallback** (`clients/universal/`) for unmapped boards: an agent over nodriver/CDP calling the
   "Holo" model through their backend proxy — **no LLM key in the client**; the Firebase `BEARER_TOKEN`
   env authenticates it. Trajectories are recorded and uploaded to Hugging Face Hub
   (`trajectory_recorder.py`, requirements.txt lines 53-56). Non-English jobs are excluded on purpose.
4. **Interaction style**: real Chrome (user's own profile), CDP via patched nodriver, **human-like mouse
   trajectories and typing** (`humanmouse/`, `humantyping/`), DOM parsed into their own `WebElement` model
   (`parser/`), same-site iframes handled in-process (not separate CDP targets — CLAUDE.md line 94), and an
   "interaction-blocker overlay" they place over the page to swallow user interference (line 94-95).
5. **Captcha**: solver modules proxied through their backend (`captcha/`, CLAUDE.md line 24) — same
   pattern as jobly's 2Captcha proxying, key never in the client.
6. **Login flows** with stored per-site credentials (`credential_platforms.py`), strict identity isolation:
   "The user's LinkedIn login belongs to linkedin.com only. It is never read for another site…" — after an
   incident where "one [shortcut] overwrote users' LinkedIn passwords with a Workday account's"
   (CLAUDE.md lines 59-63). Wrong-password handling loops via `incorrect_login`/`password_updated` events
   and `get_password` prompts.
7. **Resume/CV upload**: `user.resume_path`/`user.cv_path` label aliases; per-run tailoring flags
   (`TAILOR_RESUME`/`TAILOR_COVER_LETTER`) and per-company cover letters (`file:ensure-cover-letter`,
   preload.js line 222-227).

## 5. Concrete deltas for jobly (driver.ts + scrape layer fill ladder)

Ranked by expected yield against our known defect classes (r13/r38/r45 findings):

1. **Ship a per-ATS label-alias field map, in Actify's exact schema.** Actify's win condition is not a
   smarter model — it is 74 hand-curated alias dictionaries checked against real boards. The
   `UniversalClient_mappings.json` alias set (~230 aliases, transcribed in §4.2 above) is a ready-made
   seed for jobly's grounder: match the *question/label text* against aliases before asking the LLM.
   Add `constants` (sponsorship/"Decline to self-identify" style defaults) and
   `skip_if_not_required` for demographic questions — this is precisely the class our r45
   "17 C.Qs required-empty" defect came from.
2. **Record `input_type` per answered question and persist {question, input_type, answer, source, at}**
   like `job_answers.json` (60-day retention). jobly's learnAnswer currently stores answer text; adding
   the widget kind (`select2`/`selectized`/`menu`→dropdown, `multiselect`/`pill`→checkbox) makes replay
   deterministic — Actify's analytics taxonomy is the vocabulary.
3. **Computed-value functions instead of raw field copies**: `full_country` (which also matches
   "nationality" — directly relevant to our r37 location/nationality combobox work), `full_name`,
   `intl_phone`, `start_date`, `today_date`. Our r45 "phone source bug" is this class.
4. **CDP-with-human-input is the baseline interaction**: nodriver over the user's real Chrome profile with
   humanized mouse/typing — *not* headless, *not* the extension. jobly already drives real Chrome via
   CDP; the deltas worth taking are (a) the **interaction-blocker overlay** so stray user input cannot
   race the fill, and (b) typing/mouse pacing as a first-class module rather than per-call delays.
5. **Ask-the-human protocol**: `get_otp` / `get_password` / `show_dialog` bridge events with
   idempotent re-display after renderer reload (`getOutstandingPrompts`, preload.js line 335). jobly's
   night-window stalls (r38) would benefit from the same "prompt survives a UI restart" registry.
6. **Site-limit feedback loop**: the agent classifies rate-limit blocks as structured
   `{site, kind, reason, until, overridable}` and the UI lets the user override. jobly currently only
   fails rows; surfacing "this board capped us until X" turns dead time into information.
7. **Trajectory recording for the LLM fallback** (Actify uploads them to HF Hub): recording our own
   fill traces would give us the same regression corpus their `run_bugs/` triage runs on.

## 6. What is still missing (and what to supply if we want the fill code itself)

The packaged build ships the Python engine **compiled**: `resources/python-bin/run_automation.dist/run_automation.exe`
(258 MB Nuitka binary, CPython 3.13). The plain-Python sources of `clients/`, `parser/`, `captcha/`,
`humanmouse/`, `humantyping/`, `run_automation.py` are **not on disk** — only `bridge.py.orig` (control
plane) survived as source. If byte-level fill mechanics (exact selector strategies inside `BaseClient`,
the Holo prompt text) are ever needed, the options are:
1. A dev install of Actify (their CLAUDE.md describes a dev layout with `app/auto/*.py` in source form) —
   the owner would need to supply files from a developer machine; nothing more can be extracted from this
   machine read-only.
2. Static analysis of the Nuitka binary (out of scope for this pass; it is compiled C, not bytecode).

Neither is required for §5: the method-level answer is complete from the vendor's own docs, the mappings,
and the bridge source.

## 7. Evidence index (claims → files)

| Claim | Evidence |
|---|---|
| REA = tool, not Actify | `rea/package.json` lines 2-11; `actify-rea-stderr.log` lines 4-14; 0-byte `actify-evidence.json` |
| String-array obfuscation + decoder | `EXTRACT\dist-electron\*.js` (all 102); decoder at `actify-analysis/decode.mjs` in session worktree |
| Loopback server ports + endpoints | decoded `extension-listener.js` (`CANDIDATE_PORTS`, `handleRequest`) |
| Extension allowlist ID | decoded `security/ext-allowlist.js` (`BAKED_ALLOWED_EXT_IDS`) |
| 25 board regexes | decoded `supported-boards.js` |
| Python agent + venv + WS bridge | decoded `automation-manager.js` (venv bootstrap, `WebSocketServer`, `initializeAutoFolderPath` @ byte 27860) |
| Launch env contract | decoded `career-agent-ClSvkdpC.js` `qC()` @ byte ~918601; literal `'run_automation.py'` |
| nodriver/CDP/human-input/per-board clients/LLM fallback/captcha proxy | `INSTALL\resources\app\auto\CLAUDE.md` lines 1-27; `auto/requirements.txt` lines 26-31, 53-56 |
| Bridge message vocabulary | `auto/bridge.py.orig` lines 56-77; `EXTRACT\dist-electron\preload.js` lines 4-19, 666-714 |
| Nuitka binary | `INSTALL\resources\python-bin\run_automation.dist\run_automation.exe` (258,131,456 bytes) |
| Mapping schema + aliases + constants | `auto\mappings\AshbyClient_mappings.json`; `auto\mappings\UniversalClient_mappings.json` (74 mapping files total) |
| Answer ledger + retention | decoded `job-answers-store.js` (`JOB_ANSWERS_RETENTION_DAYS=0x3c`) |
| Widget taxonomy | decoded `CareerAgentAnalytics-B-frl6Nm.js` (`select2/selectized/menu→dropdown`, `multiselect/pill→checkbox`) |
| Site limits + override | decoded `site-limits.js`; `bridge.py.orig` line 74-76 |
| Real-browser detection/locking | decoded `browser-profile-parser.js`, `chrome-profile-lock.js`, `main.js`; preload.js lines 146-172 |
| OTP autofill | `imessage-otp-scraper.js`, `apple-device-otp-scraper.js`; preload.js lines 338-348 |
| Credential isolation rule | `auto/CLAUDE.md` lines 59-63 |
