# Jobly — Tester Guide (Tester Preview 0.5.0)

Welcome, and thank you. You're holding an early build of Jobly, shared with a small group of testers before anyone else. This guide tells you how to use it, how to report what you find, and how to help build it if you write code.

---

## 1. Welcome, testers

**What this build is.** A **Tester Preview (0.5.0)** — not production. Things will break. Forms will behave strangely on some sites. That's exactly what we're testing for, and your reports are how it gets fixed.

**What we're testing.** The apply workflow across **10 job platforms** — the application systems companies use behind their career pages:

> iCIMS · Greenhouse · Ashby · Lever · Workable · SmartRecruiters · BambooHR · Recruitee · Breezy · Workday

When you apply on one of these sites and something works (or doesn't), that's a data point we need.

**The golden rule.** **The app fills, YOU click Submit.** Jobly fills the form, pauses, and shows you everything it's about to send. Nothing goes to an employer until you click **Submit application**. On this build that's the default setting (Guided) — keep it that way.

**Going deeper.** This guide covers the tester path. The full manual — every setting, every edge case — is the [User Guide](JOBLY-USER-GUIDE.md).

---

## 2. Getting started

You need: **Windows**, and **Google Chrome** installed (the app uses your own Chrome to fill forms; without it, it falls back to Edge).

1. **Install.** Run the installer the owner sent you (`jobly-setup-0.5.0-tester.exe`). It installs like any Windows app and shows up in your Start menu.
2. **Launch.** The first screen is a lock: **"Enter your license key"**. Nothing runs until the app is activated.
3. **Paste your license key.** The owner sends it to you by email or DM (it's a long line starting with `eyJ…`). Paste the whole line, click **Activate**.
   - Paste wrong? A red error appears under the box and the app stays locked. Nothing was harmed — fix the paste and try again.
   - You do this **once**. The app remembers your key on this machine. (See it any time in **Settings → Billing**.)
4. **Set up your profile — once.** The **Welcome wizard** walks you through three steps:
   - **Step 1 — Resume.** Upload your resume (PDF, DOCX or TXT). The app reads out your skills.
   - **Step 2 — Profile.** Check your **name and email** (required — applying is blocked without them), plus phone and location.
   - **Step 3 — Common answers.** Answer questions forms ask that can't be guessed from a resume (like work authorization). These are saved to your **answers library** and reused automatically. You can edit them later in Settings.
5. **Email access — optional now, needed soon.** Jobly connects to your inbox (over IMAP) for exactly two things: typing one-time verification codes that some forms email you, and spotting interview invites. You can skip this in the wizard and set it up later under **Settings → Email access** — the app points you there on your first apply attempt if it's needed.

---

## 3. The workflow

Everything happens in the chat. There's no panel to visit first.

1. **Ask in chat.** The bare line works:

   > apply to jobs for me

   Your profile is the spec — it applies to jobs matching your resume. Or be specific: *"apply to 5 remote product manager roles"*, *"who's hiring near Austin?"* first if you want to see matches.
2. **Check the plan.** The app shows a **plan card**: the jobs it will apply to, best fit first. Click **Proceed** to start.
3. **Watch it fill.** Each job gets its own card in the chat, streaming live: `Opening ✓ → Filling 9/14 → CAPTCHA solved ✓ → …`. One card is active at a time; the rest stay collapsed.
4. **Review the filled form.** Before anything is sent, the app **pauses** and shows you each question in the site's own wording, with the answer it's about to type — and **where that answer came from** (your profile, your saved answers, or an AI draft). **Change anything you don't like — your edit is what gets typed.**
   - Some questions **always** come to you, even if you've answered them before: salary expectations, work authorization, EEO/demographic questions, relocation, criminal history, and "I certify…" checkboxes.
5. **Click Submit.** The **Submit application** button sends it. **Cancel — don't apply** closes without sending. Nothing sends without one of your clicks.
6. **Read the honest verdict.** The card tells you exactly what happened — next section.

**Good to know:**

- **LinkedIn is never automated** — those jobs are excluded from runs by design. Apply there yourself.
- **Already applied?** The app flags duplicates instead of applying twice.
- **The app never types your passwords.** Site logins ride along from your own Chrome profile.
- **The app works at a human pace** — pauses between applications, daily limits, no machine-gun submissions. A slow stretch is normal.

---

## 4. What each verdict means

| The app says | What it means | What you do |
|---|---|---|
| **Submitted ✓** | The **site itself showed proof** — a confirmation page or message, or the form disappeared. A click alone is never counted as a submission. | Treat it as applied. Check your email as usual. |
| **Unknown SUBMIT ?** | The app clicked Submit but the page gave **no proof** of what happened. It refuses to call this a success — and never retries on its own (a duplicate application is worse than a pause). | **Check your email.** Then resolve the row: **"I applied manually / it's confirmed"** marks it Submitted ✓; **"it did not go through"** puts it back in the queue to retry. |
| **Failed ✗** | It didn't go through — and the row names the reason in one line (site blocked automation, form rejected a value, sign-in wall, job closed, already applied, network trouble). | Read the reason. **Retry** puts it back in the queue, or apply manually on the company site. |
| **Skipped ⏭** | Deliberately not attempted — the reason is on the row. The common case: a **CAPTCHA the solvers couldn't crack** — the captcha type and what was tried is logged. Jobly never submits through an unsolved captcha. | Apply manually on the company site. |

The one-line summary after every run repeats these counts — and every job's full history lives in the **Applications** tab (the ledger), with a step-by-step **View log** on each row.

---

## 5. Report feedback (this is the job)

You are the QA team. The reports we need most are where **the app's verdict and reality disagree** — for example: the app says **Submitted ✓ but no email arrived**, or it says **Unknown SUBMIT ? but the email says you're in**. A mismatch like that is the single most valuable report there is.

**What to include in every report:**

1. **What you did** — the command you typed in chat, and the job/company it happened on.
2. **What you expected** — "the form should submit", "the answer should say X".
3. **What happened** — the verdicts you saw (Submitted / Unknown / Failed / Skipped), and what actually happened on the site or in your email.
4. **The diagnostics** — the app keeps its records on your machine. Attach them:
   1. Open **File Explorer**, paste this into the address bar and press Enter:
      `%APPDATA%\jobly\apply-state`
   2. You'll find three text files — attach what's relevant (they're small; attach all three if unsure):
      - `apply-journal.jsonl` — one record per application (what was filled, what was missed)
      - `run_outcomes.jsonl` — the results ledger for every run
      - `job_logs.jsonl` — the step-by-step log of every application
   3. For a single job: **Applications** tab → that row → **View log** → **Export log** — attach the exported file.
5. **A screenshot**, if the problem is visual — the card, ledger row, or panel that looked wrong (Windows key + Print Screen works fine).

> An in-app button that bundles all of this for you is coming. Until then, the files above are the diagnostics.

**Where to report:** a GitHub issue at **github.com/ogungbadeshalom/jobly** → **Issues** → **New issue**. The owner triages daily. Paste this template and fill it in:

```markdown
**What I did:**
(e.g. typed "apply to jobs for me", reviewed and submitted the Acme Corp role)

**What I expected:**
(e.g. the form to submit and a confirmation email)

**What happened:**
(e.g. card said Submitted ✓ but no email arrived; the site still shows the form)

**Job / company / site:**
(e.g. Acme Corp — Senior Developer — acme.workday.com)

**Verdict the app showed:**
(Submitted ✓ / Unknown SUBMIT ? / Failed ✗ / Skipped ⏭)

**Attachments:**
(diagnostics files from %APPDATA%\jobly\apply-state, screenshot)
```

---

## 6. Contributing

Two tracks — pick yours.

### Track A: not a coder (most of the cohort)

1. **File issues with the diagnostics attached** (section 5). That's the core contribution.
2. **Tell us which job boards you use.** Platform coverage is the roadmap — the app knows the 10 platforms listed in section 1, and the next ones come from where testers actually apply. An issue that says "I do all my applications on <site>" tells us where to go next.
3. **Report verdict mismatches** — "the app said Submitted but no email" is the most valuable report there is. (In the app you can also fix the record yourself: the row's **Correct record…** button removes a wrong submission with your reason — nothing is silently deleted.)
4. **Code-curious?** Issues labeled **good first issue** on GitHub are small, self-contained tasks — a gentle way in.

### Track B: a coder

1. **The repo is public:** github.com/ogungbadeshalom/jobly. Fork it, make a branch, open a pull request — **small PRs, one change each**.
2. **The house rules:**
   - **Test-first.** Tests prove the fix — a change without a test isn't done.
   - **Evidence over claims.** Show the run, the log, the screenshot — not "this should work".
   - **Small PRs.** Easier to review, easier to revert.
3. **Where the design lives:** [docs/architecture.md](architecture.md) explains how the app fits together, and the [docs/RESEARCH-*.md](.) papers explain the *why* behind the hard parts (ATS form playbooks, captcha solving, the Workday anatomy, the sensible-defaults policy).
4. **Pick a task** from issues labeled **good first issue**, or file one for what you plan to fix.

---

## 7. Tester etiquette

1. **Real applications go to REAL employers.** The review pause is your protection — read the filled form before you click **Submit application**, every time.
2. **Your license key is personal.** Usage is tracked **per key** — each submitted application counts against your key's allowance, and the app tells you in plain words when it's used up (ask the owner for a refill).
3. **Don't share the installer or your key** outside the tester cohort.
4. **Keep the Guided setting.** The golden rule — nothing sends without your click — lives there. (A Full-auto mode exists in Settings; it is not part of this preview.)
5. **One Jobly at a time.** If you double-launch, the open window just comes to the front — that's on purpose, so two copies never apply to the same job twice.

---

## 8. The scoreboard

Open **Analytics** in the sidebar. Your testing feeds it:

- **Per-platform success rates** — submitted vs. attempts for each of the 10 platforms, so "which sites actually work" stops being a guess.
- **Failure reasons** — a bar per reason; the tallest bar is the biggest obstacle, and your reports are how it falls.
- **Overall success rate** and the **last 14 days** of activity.

Everything there is computed locally from your own ledger — nothing leaves your machine. Check it after a week of testing: the numbers moving is the difference you made.

---

*This guide reflects the app on main as of January 2027: license-key activation with persistence, the Welcome wizard, chat-first runs with plan → Proceed, the Guided submit gate (the app fills, you click Submit), honest verdicts with unknown-submit resolution, skip-with-reason on captcha, the on-disk diagnostics (`apply-state/`), the correction path for submitted rows, per-key quota, and the Analytics view.*
