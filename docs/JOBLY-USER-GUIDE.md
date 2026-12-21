# Jobly — User Guide (v0.4.1)

Jobly is a Windows desktop app where you chat with an assistant that finds real jobs and applies to them for you — in your own browser, with your own details, pausing for your review before anything is submitted.

This guide walks you through everything: installing, setting up your profile, finding jobs, running applications, and what to do when something fails.

---

## 1. Install & launch

### Install

1. Go to the Jobly GitHub releases page: https://github.com/ogungbadeshalom/jobly/releases
2. Download **`jobly Setup 0.4.1.exe`** (about 122 MB).
3. Double-click the downloaded file and follow the installer steps.
4. When it finishes, Jobly appears in your Start menu like any other app.

> You need Google Chrome installed for the best experience. If Chrome isn't installed, Jobly falls back to Microsoft Edge automatically — a line in the chat tells you which browser it's using.

### Launching — one Jobly at a time

- Double-click Jobly's icon to open it.
- **What you'll see:** if Jobly is already open and you double-click again, nothing "breaks" — the window you already have comes to the front. Jobly only ever runs as one copy (a second launch just refocuses the first). This is intentional: two copies could apply to the same jobs twice.
- Jobly checks for updates automatically and downloads them in the background. By default it installs the update when you quit. You can change this in **Settings → Preferences → Updates**.

---

## 2. First run: getting set up

The first time Jobly opens, a **"Welcome to Jobly"** wizard walks you through three steps. Applications stay locked until the required parts are done — the wizard says so on screen ("Step 1 of 3 — applications stay locked until your profile and email access…").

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

When Jobly hits a question it can't answer from your profile or library, it asks you in the review dialog. If you click **Remember** next to your answer, it's saved and answered automatically next time. You can view and delete everything Jobly has learned in **Settings → Remembered answers**, and back it up with **Export learned answers** (Settings → Preferences → Data).

---

## 3. Finding jobs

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

## 4. Applying: the plan card flow

### Start a run from chat

Type something like:

> Apply to the 3 best-fit jobs in my queue

**What you'll see — a plan card** in the chat:

> ⚡ **Plan — Apply to 3 best-fit jobs**
> 1. Acme — Senior Engineer (92%) — will fill
> 2. Globex — Frontend Engineer (88%) — will fill
> 3. Initech — Full-stack (84%) — will fill
> Guided — I'll pause for your review before each submission.
> 🔒 Submission: held for your review on each job.
> **[Proceed]** **[Cancel]**

The plan card is an **offer, not an announcement** — nothing runs until you click **Proceed** (unless you're in Full-auto mode, see §4.3). Click **Cancel** and nothing was started.

You can also start from the **Applications** tab's **Start applying** button — it goes through the exact same path.

### What the agent actually does

When a run proceeds, for each job, best-fit first:

1. **Opens a real, visible Chrome window** on your screen. This is your own browser — not a hidden robot browser. Jobly can use your saved Chrome profile, so logins you already have carry over. (Toggle the window's visibility in **Settings → Preferences → Show apply browser window while applying**.)
2. **Navigates to the job's application page** and dismisses cookie-consent banners that block the form.
3. **Reads the form** and fills in your details: profile fields first, then your answers library, then things it learned from previous applications, then your career history. It never invents answers to questions it doesn't know — it leaves them for you (see the review gate below).
4. **Attaches your resume** if the form has an upload field.
5. **Pauses for your review** before submitting (in Guided / Ask-first mode).
6. **Reports live** — the Run Progress window shows every step (see §5).

If a form is an unusual shape, Jobly may click an "Apply" button (up to 2 hops) to reach the real form. It tells you what it's doing as it goes.

### Questions Jobly always asks about (closed vocabulary)

Some form questions are too sensitive or too personal to ever auto-answer from a learned answer. For these, Jobly uses a closed vocabulary: it **always pauses for your review**, even if a remembered answer exists. This covers:

- EEO / self-identification questions (race, gender, veteran status, disability)
- Salary expectations
- Work authorization and sponsorship
- Relocation willingness
- Criminal history
- Attestations and signatures ("I certify…" checkboxes)

By contrast, questions that map directly to your profile (name, email, phone, location, resume) fill automatically — nothing to review. In Guided / Ask-first mode you check everything anyway at the review gate; the closed vocabulary matters in Full-auto, where these fields are the exception that always stops the run. If the model's answer for a field comes back malformed or unrecognizable, Jobly treats it as unknown — the field goes to the review gate with the rest.

### The autonomy dial: Ask-first / Guided / Full-auto

One setting controls how much Jobly does on its own: **Settings → Preferences → Autonomy**.

| | **Ask-first** | **Guided** (default) | **Full-auto** |
|---|---|---|---|
| Plan card before each run | Yes — waits for Proceed | Yes — waits for Proceed | No — starts right away |
| Review before each submit | Yes — every job | Yes — every job | Only when a required question or a closed-vocabulary question is unanswered |
| Safety stops (CAPTCHA, daily limits) | Always apply | Always apply | Always apply |

In every mode: nothing is ever submitted without passing the safety gates, and the agent never guesses answers it doesn't have.

---

## 5. During a run

### The Run Progress window

**What you'll see:** a window titled **"Applying to jobs"** showing:

- **"3 of 11"** — which job it's on, with the company and title.
- **Stage steps:** `opening → filling → review`, with plain-language detail ("Opening application page…", "Filling in your details…", "Paused for your review").
- The full job list with each one's state: Queued / Running / Review / Submitted / Failed / Don't apply.
- **Stop applying to this job** — skip the current job without stopping the run.
- **▾ (minimize)** — hides the window while the run continues; a small floating indicator shows live progress and re-opens it on click.

### Stopping everything

Click **Stop entire run** at the bottom of the Run Progress window. **What you'll see:** a confirmation dialog — click **Yes, stop everything** or **Keep running**.

Stopping means:

- The current job is cancelled immediately.
- Every queued job is released to **Don't apply** — they stay in the Applications tab and can be put back with **Re-include** at any time.
- A stop is final for that run. Closing and reopening Jobly does **not** bring the run back — there is no "resurrect the run" path. If you want those jobs applied, start a new run.

### While another tab is open

The **Applications** tab lives in the sidebar. Switching to Chat or another view does **not** pause the run — filling continues in the background, and the moment you open Applications again you'll see the current state (including any review waiting for you).

### The review gate (before any submission)

When a form is filled, Jobly pauses. **What you'll see:** a **"Review before submit"** dialog with:

- A table of every field it filled (label → value), so you can check the answers.
- A screenshot of the filled form.
- A section: **"I couldn't answer these — please answer before submitting:"** with input boxes for the questions it didn't know.
- If any **required** question is unanswered, it's called out explicitly: *"2 required fields unanswered: Work authorization, Salary expectation"* — so you know exactly what would stay empty.
- A **Remember** button next to each answer you type — click it to save that answer for future applications ("Saved ✓").

Your choices:

- **Submit application** — fills in your typed answers and clicks the form's real submit button.
- **Cancel — don't apply** — closes the review; that job is marked "Won't apply" and nothing touches the page.

A new application cannot be submitted while a previous submit is still in progress, and Jobly refuses to submit if the browser window has navigated away from the application page in the meantime — it will ask you to review again rather than click blindly.

### When a submit's outcome is unknown (UNKNOWN SUBMIT)

Rarely, Jobly clicks the form's submit button but the browser dies before it can confirm what happened. **What you'll see:** the row shows **UNKNOWN SUBMIT** with three buttons — **Verify**, **I applied manually**, and **Didn't go through**:

- **Verify** — Jobly re-checks the page (or your inbox for a confirmation email) to work out whether the application actually went through.
- **I applied manually** — you confirmed it yourself; the row is marked Submitted ✓.
- **Didn't go through** — the row returns to the queue so you can retry it.

Jobly **never auto-retries** an unknown submit — a duplicate application is worse than a pause, so the decision is always yours.

### Blockers: when the agent needs *you*

Some things Jobly will never do for you. When it hits one, a modal pops up and the run waits patiently:

| Blocker | What you'll see | What you do |
|---|---|---|
| **CAPTCHA** | "CAPTCHA detected — solve it in the browser window, then continue" | CAPTCHAs are solved automatically when the app ships with a configured solver; otherwise Jobly pauses for you: solve the CAPTCHA in the visible Chrome window, then click **Continue** in Jobly. |
| **Verification code (OTP)** | "No verification code found — check your inbox manually" | If a code did arrive after a delay, Jobly picks it up when you click **Continue**; otherwise fill the code in the browser window yourself, then Continue. |
| **Chrome profile in use** | "Chrome profile in use" (appears *before* the run starts) | Close other Jobly-launched Chrome windows, then click **Retry**. Jobly never kills your browsers or swaps profiles on its own. |

If you close or restart Jobly while a blocker is waiting, it remembers — the modal reappears on the next launch so the waiting job is never silently lost.

---

## 6. The Applications tab & after a run

### The Applications tab (sidebar)

Rows are grouped into collapsible sections:

- **Active** — queued, filling, and awaiting-your-review jobs.
- **Recently completed** — submitted and interview invitations.
- **Failed & skipped** — collapsed by default; expand it to see what went wrong.

Long sections get **numbered pagination** (‹ Page 1 … Page n ›) at the bottom — click a page number or use ‹ › to step through, instead of scrolling or clicking "Show more" forever. Pick **Rows per page** (20, 25, 50 or 100; 20 by default) in the tab header; the choice is remembered between launches. With many pages the controls show the first and last page, the pages around yours, and "…" between them. Your current page survives switching tabs and collapsing sections, and stays put as the queue updates. Each row shows a fit-% chip, its status ("Queued", "Filling…", "Awaiting your review", "Submitted ✓", "Interview 🎯", "Failed", "Won't apply"), and buttons:

- **Don't apply / Re-include** — skip or restore a queued job.
- **View log** — open that job's log dialog (next section).
- **Retry** — failed jobs only; puts it back in the queue.
- **Remove** — delete a failed or cancelled row entirely.
- **Cancel** — stop filling a job mid-run (e.g. the page looks stuck).

At the top, the header shows the queue count and, after any run, a **"Last run:"** line — e.g. *"Last run: 3 submitted, 1 failed, 2 skipped"*. This summary survives closing and reopening the app: it's read from a durable on-disk ledger, so even a crash mid-run doesn't erase what happened.

### The per-job log

Click **View log** on any row to see exactly what the agent did on that application, entry by entry with timestamps. The dialog has a **Filter log…** box and an **Export log** button, and logs persist across restarts (they're kept on disk in `apply-state/job_logs.jsonl`).

### The run-report card

When a run ends, the Run Progress window becomes **"Application run complete"** (or **"Run stopped"** if you stopped it) with a report:

- **Counts:** *3 submitted · 1 failed · 2 cancelled · 4m 12s*.
- **Top failure reasons** — the most frequent failure types, in plain language (e.g. "CAPTCHA ×2", "Login wall ×1") — see §8 for what each means.
- If the run ended abnormally: **"Browser crashed"** or **"It stopped responding"**.

Failed rows stay in the Applications tab with **Retry** and **Remove** buttons — retry what you want, clear the rest. They survive closing and reopening Jobly.

---

## 7. Settings reference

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
| **Browser profiles** (in the Applications tab header) | **Default** profile is a fresh browser snapshot each run. **New profile name** + **Create** makes a named profile that starts with your current logins; **Delete** removes one. |
| **Billing** | License key + credits (placeholder — coming soon). |
| **Preferences** | See below. |

### Preferences tab, item by item

- **Show apply browser window while applying** — default ON. Turn off to run with the Chrome window hidden.
- **Autonomy** — Ask-first / Guided / Full-auto (see §4.3).
- **Memory gateway URL** — optional advanced setting: a server that remembers your preferences and application history between runs. Jobly works fine without it; the status line shows the last sync result, and a failed sync falls back to local storage.
- **Updates** — current version, "Install updates automatically on quit" toggle, **Check for updates**.
- **Chrome profile** — readout of the Chrome profile Jobly detected and the one your last run used.
- **Data** — **Export learned answers** / **Import learned answers** (backup or move your answer bank; import is capped at 5,000 rows), and **Reset all data** — a complete reset (two-click confirm). The confirm states exactly what is removed: **all chats**, the **apply queue and application history**, your **resume**, **profile and saved answers** (including C.Q pairs), **learned answers**, **email accounts and access**, **preferences**, and local **run logs**. The only thing kept is the Chrome automation profile and its site logins, so future applications still work.

---

## 8. Troubleshooting

When a job fails, the row shows a friendly reason. Here's what each one means and who does what:

| Reason you'll see | What it means | What to do |
|---|---|---|
| **CAPTCHA** | The page demanded a human puzzle mid-fill. The agent paused and waited; if it timed out the job failed. | Retry — solve the CAPTCHA when the blocker modal appears, then Continue. |
| **Login wall** | The page wants you to sign in first (LinkedIn is always excluded — see §9). | Apply on the company site directly, or retry if the site sometimes allows guest applications. |
| **Application form did not load** | The agent reached the page but couldn't find an application form (broken embed, script error). | Retry once; if it fails again, the posting is likely broken — apply manually. |
| **This application page took too long to load** | The site was slow or unresponsive. | Retry later. |
| **Couldn't reach this application page** | Your machine couldn't connect to the site. | Check your internet connection, then Retry. |
| **This job link looks broken** | The posting's URL is malformed or dead. | Skip it — no retry will help. |
| **Already applied to this job** | You (or a previous run) already applied here. | Nothing to do — that's a success in disguise. |
| **Application limit reached** | The site or company limits how often you can apply. | Wait and retry later. |
| **Apply by email only** | The posting has no form — it wants an emailed application. | Apply manually by email. |
| **"That Chrome profile is in use"** | Another browser window is holding the Chrome profile the run needs. | Close the other window (or pick another profile), then Retry. |
| **"Resume not attached — no file input accepted it"** | The form had a resume upload field, but the attach failed. | Retry, or attach the resume manually in the review browser before submitting. |
| **"No resume/profile uploaded"** | No resume exists at all. | Upload one in Settings → Resume. |
| **"AI is busy right now"** | The AI gateway is rate-limiting; your message was saved. | Try again in a moment. |
| **"The AI returned an empty reply this time"** | The model spent its turn reasoning without producing an answer. | Retry — it usually succeeds on the second try. |

**Two things that look like bugs but aren't:**

- **"Jobs in my queue but Start says 'N startable'"** — the button counts only what can actually be applied to. Jobs you excluded (the "Excluded" / "Don't apply" chip) still count in the queue total but can't be applied to. **Re-include** jobs to make the button clickable. When nothing is startable at all, the button reads **"0 startable"** and shows an inline explainer pointing you at the excluded rows and the **Re-include** buttons — so the queue is never a dead end with no explanation (ogungbadeshalom/jobly#244).
- **A blocker modal reappears after restarting Jobly** — that's the safety net working: a blocker was still unresolved when the app closed, so it's shown again instead of a job waiting forever with no visible dialog.

After you stop a run, the queued jobs land in **Don't apply** — they stay re-includable from the Applications tab, so stopping never throws your queue away.

**The golden rule:** after any failure, the Applications tab row tells you *why* in one line, **View log** shows *exactly what happened*, and **Retry** is always one click.

---

## 9. Safety model — what Jobly will and won't do

**Hard rules built into the app (they apply in every autonomy mode):**

1. **Nothing submits without review, unless you chose Full-auto** — and even Full-auto only auto-submits when *zero* required questions were left unanswered. Technically, "submitted" is reachable only from the "awaiting review" state; there is no code path that bypasses this.
2. **CAPTCHA is handled transparently.** CAPTCHAs are solved automatically when the app ships with a configured solver; otherwise the run stops and asks you to solve it in the browser window. Jobly never disguises itself to dodge a CAPTCHA.
3. **Daily safety limits apply** in every mode — the agent works at a human pace, not machine speed.
4. **No stealth, ever.** Jobly uses real Chrome with a real browser fingerprint, human-paced input (typing jitter, reading pauses between form pages) and one approved mitigation (`--disable-blink-features=AutomationControlled`). Beyond that it makes **no attempt to actively evade anti-bot detection**. If a site blocks automation, Jobly tells you instead of disguising itself.
5. **LinkedIn is never automated** — jobs pointing at LinkedIn are excluded from apply runs, with the reason stated. Apply there yourself.
6. **The agent never types your passwords or credentials.** Site logins ride along from your own Chrome profile; anything needing fresh authentication is handed to you as a blocker.
7. **The agent never invents answers.** Questions it can't answer from your profile, libraries, or learned history are left for you at the review gate.
8. **One submit at a time, and only on the right page.** Jobly refuses to submit if the browser has moved off the application page, or if another submit is already in flight.
9. **Everything stays on your machine.** Resume, learned answers, application history, and your email password are stored locally — no cloud account required.
10. **Your resume upload is sandboxed.** Uploaded resumes are confined to a dedicated Jobly folder and are never written elsewhere on your machine.
11. **Browsing stays on the web.** The apply browser can only navigate to `http://` and `https://` URLs — it can't open files, local pages, or other schemes.

**What this means in practice:** Jobly is built to *earn* autonomy — the default (Guided) asks you at every submission. As you trust it, you move the dial; the safety stops underneath never move.

**A note on the JobPond job feed:** job searches currently go through a fixed JobPond backend endpoint that ships with the app. This is an open decision under review — if you prefer, searches can be run entirely without it. Nothing you type in chat is stored on that backend.

---

*Guide accurate to Jobly v0.4.1. ⚠ markers note claims that QA found drifting from the installed v0.4.1 build (issues #239–#248, Dec 2026).*
