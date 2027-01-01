# Jobly — User Guide (v0.4.2)

Jobly is a Windows desktop app where you chat with an assistant that finds real jobs and applies to them for you — in your own browser, with your own details. Chat is the only cockpit: you tell it "apply to 20 jobs", the run starts right there, and each application streams into the chat as its own card. Submissions happen automatically by default (you can turn review-before-submit back on in Settings); sensitive questions always come to you first, inline in the run card.

This guide walks you through everything: installing, setting up your profile, finding jobs, running applications, and what to do when something fails.

---

## 1. Install & launch

### Install

1. Go to the Jobly GitHub releases page: https://github.com/ogungbadeshalom/jobly/releases
2. Download the latest **`jobly Setup …exe`** (about 122 MB).
3. Double-click the downloaded file and follow the installer steps.
4. When it finishes, Jobly appears in your Start menu like any other app.

> You need Google Chrome installed for the best experience. If Chrome isn't installed, Jobly falls back to Microsoft Edge automatically — a line in the chat tells you which browser it's using.

### Launching — one Jobly at a time

- Double-click Jobly's icon to open it.
- **What you'll see:** if Jobly is already open and you double-click again, nothing "breaks" — the window you already have comes to the front. Jobly only ever runs as one copy (a second launch just refocuses the first). This is intentional: two copies could apply to the same jobs twice.
- Jobly checks for updates automatically and downloads them in the background. By default it installs the update when you quit. You can change this in **Settings → Preferences → Updates**.

---

## 2. Activating Jobly (the license key)

The first time Jobly opens it starts **locked**: you'll see a single screen that says **"Enter your license key"** — nothing else runs until Jobly is activated.

1. Get your license key from the Jobly owner (it's a long text line that starts with `eyJ…`, sent out-of-band — by email, not on a public page).
2. Paste the whole line into the **License key** box.
3. Click **Activate**.

**What you'll see:** the lock screen disappears and the full app opens — straight into the setup wizard on a fresh install. That's the success signal; there's no separate "activated" banner.

- **Wrong key?** A red error appears under the box (e.g. *"license token is malformed"* if the paste was cut short or garbled, *"license signature verification failed"* if the text isn't a real Jobly key). Jobly stays locked — nothing runs, and nothing was harmed. Fix the paste and try again.
- **It persists.** You activate once. Jobly stores the key (encrypted, on your machine only) and remembers it across restarts — no re-prompt on later launches.
- **Where activation lives:** **Settings → Billing** shows your license at any time (licensee, license ID, expiry) and has the same **License key** box + **Activate** button if you ever need to re-enter or change a key, plus **Deactivate**. Some keys are locked to one machine; others (like the current tester key) are portable and activate on any install — Billing shows "· bound to this machine" only for the locked kind.

---

## 3. First run: getting set up

The first time Jobly opens, a **"Welcome to Jobly"** wizard walks you through three steps (this is the only modal Jobly shows — every run after that happens from chat). Applications stay locked until the required parts are done — the wizard says so on screen ("Step 1 of 3 — applications stay locked until your profile and email access…").

> **No startup modal:** when Jobly opens it goes straight to chat — there is no "applying to jobs" startup popup and no panel to visit before a run. (The one-time Welcome wizard for setting up your profile still appears on first launch; applications stay locked until its required parts are done.)

### Step 1 — Your resume

1. Click **Upload resume** and pick a PDF, DOCX or TXT.
2. **What you'll see:** "Parsing…" briefly, then "Parsed: *your file name*" and a row of skill chips Jobly extracted (e.g. `TypeScript` `React` `SQL`).
3. Click **Continue**.

Your resume is used for two things: matching jobs to you (a "fit score") and attaching it to application forms that have a resume upload field.

### Step 2 — Confirm your profile

1. Check your **Full name**, **Email**, **Phone**, and **Location**. Jobly pre-fills your name and email from your resume; fix anything wrong.
2. Click **Continue**.

Name and email are required — applications are blocked without them. Phone and location help fill forms but aren't required.

### Step 3 — A few common answers

1. Answer the pre-listed common questions (things forms ask that can't be guessed from a resume — e.g. work authorization).
2. Anything you type here is saved to your **Answers library** and reused automatically. You can edit or delete these later in Settings.
3. Click **Finish**.

### Email access (needed before applying)

Jobly connects to your email inbox over IMAP for exactly two things:

- **Verification codes.** Some application forms email you a one-time code. Jobly fetches that code on demand and types it in. It never reads your mail in the background.
- **Interview detection.** Jobly matches interview invites in your inbox to applications you've submitted, and marks those as "Interview 🎯" in the Applications tab.

To set it up (you can skip during the wizard and do it later — the first apply attempt will point you here):

1. Open **Settings → Email access**.
2. Fill in **IMAP host**, **IMAP port** (993 for almost everyone), **Email address**, and an **App password** (not your normal password).
3. Click **Test connection** — the button shows "Testing…" while checking (capped at ~30 s), then "Connection OK" or the exact error so you can fix it.
4. Click **Save email access**.

**Getting an app password:**

- **Gmail:** turn on 2-step verification at myaccount.google.com, then go to Security → App passwords and create one. Use `imap.gmail.com`, port 993.
- **Outlook:** create an app password at account.microsoft.com → Security. Use `outlook.office365.com`, port 993.
- **Other providers:** use their IMAP host with port 993 (SSL).

Your email password is stored locally on your machine only.

### Remembered answers — how Jobly learns

When Jobly hits a question it can't answer from your profile or library, it asks you inline in the run card. If you click **Remember** next to your answer, it's saved and answered automatically next time. You can view and delete everything Jobly has learned in **Settings → Remembered answers**, and back it up with **Export learned answers** (Settings → Preferences → Data).

---

## 4. Finding jobs

### Search from chat

Type what you're looking for in the chat, like a normal sentence:

- "find me software engineering roles"
- "any remote product manager openings?"
- "who's hiring near Austin?"

**What you'll see:** live progress lines ("Searching job feeds…") while it works, then a summary message with the number of roles found and the strongest match. Results open in the **"Jobs found for you"** panel.

### The "Jobs found for you" panel

- Each job shows its title, company, and a **match %** (how well it fits your resume — the "WHY IT FITS" chips under each row show which keywords matched).
- Every job is **queued by default**. In the search panel, skipping a job is labelled **Excluded** (with a **Re-include** button to undo) — the same action is called **Don't apply** in the Applications tab.
- Click the ✕ to close the panel; your queue is kept.

### Ask for matches specifically

"jobs matching my resume" runs the search *and* ranks everything by fit against your resume — the queue is then processed best-fit first.

---

## 5. Applying: runs start from chat

### Start a run from chat

Runs start **directly from chat** — no panel visit, no profile picker, no extra clicks. Type something like:

> Apply to 20 jobs

**What you'll see — a plan card** in the chat (the jobs it will apply to, best-fit first), then the run begins immediately. The browser profile is your default profile; you can change that in Settings, but it's never a run-blocking step.

### Run cards in chat

Every job in the run gets its own card in the chat timeline. Only the **active** job's card is expanded, streaming each step as it happens (`Opening ✓ → Filling 9/14 → CAPTCHA solved ✓ → Submitted ✓`); the rest stay collapsed. Card states:

| Card state | Meaning |
|---|---|
| **Submitted ✓** | Applied — **verified against the live page** (the site navigated to a confirmation, showed a success message, or the form disappeared). A click alone is never treated as a submission. |
| **Filling ●** | In progress right now (or next up). |
| **Needs you ⏸** | Waiting on an answer from you (see below). |
| **Failed ✗** | Didn't go through — the failure reason is shown in the card (see §9). |
| **Skipped ⏭** | Deliberately not attempted — with the reason named on the row. The common case: a CAPTCHA the solvers couldn't crack (§6). Jobly never submits through an unsolved captcha and never skips silently — the reason is always on the record, and you can apply manually on the company site. |
| **Unknown SUBMIT ?** | Jobly clicked submit but the live page showed **no verifiable evidence** the form actually posted (e.g. the form is still on screen, no success message, no error). **Never shown as success, never auto-retried** — you resolve it (see below). |

Each chat conversation shows its own run cards in its timeline; the full history of every run lives in the Applications ledger (§7).

### What the agent actually does

When a run proceeds, for each job, best-fit first:

1. **Opens a real, visible Chrome window** on your screen. This is your own browser — not a hidden robot browser — driven by jobly's built-in browser-use engine (packaged with the app). Jobly can use your saved Chrome profile, so logins you already have carry over. (Toggle the window's visibility in **Settings → Preferences → Show apply browser window while applying**.)
2. **Navigates to the job's application page** and dismisses cookie-consent banners that block the form.
3. **Prepares every answer before typing anything.** For each job, Jobly builds the complete answer set up front — your profile fields first, then your answers library and the things it learned from previous applications, then sensible preference defaults, and finally **one AI draft pass** for whatever is still open. The filler then just types the prepared set — no on-the-fly guessing. In the review dialog (and on the review card) every non-profile answer is labeled with **where it came from**: "from your saved answers", "from your answer library", "AI-drafted", or "AI-inferred from your resume — not saved to your library". **Your edits always win** — change any answer at the review gate and the edited value is what's typed; with Remember, the edited value can even update the library entry. Signature and legal fields ("I certify…" checkboxes) are never AI-drafted — they always come to you (§5, §6).
4. **Attaches your resume** if the form has an upload field. With **Resume tailoring** on (§8), the attached resume is a fresh copy tailored to this job's description — sections reordered, matching skills emphasized — and the review dialog tells you which version is going out. Your original resume file is never modified, and if tailoring fails the original attaches with a note.
5. **Submits automatically** when it's confident about every answer (see "Review before submitting" below). If you turned the review toggle on, it pauses for your review instead — the review dialog shows each question **in the site's own wording** (with the answers jobly is about to type), and anything you answer there is typed into the live form before the click.
6. **Reports live** — each step streams into the job's card in chat (see above).

Some sites don't show the form directly — the listing page only has the site's own "Apply" button. Jobly handles that: it **clicks the site's Apply control and follows it to the real form** (up to 2 hops) on the board-style and ATS-hosted pages where this is the pattern — Arbeitnow-class job boards, Workday, Workable, BambooHR and similar — reporting each hop as it goes ("hop 1: clicking \"Apply Now\""). If no form appears after the hops, the attempt fails honestly with "this application page didn't load a form" rather than guessing.

### Questions Jobly always asks about (closed vocabulary)

Some form questions are too sensitive or too personal to ever auto-answer from a learned answer. For these, Jobly uses a closed vocabulary: it **always pauses for your review**, even if a remembered answer exists. This covers:

- EEO / self-identification questions (race, gender, veteran status, disability)
- Salary expectations
- Work authorization and sponsorship
- Relocation willingness
- Criminal history
- Attestations and signatures ("I certify…" checkboxes)

By contrast, questions that map directly to your profile (name, email, phone, location, resume) fill automatically — nothing to ask. If the model's answer for a field comes back malformed or unrecognizable, Jobly treats it as unknown — the question comes to you instead of being guessed.

### Auto-submit and the review toggle

**Auto-submit is ON by default:** when a form is filled and nothing needs you, Jobly submits it automatically and the card flips to Submitted ✓. You don't visit each job.

Two things always override auto-submit:

- **Forbidden-field questions** (the closed-vocabulary list above) — these ask you every time, no matter what.
- **Unanswered required questions** — Jobly refuses to submit a form with required fields left empty; it routes the job to "Needs you" instead.

If you prefer to check every job before it goes out, turn on **Settings → Preferences → "Review before submitting"** (default OFF). With it on, each job pauses before submitting so you can check every filled field, a screenshot of the form, and answer anything it didn't know.

### Detach: let the run run in the background

Click **[Detach]** on the run and the whole run collapses to a pill in chat:

> ▶ Run #4 running in background — 3/20 · tap to re-attach

The run keeps going in the background. Tap the pill any time to re-attach and watch the cards again. Windows notifications fire for anything that needs you while you're detached.

**Closing the app pauses the run** — the queue is saved to disk. When you reopen Jobly it re-attaches to the run and resumes from the queue (the job that was in flight restarts cleanly). The pill shows the paused state after relaunch. Stopping the run works identically whether you're attached or detached.

---

## 6. During a run

### Live in chat — and needs-you moments

Everything happens in the run cards in chat (§5). When a job needs you, the **question appears inline in the card** with an answer input and an **[Answer & continue]** button, and a **Windows notification** fires so you notice even if you're in another app:

- A **forbidden-field question** it's not allowed to auto-answer (closed vocabulary, §5).
- A **verification code (OTP)** that never arrived in your inbox in time.

**CAPTCHAs are not a pause anymore — and they never block the run.** Jobly attempts its captcha solvers automatically: the self-hosted OhMyCaptcha solver first (free), then the built-in 2Captcha solver (the key ships with the app). Recognizing the captcha is its own step, and it works even when the widget hides its details: Recruitee-style forms render their hCaptcha checkbox inside a frame that carries no site key — Jobly identifies it by its on-page signature and routes it to the solver like any other captcha. If no token can be obtained — no key, a solver error, or a captcha class the solver can't crack (some enterprise checkbox widgets, e.g. Ashby's) — jobly **skips that job**: the row moves to **Skipped** in the Applications ledger with the reason recorded (which captcha class it hit and what was tried), and the run continues with the next job. Nothing parks, nothing is submitted without a token, and you can always apply manually on the company site. There is no silent dead click: a submit through an unsolved captcha is never attempted.

Your answer goes straight back to the job and it resumes. Jobly never invents answers — only you supply them.

**Chrome profile in use** appears *before* the run starts: close other Jobly-launched Chrome windows, then retry. Jobly never kills your browsers or swaps profiles on its own.

If you close or restart Jobly while something is waiting, nothing is lost — the queue is saved, and on relaunch the run resumes from where it was (the waiting question comes back to you).

### Stopping everything

Ask in chat ("stop the run") or use the stop control on the run. **What you'll see:** a confirmation — click **Yes, stop everything** or **Keep running**.

Stopping means:

- The current job is cancelled immediately.
- Every queued job is released to **Don't apply** — they stay in the Applications ledger and can be put back with **Re-include** at any time.
- The browser is not resurrected — no Chrome window comes back.

A stop is final for that run. If you want those jobs applied, re-include them and start a new run.

### When a submit's outcome is unknown (UNKNOWN SUBMIT)

Rarely, Jobly clicks the form's submit button but the live page gives it **no verifiable evidence** of what happened — the browser died, or the form is still on screen with no success message and no error (jobly verifies: a confirmation navigation, a success message, or the form's absence counts as evidence; a click alone never does). **What you'll see:** the card (and the ledger row) shows **Unknown SUBMIT ?** — never rendered as a success — with a link to the resolution pair: **"I applied manually / it's confirmed"** or **"it did not go through"**:

- **I applied manually / it's confirmed** — the job is marked Submitted ✓.
- **It did not go through** — the job returns to the queue so you can retry it.

Jobly **never auto-retries** an unknown submit — a duplicate application is worse than a pause, so the decision is always yours.

### When a run finishes

The final tally card lands in chat:

> ✓ **17 submitted · 2 need review · 1 unknown-submit** — [Open Applications ledger]

Unknown-submit items in the tally link straight to the resolution buttons above.

---

## 7. The Applications ledger & after a run

### The Applications tab is a read-only ledger

The **Applications** tab (sidebar) is history, not a control room: **no start buttons, no profile picker, no run configuration** — runs start from chat (§5). What it gives you:

- Every job's outcome, grouped into collapsible sections: **Active** (queued, filling, and awaiting-your-review jobs), **Recently completed** (submitted + interview invitations), **Failed** (exactly the failed rows — its count matches the Analytics page), and **Skipped & won't apply** (skipped, cancelled, and jobs you excluded — collapsed by default).
- **Numbered pagination** (‹ Page 1 … Page n ›) on long sections, with **Rows per page** (20, 25, 50 or 100; 20 by default, remembered between launches). With many pages the controls show the first and last page, the pages around yours, and "…" between them. Your current page survives switching tabs and collapsing sections.
- **Filters** over the ledger, and a **"Last run:"** summary line in the header — e.g. *"Last run: 3 submitted, 1 failed, 2 skipped"* — read from a durable on-disk ledger, so even a crash mid-run doesn't erase what happened. The line refreshes live on every run update (#551) — it never shows a previous session's counts.

Each row shows a fit-% chip, its status ("Queued", "Filling…", "Needs you ⏸", "Submitted ✓", "Interview 🎯", "Failed", "Skipped", "Won't apply", "Unknown SUBMIT ?"), and buttons:

- **Don't apply / Re-include** — skip or restore a queued job.
- **View log** — open that job's log dialog (next section).
- **Retry** — failed jobs only; puts it back in the queue.
- **Remove** — delete a failed, skipped, or cancelled row entirely.
- **Cancel** — stop filling a job mid-run (e.g. the page looks stuck).
- **Unknown-submit resolution** — "I applied manually / it's confirmed" or "it did not go through" (see §6).
- **Correct record…** — submitted rows only (see below).

### Correcting a wrong submission (submitted rows)

If a row says **Submitted ✓** but you know the application never went through (a false positive — rare, but it happened once in QA), submitted rows carry a **Correct record…** action:

1. Click **Correct record…** on the submitted row.
2. Type **why** the record is being corrected (mandatory — the reason is recorded).
3. Click **Confirm — not submitted**.

What happens: the row is removed, the audit trail keeps **both** the original claim and your correction reason (nothing is silently deleted), the **Analytics** view shows the job under **Corrected** — never counted as a submission — and the listing can be **applied to again** — the duplicate guard no longer blocks it.

### The per-job log

Click **View log** on any row to see exactly what the agent did on that application, entry by entry with timestamps. The dialog has a **Filter log…** box and an **Export log** button, and logs persist across restarts (they're kept on disk in `apply-state/job_logs.jsonl`).

### The Analytics view

The **Analytics** button in the sidebar opens a dashboard over your application history — the same data the ledger holds, reshaped into trends. It's all local: nothing new is tracked and nothing leaves your machine. What each part means:

- **The metric tiles** — **Submitted** (verified applications), **Interviews** (invites detected in your inbox), **Queued**, **Awaiting review**, **Failed**, **Corrected** (rows you corrected — never counted as submissions), and **Success rate** (submitted ÷ finished).
- **Status breakdown** — a bar per state across the current queue.
- **Per platform** — how you're doing per job site/ATS (Greenhouse, Workday, Ashby, …), sorted by attempts. Each row shows **submitted/attempts** (e.g. "2/5"), a bar for the **success rate**, and the **average time per application** where the ledger has timestamps. This is the honest answer to "which sites actually work for me?" — if one platform keeps failing while another converts, that's where to focus (or to apply manually).
- **Failure reasons** — why applications failed, grouped by a fixed taxonomy (`CAPTCHA_FAILED`, `SESSION_AUTH`, `FORM_VALIDATION`, … — the same categories as §9), tallest bar first. A tall `CAPTCHA_FAILED` bar means many sites gated you out; a tall `SESSION_AUTH` bar means sign-in walls.
- **Last 14 days** — how many applications were touched per day.
- **Recent applications** — the newest rows with their states.

The per-application detail behind these numbers is kept too: each application's journal record notes **how many form fields were found, how many were filled, and how many were missed** (fill coverage), so "the form was half-filled" is visible in the data rather than guessed.

### The run-report card

When a run ends, the final tally card in chat (§6) is the report — counts, top failure reasons in plain language, and unknown-submit resolution links. If the run ended abnormally (the browser crashed or stopped responding), the card says so.

Failed rows stay in the Applications tab with **Retry** and **Remove** buttons — retry what you want, clear the rest. They survive closing and reopening Jobly.

---

## 8. Settings reference

Everything in **Settings**, tab by tab:

| Tab | What's there |
|---|---|
| **Profile** | Full name, email, phone, location — the primary answer source for forms. Warning shows if name/email are missing (applications blocked). |
| **Resume** | Your parsed resume preview (skills, contacts, summary) + **Replace resume** / **Re-parse preview**. |
| **Career history** | Roles (company, title, dates, highlights) the agent draws from for experience questions. |
| **Answers library** | Question→answer pairs you add yourself. These **win over** anything learned in chat for the same question. |
| **C.Q** | "Commonly Asked Questions" — for things the AI can't infer, e.g. U.S. demographic questions. Comes with ready-made common-question slots. Used *below* your profile, *above* chat-learned answers. |
| **Email access** | IMAP host/port, address, app password, **Test connection**, and per-provider setup guides. |
| **Remembered answers** | Everything Jobly learned while filling applications. Delete an entry to make Jobly ask you again. |
| **Appearance** | Light/dark theme. |
| **Billing** | License activation — paste your key, **Activate** (verified locally on your machine), the status readout (licensee, license ID, expiry — and "· bound to this machine" only for machine-locked keys; portable keys activate on any install), and **Deactivate**. Credits are coming soon. |
| **Preferences** | See below. |

### Preferences tab, item by item

- **Show apply browser window while applying** — default ON. Turn off to run with the Chrome window hidden.
- **Review before submitting** — default OFF (auto-submit). Turn ON to have every job pause at the review gate before submission. Forbidden-field questions always ask regardless of this toggle (§5).
- **Tailor my resume per application** — default OFF (your original resume attaches as-is). Turn ON and jobly tailors your resume for each job's description — sections reordered, matching skills emphasized — and the **tailored version is what you review and what attaches**; your original resume file is never modified. If tailoring fails for any reason, the original attaches and the review card notes it.
- **Memory gateway URL** — optional advanced setting: a server that remembers your preferences and application history between runs. Jobly works fine without it; the status line shows the last sync result, and a failed sync falls back to local storage.
- **Updates** — current version, "Install updates automatically on quit" toggle, **Check for updates**.
- **Chrome profile** — readout of the Chrome profile Jobly detected and the one your last run used.
- **Data** — **Export learned answers** / **Import learned answers** (backup or move your answer bank; import is capped at 5,000 rows), and **Reset all data** — a complete reset (two-click confirm). The confirm states exactly what is removed: **all chats**, the **apply queue and application history**, your **resume**, **profile and saved answers** (including C.Q pairs), **learned answers**, **email accounts and access**, **preferences**, and local **run logs**. The only thing kept is the Chrome automation profile and its site logins, so future applications still work.

---

## 9. Troubleshooting

When a job fails, the card and the ledger row show a categorized, honest reason. Every failure falls into a fixed taxonomy — **unknown is never reported as success**:

| Category | What it means | What to do |
|---|---|---|
| **BLOCKED_ANTIBOT** | The site blocked automation (anti-bot wall). | Apply manually on the company site. |
| **CAPTCHA_FAILED** | A CAPTCHA appeared and wasn't solved in time. | Retry — the solvers (self-hosted first, then 2Captcha) run automatically again; if the site's captcha can't be solved, apply manually. |
| **FORM_VALIDATION** | The form rejected the filled values. | Check the job's log (§7), fix the answer, retry. |
| **NEEDS_USER** | Waiting on a question only you can answer. | Answer in the run card. |
| **SESSION_AUTH** | The page wants you to sign in first. | Apply on the company site directly, or retry if guest applications sometimes work. |
| **JOB_CLOSED** | The posting is gone or no longer accepting applications. | Nothing to do — the job closed. |
| **DUPLICATE** | You (or a previous run) already applied here. | Nothing to do — that's a success in disguise. |
| **RECIPE_BROKEN** | The page didn't match what the agent expected (broken embed, changed layout). | Retry once; if it fails again, the posting is likely broken — apply manually. |
| **INFRA** | Your machine couldn't reach the site, it timed out, or the browser crashed. | Check your connection, retry later. |
| **UNKNOWN_SUBMIT** | Jobly clicked submit but couldn't confirm the outcome. | Resolve it — "I applied manually / it's confirmed" or "it did not go through" (§6). Never auto-retried. |

**Good to know:**

- Jobs you excluded (the "Excluded" / "Don't apply" chip) stay in the ledger and can be put back with **Re-include** at any time — the ledger is never a dead end.
- After you stop a run, the queued jobs land in **Don't apply** — re-includable, so stopping never throws your queue away.

**The golden rule:** nothing stops silently. After any failure, the Applications tab row tells you *why* in one line, every skip names its reason, **View log** shows *exactly what happened*, and **Retry** is always one click.

---

## 10. Safety model — what Jobly will and won't do

**Hard rules built into the app (they apply whether auto-submit is on or off):**

1. **Auto-submit never bypasses the safety gates.** Forbidden-field questions (EEO, salary, work authorization, relocation, criminal history, attestations) always come to you; a form with unanswered required questions is never submitted — it routes to "Needs you" instead; and a required field left **empty on the live form** (even if an answer was supplied elsewhere) refuses the click before it happens. Finally, `Submitted ✓` is only recorded when the live page shows evidence the site accepted the application — anything unverifiable becomes **Unknown SUBMIT**, never a success.
2. **CAPTCHA is handled transparently.** Jobly recognizes the widget (including site-key-less hCaptcha frames that hide their details), then attempts the solvers — the self-hosted OhMyCaptcha solver first, then the built-in 2Captcha key that ships with the app. There is no captcha pause: when no token can be obtained, the job is **skipped** — the row lands in the ledger as Skipped with the reason recorded (the captcha class and what was tried) — and the run moves on. Jobly never disguises itself to dodge a CAPTCHA and never submits through an unsolved one.
3. **Daily safety limits apply** in every mode — the agent works at a human pace, not machine speed.
4. **No stealth, ever.** Jobly uses real Chrome with a real browser fingerprint, human-paced input (typing jitter, reading pauses between form pages) and one approved mitigation (`--disable-blink-features=AutomationControlled`). Beyond that it makes **no attempt to actively evade anti-bot detection**. If a site blocks automation, Jobly tells you instead of disguising itself.
5. **LinkedIn is never automated** — jobs pointing at LinkedIn are excluded from apply runs, with the reason stated. Apply there yourself.
6. **The agent never types your passwords or credentials.** Site logins ride along from your own Chrome profile; anything needing fresh authentication is handed to you as a needs-you question.
7. **The agent never invents answers.** Questions it can't answer from your profile, libraries, or learned history come to you in the run card.
8. **One submit at a time, and only on the right page.** Jobly refuses to submit if the browser has moved off the application page, or if another submit is already in flight.
9. **Everything stays on your machine.** Resume, learned answers, application history, and your email password are stored locally — no cloud account required.
10. **Your resume upload is sandboxed.** Uploaded resumes are confined to a dedicated Jobly folder and are never written elsewhere on your machine.
11. **Browsing stays on the web.** The apply browser can only navigate to `http://` and `https://` URLs — it can't open files, local pages, or other schemes.

**What this means in practice:** Jobly submits automatically by default, but only past gates it can prove — anything sensitive or unanswered stops for you first. Turn on "Review before submitting" to check every job yourself; the safety stops underneath never move.

**A note on the JobPond job feed:** job searches go through the JobPond backend at **https://jobpond.pitchr.com.ng** (served over HTTPS via a Cloudflare tunnel — your bearer token never travels in plaintext). This is an open decision under review — if you prefer, searches can be run entirely without it. Nothing you type in chat is stored on that backend.

---

*Guide reflects the app as of December 2026: license-key activation on first launch (persisted, re-enterable in Settings → Billing), the Welcome wizard, chat-first runs with run cards and detach, prepared answers with per-answer source labels and your-edits-win, apply-hop across board-style and ATS-hosted listings, captcha recognition with solver routing and skip-with-reason (never a tokenless click), evidence-based submit verdicts with unknown-submit resolution, the correction path for submitted rows, the Applications ledger, the Analytics view (per-platform success rates, failure-reason breakdowns, fill coverage in the data), per-application resume tailoring, and the full safety model.*
