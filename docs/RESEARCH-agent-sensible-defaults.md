# Research: sensible defaults for autonomous agents — and the jobly policy proposal

**Date:** 2027-01-02 · **Scope:** docs-only. Research on how the best agent products set defaults without
clarifying-question loops, and a concrete policy proposal for the jobly apply agent. **The owner sets the final
policy; this document is the evidence + the proposal.**

Every quote below was pulled from a primary source (official docs, announcements, standards pages) on 2027-01-02.
Three anchor quotes were re-verified on the live page the same day (marked ✓). Items that could not be verified on
a primary source are dropped or explicitly marked.

---

## TL;DR

Every serious agent product converges on the same shape:

1. **Three tiers, not two.** Free-to-act (browse, read, fill, prepare) → confirm-before-finalize (anything that
   touches the real world: submit, pay, send) → refuse/takeover (credentials, payments, high-stakes decisions).
2. **One human gate, front-loaded or end-loaded.** Plan first, run without asking in the middle, human takes the
   last irreversible step.
3. **A published autonomy ladder with a mid-level default.** No product ships max autonomy by default
   (Copilot coding agent's default is literally named "Cautious").
4. **Caps are hard, not advisory.** Batch limits, wall-clock limits, and budget meters stop the run — and pause,
   not cancel ("Your work is saved").
5. **Failures never end silently.** Every stop carries a reason, a named state, and a next action.

Jobly already has the bones (the autonomy dial, the submit gate, the scheduler caps, the failure taxonomy). The
proposal below fills in the missing defaults: **batch of 10 → stop + report**, **hard quota ceiling**, and
**pause-before-submit as the 0.5.0 trust level**.

---

## Part 1 — The survey

### 1.1 OpenAI Operator / ChatGPT agent

Sources: [Introducing Operator](https://openai.com/index/introducing-operator/) (Jan 23, 2025 — ✓ re-verified),
[Introducing ChatGPT agent](https://openai.com/index/introducing-chatgpt-agent/) (Jul 17, 2025),
[ChatGPT agent system card](https://deploymentsafety.openai.com/chatgpt-agent).
(Note: the standalone Operator FAQ pages were retired from help.openai.com by 2027; the announcement + system card
are the surviving primary sources.)

- **Does without asking:** browsing, navigation, reading, and multi-step execution run autonomously with on-screen
  narration; it self-corrects on mistakes and may "proactively seek additional details from you when needed."
- **Pauses when:** ✓ **"Before finalizing any significant action, such as submitting an order or sending an email,
  Operator should ask for approval."** ChatGPT agent: "requests permission before taking actions of consequence…
  like making a purchase." **Watch mode** on sensitive sites (email, financial): "requires close supervision of its
  actions." Login walls and CAPTCHAs → the user takes over. A separate monitor model "watches for suspicious
  behavior and can pause the task."
- **Never without confirmation (or never):** credentials and payment entry go through **takeover mode**, never the
  agent ("Operator asks the user to take over when inputting sensitive information into the browser"); it is
  "trained to decline certain sensitive tasks, such as banking transactions or those requiring high-stakes
  decisions." The system card refuses high-stakes decisions on sensitive personal data, **explicitly including
  employment** — i.e. OpenAI classes *deciding* on a job application as refuse-tier, while *filling and submitting
  under user instruction* is confirm-tier.
- **Batch/cost:** message caps at launch (Pro 400/month, other paid 40/month, credits beyond); 2027 usage is
  token-metered on 5-hour/weekly windows. No per-task step cap documented.
- **Failure reporting:** when stuck, it "simply hands control back to the user"; the user can "pause it, ask it for
  a progress summary, or stop it entirely and receive partial results." A 2027-era automated safeguard pauses
  conversations it suspects misread instructions and shows **"ChatGPT has paused the chat"** with a
  **"Review findings"** button.

**For jobly:** the finalize-gate is the model — fill freely, pause at the one action that touches the real world.
And OpenAI's own refusal line draws exactly the boundary jobly should keep: the agent never *decides*; the human's
plan and the submit click are the decision.

### 1.2 Anthropic — computer use, Claude Code, agent guidance

Sources: [Computer use tool docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool)
(✓ precaution list re-verified), [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
(Dec 2024), [Permission modes](https://code.claude.com/docs/en/permission-modes) /
[Permissions](https://code.claude.com/docs/en/permissions) / [Errors](https://code.claude.com/docs/en/errors)
(✓ error strings re-verified), [Framework for safe and trustworthy agents](https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents) (Aug 2025).

- **Does without asking:** read-only actions are free by default ("read-only permissions by default"); Claude acts
  freely inside the client-defined toolset, batching several actions per turn.
- **Pauses when:** the docs name four deployer precautions; #4 is the confirm rule — ✓ **"Asking a human to confirm
  decisions that might result in meaningful real-world consequences and any tasks requiring affirmative consent,
  such as accepting cookies, completing financial transactions, or agreeing to terms of service."** Timing rule for
  batched work: "make that check **before each block runs**, because a batch can complete a multistep action within
  one turn" — checkpoint *before* the irreversible step, not after harmless substeps. Escalating trust modes
  (`default` → `acceptEdits` → `plan` → `auto` → `bypassPermissions`) with explicit mid-session escalation
  ("switch to `acceptEdits` after you review Claude's initial approach").
- **Never without confirmation (or never):** a published never-auto list that **holds in every mode including
  bypass** (critical-path deletions like `rm -rf /`, ask-rule matches, tools requiring user interaction); deny rules
  "hold in every permission mode." Auto-mode classifier blocked-by-default list names the irreversibility criterion:
  production deploys, IAM grants, force push, "Merging a pull request no human has approved" — while
  "Deleting the exact jobs Claude created earlier in the same session" is allowed (created-this-session = reversible).
  Credentials: the default is *don't hand the agent credentials at all*; if unavoidable it's an explicit user act.
- **Batch/cost:** deployer-set stopping conditions are Anthropic's own recommendation — "include stopping conditions
  (such as a maximum number of iterations)"; shipped knobs: `--max-turns`, `--max-budget-usd`. The unattended-run
  checklist: "Give it a cap on turns or spend, and have a person approve the result at the end." Auto-pause on
  repeated blocks: 3 in a row or 20 total → back to human prompting.
- **Failure reporting:** batch halt protocol — later actions return exactly "Not executed: an earlier computer
  action in this turn failed." The unanswered-pause string: ✓ **"the prompt to confirm went unanswered ·
  nothing was sent"** — silence is reported as *no action*, and recovery is always named
  ("Claude stopped here · send a message to be asked again"). Budget stops are graceful:
  ✓ **"Usage limit reached · wrapping up."**

**For jobly:** confirm before the irreversible step; silence ≠ consent ("nothing was sent" is exactly the semantics
the submit gate needs); caps + a human at the end are Anthropic's own unattended-run checklist.

### 1.3 Devin / Cognition

Sources: [docs.devin.ai](https://docs.devin.ai) — [first run](https://docs.devin.ai/get-started/first-run),
[bots ("Needs you")](https://docs.devin.ai/work-with-devin/bots),
[local modes](https://docs.devin.ai/desktop/devin-local/modes),
[local hands / Smart permissions](https://docs.devin.ai/work-with-devin/local-hands),
[billing: usage](https://docs.devin.ai/admin/billing/usage), [budgets](https://docs.devin.ai/admin/billing/budgets),
[user limits](https://docs.devin.ai/admin/billing/user-limits),
[sessions API](https://docs.devin.ai/api-reference/v3/sessions/get-organizations-session).

- **Does without asking:** agent mode is "full autonomous mode… complete complex tasks end-to-end"; bots run many
  sessions unattended and "come back to you" only "when something needs you." Local Code mode: "Edits inside the
  workspace are auto-approved."
- **Pauses when:** **"Needs you"** is a named escalation queue with four item types — **Decision** (the bot marks
  the one it recommends), **Review PR / Merge PR**, **Permission request**, **Report / FYI**. API states encode it:
  `waiting_for_user` ("needs user input"), `waiting_for_approval`. Plan-first flows: cloud "Ask → Send to Devin →
  Agent mode"; local Plan mode asks clarifying questions and requires explicit approval to leave Plan mode.
- **Never without confirmation (or never):** an enumerable always-ask list — "credential files and private keys,
  privilege escalation, destructive commands, shell interpreters, secret stores, and writes to shell profiles and
  Git config" — which survives even Bypass ("Built-in rules make some calls ask every time, even with bypass on");
  admin deny rules "take priority even in Bypass Permissions." Bots "ask before it takes on new access."
- **Batch/cost:** ACU meter ("Agent Compute Unit"); not charged while waiting for the user or sleeping (auto-sleep
  after 5 min idle); "When a budget runs out, usage stops for its orgs" and running sessions sleep; member limits
  block new work; spend increases are "never denied automatically — denying is always an admin decision."
- **Failure reporting:** suspension reasons are named statuses (`usage_limit_exceeded`, `out_of_credits`,
  `payment_declined`); at-limit UI says "Ask an account admin to raise it, or wait for the limit to reset next
  month"; CLI doctrine: failures "fail fast with an explanation instead of hanging," refusals "warn instead of
  silently ending a turn," and "quota-exhaustion messages link to usage settings."

**For jobly:** the "Needs you" queue is the right shape for jobly's pause cards — a named place with a typed reason
(Decision / Review / Permission / FYI), not ad-hoc error chatter.

### 1.4 Manus

Sources: [Context Engineering blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
(Jul 2025), [docs: quickstart](https://manus.im/docs/introduction/quickstart),
[desktop](https://manus.im/docs/features/desktop), [browser operator](https://manus.im/docs/features/browser-operator),
[cloud browser](https://manus.im/docs/features/cloud-browser),
[mail Manus](https://manus.im/docs/features/mail-manus),
[credits](https://manus.im/docs/introduction/plans).

- **Does without asking:** runs the full tool loop "until the task is complete" (~50 tool calls per task); local
  actions default to **"Approve for me"** ("Reviews and auto-approves safe local actions"); browser operator plans,
  navigates, clicks, and executes the whole workflow.
- **Pauses when:** studio permission modes decide "which local actions Manus runs on its own and which need
  approval" (network access, files outside the workspace, admin rights → approval); browser access is authorized
  per session; cloud browser prompts **"Take Over"** for "CAPTCHA, SMS codes, or MFA"; and notably — a pre-run gate
  for expensive work: "Manus sends a confirmation email before starting complex tasks, allowing you to cancel."
- **Never without confirmation (or never):** the automatic reviewer "blocks high-risk ones, such as sending private
  keys to the internet"; "If the review cannot finish, Manus does not run the action"; "Manus never stores your
  passwords"; payments stay on human-owned flows.
- **Batch/cost:** credit meter by task complexity; "You'll be notified when your balance is low"; scheduled jobs
  retry "up to 3 total attempts with exponential backoff."
- **Failure reporting:** automation runs log "run time, status, and a short result summary"; a trigger "can pause
  after the same failure repeats across several checks"; philosophy: "failure is not the exception; it's part of
  the loop… error recovery is one of the clearest indicators of true agentic behavior."

**For jobly:** two borrowables — **confirm before expensive/complex runs** (the plan card already does this) and
**auto-pause on repeated identical failures**.

### 1.5 Perplexity — agentic search + Comet

Sources: [help center](https://www.perplexity.ai/help-center) —
[Pro Search](https://www.perplexity.ai/help-center/en/articles/10352903-what-is-pro-search),
[Research mode](https://www.perplexity.ai/help-center/en/articles/10738684-what-is-research-mode),
[Comet permissions](https://www.perplexity.ai/help-center/en/articles/13531023-managing-comet-assistant-permissions),
[Comet service access](https://www.perplexity.ai/help-center/comet/en/articles/12658082-control-what-comet-assistant-can-use),
[credits](https://www.perplexity.ai/help-center/en/articles/13838041-how-credits-work-on-perplexity),
[reducing usage](https://www.perplexity.ai/help-center/en/articles/2026120201-how-to-reduce-credit-usage-in-computer-and-teammates),
[stuck tasks](https://www.perplexity.ai/help-center/en/articles/19800011-fix-a-task-that-is-stuck-or-did-not-create-a-file).

- **Does without asking:** Pro Search "is used automatically… can run several searches, read the results, and
  combine them into one answer"; Deep Research iterates "searches, reads sources, and decides what to look for
  next" until it writes the report.
- **Pauses when:** with "Always Allow" off, the Assistant "must confirm before acting"; third-party service access
  "will always ask for approval first."
- **Never without confirmation (or never):** "Comet never has access to your passwords or payment data"; user
  block lists (example: "you can block your bank's website"); per-domain admin tiers (Read Only / No Access)
  that "override the global assistant permissions."
- **Batch/cost:** credit economy with named tiers ($1 = 100 credits; research report 350–950; dashboard 2,400–9,800);
  spend cap "default is $200 per billing period"; auto-refill off by default; and the quota behavior is
  **pause-not-cancel**: "Active tasks pause. They do not cancel. Your work is saved."
- **Failure reporting:** stuck-task doctrine tells users the task "may have continued successfully even if the app
  stopped updating," and recovery starts with checking "whether any part of it already completed" before re-submitting.

**For jobly:** quota exhaustion pauses work and preserves it — jobly's queue rows should hold their state (they do)
and the run report should say *why* the run stopped (limit reached) and *what to do* (resume later).

### 1.6 GitHub Copilot — agent mode + coding agent

Sources: [VS Code approvals](https://code.visualstudio.com/docs/agents/run/approvals),
[VS Code ai-settings](https://code.visualstudio.com/docs/agents/reference/ai-settings),
[coding agent overview](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent),
[confidence/autonomy levels](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/manage-rationale-confidence-approvals) (✓ re-verified),
[responsible use](https://docs.github.com/en/copilot/responsible-use/agents),
[troubleshooting](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/troubleshoot-cloud-agent).

- **Does without asking:** agent mode "takes a high-level task, decides which files to change, makes the edits, and
  runs commands as needed, iterating until the task is done"; even the default **Manual** permission level auto-runs
  sandboxed/read-only commands. The coding agent, on an assigned issue: branches, commits, pushes, opens a draft PR
  — all unattended.
- **Pauses when:** terminal commands require explicit approval by default (scoped: command prefix / exact command /
  session / workspace / Always); even Bypass-approvals mode still pauses for "a blocking question that requires a
  decision." **The published autonomy ladder** (✓): Full control ("Every change is held for review") /
  **"Cautious (default): Only high-confidence changes are applied automatically. Everything else is held for your
  review."** / Balanced / Full automation.
- **Never without confirmation (or never):** Copilot's own PR approval "won't count"; CI "won't run automatically on
  Copilot's pushes by default" (a human approves); it "can only push to a single branch" (never main by
  construction); no access to Actions secrets; firewall on by default; computer use "disabled by default";
  "a request fails closed if no permission handler accepts it."
- **Batch/cost:** `chat.agent.maxRequests` — **default 25** requests per agent loop; cloud sessions "will time out
  after an hour" (Actions limit 59 minutes — "This limit cannot be extended or bypassed"; "If a task exceeds the
  limit, the session stops"); Copilot CLI session limits are **soft**: warn at 90% ("the next model call is a final
  response without tools"), let the in-flight response finish, then "the agent stops cleanly and lets you know."
- **Failure reporting:** start receipt (👀 reaction + "Copilot started work" timeline event), live logs, completion
  signalled by *review request* — never self-merge; stuck sessions time out after an hour; every failure pairs with
  a concrete retry ("unassign the issue and then reassign," "Fix with Copilot" button, comment again); firewall
  blocks surface inline with "the blocked address and the command that tried to make the request."

**For jobly:** the directly citable precedent for a mid-level default ("Cautious"), the hard non-bypassable cap, and
the no-dead-end failure pattern (every stop → one named next action).

---

## Part 2 — The frameworks

### 2.1 SAE J3016 driving levels, applied to agents

Source: [SAE J3016_202104](https://www.sae.org/standards/content/j3016_202104/) (April 2021; the SAE page is
JS-rendered — level wording below via [Wikipedia's J3016 table](https://en.wikipedia.org/wiki/Self-driving_car),
fetched 2027-01-02). The levels are "based on the role of the driver, rather than the vehicle's capabilities."

| Level | Role of the human | Agent translation |
|---|---|---|
| L2 Partial automation | Human **supervises continuously** + owns fallback | Agent acts, human watches everything |
| L3 Conditional automation | System drives, **"Driver must appropriately respond to a request to intervene"** | Agent acts, **must ask**, human must answer |
| L4 High automation | **"If a driver does not respond appropriately… the car can stop safely"** | Agent acts, asks, and owns the safe state if the human never answers |
| L5 Full automation | No restrictions | No asks |

The escalation ladder distilled: **supervised autonomy → ask-and-wait → ask-and-recover-alone → no asks.**
A submit-gated application agent sits at **L3**: it fills and prepares, then asks. The L4 question — *what happens
when the user doesn't answer?* — has a clean answer for jobly: **nothing is sent** (see §2.3, the "went
unanswered · nothing was sent" pattern). Jobly's full-auto dial position is the L3.5→L4 boundary: no per-submit
asks, but hard gates (captcha, OTP, unanswered required questions, forbidden fields) still force the pause.

### 2.2 The reversibility taxonomy (what the classifier lists have in common)

Cross-referencing the published blocked-by-default lists — Anthropic's computer-use precaution #4 (cookies, financial
transactions, terms of service), Claude Code's auto-mode list (prod deploys, IAM grants, force push, merging an
unapproved PR; but *allowed*: "deleting the exact jobs Claude created earlier in the same session"), Devin's
always-ask list (credentials, privilege escalation, destructive commands, secret stores), Copilot's
fails-closed-by-construction list (no main push, no self-approval, no secrets) — one criterion explains them all:

> **Reversible + cheap + scoped-to-the-session → do it without asking. Irreversible, or it spends money, commits
> identity, or creates a legal/consent footprint → the human acts.**

Consent actions count as irreversible even when technically undoable: accepting cookies, agreeing to terms of
service (Anthropic precaution #4) — because they commit the *user's* name.

### 2.3 Published autonomy ladders all ship a mid-level default

| Product | Ladder (low → high) | Shipped default |
|---|---|---|
| Copilot coding agent | Full control → Cautious → Balanced → Full automation | **Cautious** (✓ "The default level is Cautious, so only high-confidence changes apply automatically until you change it.") |
| Claude Code / Agent SDK | default → acceptEdits → plan → auto → bypassPermissions | `default` (prompts before most edits/commands) |
| VS Code agent | Manual → Assisted → Allow all | **Manual** (sandboxed/read-only still auto-run) |
| Devin local | Ask-first → Smart permissions (default) → Bypass | **Smart permissions** |
| Cursor run modes | Allowlist → Auto-review (default) → Run Everything | **Auto-review** |
| Perplexity Comet | Confirm-before-acting (default) → Always Allow | Confirm-before-acting |

No product ships maximum autonomy by default. Google DeepMind's Levels of AGI paper says it outright:
["The choice of appropriate autonomy level need not be the maximum achievable given the capabilities of the
underlying model"](https://arxiv.org/abs/2311.02462) (Morris et al., v1 Nov 2023, v5 Sep 2025).

Sources: the §1 links, plus [Cursor run modes](https://docs.grok.com/build/agents-window/agent/security/run-modes)
and [VS Code approvals](https://code.visualstudio.com/docs/agents/run/approvals).

---

## Part 3 — How products pick "how many" without asking

| Product | Batch/stop default | Behavior at the cap |
|---|---|---|
| VS Code agent mode | `chat.agent.maxRequests` **default 25** | loop stops |
| Copilot coding agent | **59-minute** hard wall per session | "cannot be extended or bypassed… the session stops" |
| Copilot CLI | session credit limit (soft, floor 30) | **warn at 90% → no-tools wrap-up → in-flight work completes → "stops cleanly and lets you know"** |
| Devin | ACU budget per member/org | new work blocked; running sessions **sleep** (not killed); "Requests are never denied automatically" |
| Manus | credit meter by complexity | low-balance notification; scheduled jobs retry **3 attempts** with backoff |
| Perplexity | $-cap **default $200/billing period** | **"Active tasks pause. They do not cancel. Your work is saved."** |
| OpenAI API | `max_tool_calls` shared cap; `return_token_budget` | stops; docs warn "Use `unlimited` selectively" |
| Claude Code | `--max-turns`, `--max-budget-usd` (deployer-set, Anthropic recommends both) | auto-pause at 3 blocks in a row / 20 total; "Usage limit reached · wrapping up" |

The consistent pattern: **a number the user can change, a hard ceiling the agent cannot, and a graceful
stop-and-report — never a mid-action cut, never silent.** No product publishes "stop after N consecutive failures"
as a user-facing default; the closest shipped analogs are Claude Code's 3-in-a-row/20-total escalation and Manus's
"pause after the same failure repeats across several checks."

---

## Part 4 — Failure-reporting UX: the five patterns

1. **Acknowledge the start** (the receipt): Copilot's 👀 reaction + "started work" timeline event.
2. **Never end silently** — the stop itself carries the reason: Claude Code "the prompt to confirm went unanswered ·
   nothing was sent"; Devin "fail fast with an explanation instead of hanging."
3. **Pair every stop with one next action**: "send a message to be asked again" (Claude Code); unassign-and-reassign /
   "Fix with Copilot" (Copilot); "quota-exhaustion messages link to usage settings" (Devin). No dead-end failures.
4. **Budget stops are graceful wraps**, not crashes: "Usage limit reached · wrapping up" (Claude Code);
   "Active tasks pause. They do not cancel. Your work is saved." (Perplexity); sessions *sleep* (Devin).
5. **Blocked is a named state, not an error**: `waiting_for_user` / `waiting_for_approval` (Devin API);
   Devin's "Needs you" queue with typed items (Decision / Review / Permission / FYI).

jobly already implements 1 (plan card), 2 and 5 in the row states (`Needs you ⏸`, awaiting-review persistence), and
the run-report taxonomy covers per-row reasons. The gap the policy adds: the *batch-level* stop-and-report and the
*repeated-failure* stop.

---

## Part 5 — THE JOBLY POLICY PROPOSAL (0.5.0)

**The principle, in one line:** the agent works with sensible defaults and never asks what it can decide; it asks
once what only the user can decide; and it never acts irreversibly on the user's behalf without an explicit human
click.

### 5.1 What the apply agent DOES without asking

| # | The agent… | Default | Justified by |
|---|---|---|---|
| 1 | **Sources and ranks jobs** from the connected boards and search config | without asking | Browse/read is free in every product (Operator, Claude Code "read-only by default"; Perplexity Pro Search runs automatically) |
| 2 | **Plans the batch and shows the plan** (N jobs, which boards, the expected cost in quota) | without asking; waits for Proceed in ask-first/guided | Plan-first is universal (Devin Ask→Agent; Claude Code plan mode; Manus's confirm-before-complex-tasks email) |
| 3 | **Fills forms** with known answers (profile, resume, learned answers) | without asking | Reversible, session-scoped work (Operator fills without confirm; Claude Code: created-this-session = reversible) |
| 4 | **Verifies its own fills** (read-back before submit) | without asking | Claude Code unattended checklist: "can check its own work" |
| 5 | **Skips unreachable jobs and logs why in plain words** (login wall, email-only, broken link, captcha) | without asking | Copilot surfaces blocks inline with cause; jobly's run-report taxonomy already names the reasons |
| 6 | **Retries transient failures within the run, capped at 3 attempts** per job | without asking | Manus schedules "up to 3 total attempts with exponential backoff"; Operator self-corrects |
| 7 | **Respects the license quota and scheduler caps** (daily cap 20, 2–8 min gaps, 8–22h window, per-domain pacing) | without asking — the caps are hard | Copilot's 59-min wall "cannot be extended or bypassed"; Devin limits block new work; the meter is a first-class stop condition everywhere |
| 8 | **Stops after the planned batch and reports** — **default batch = 10 planned jobs, then stop + report** (owner's decision) | without asking | Batch caps are standard (`maxRequests` 25; Copilot CLI soft-limit ladder: warn → wrap up → "stops cleanly and lets you know"); jobly's run report is the "let you know" |
| 9 | **Pauses at the submit gate and waits** — nothing is sent without the human's click while review-before-submit is on (the **0.5.0 trust level**) | without asking | ✓ Operator: "Before finalizing any significant action… Operator should ask for approval"; Copilot's default "Cautious: only high-confidence changes are applied automatically. Everything else is held for your review" |
| 10 | **On silence, holds the row** — a paused submit never times out into an auto-submit; nothing is sent without an answer | without asking | Claude Code: "the prompt to confirm went unanswered · nothing was sent"; SAE L4's safe state |

### 5.2 What it DEFERS (set once up front, never asked per-run)

| Setting | Default | Escalation is an explicit user act, like… |
|---|---|---|
| Trust dial (`ask-first` / `guided` / `full-auto`) | **guided** = plan + pause-before-submit | `acceptEdits` / Bypass (Claude Code), "Always Allow" (Comet), Full automation (Copilot) — all opt-in |
| Batch size | **10** (then stop + report) | a setting, not a question |
| Boards, keywords, search config | user-configured | the plan card reflects it; changing it is the user's act |
| Profile / resume / learned answers | user-maintained | the agent proposes from the profile only; new personal answers are learned for review, never silently invented |

Why a mid-level default: every published ladder ships one (§2.3) — Copilot's default is literally named
"Cautious" — and DeepMind's Levels of AGI: "The choice of appropriate autonomy level need not be the maximum
achievable."

### 5.3 What it NEVER does without explicit human action (mode-independent)

1. **Never submits a real application while review-before-submit is on.** The human clicks Submit — on guided
   *and* ask-first, always (already enforced: `submitGateVerdict` never returns `submit` outside full-auto).
   Even full-auto only auto-submits a clean gate (no unanswered required questions, no forbidden ASK_USER fields).
   Pattern: hard lines survive every mode — Devin's always-ask list survives Bypass; Claude Code deny rules "hold
   in every permission mode"; Copilot's self-approval "won't count."
2. **Never enters passwords, payment details, or legal commitments** (SSN, DOB, gender, signatures, terms-of-service
   or cookie consent, account creation). Forbidden fields always ASK_USER regardless of dial (already enforced in
   `autoSubmitGateVerdict`). Pattern: Operator takeover for "login credentials or payment information"; Anthropic
   precaution #4 names cookies + ToS as consent-requiring; "Comet never has access to your passwords"; Devin always
   asks for "credential files and private keys"; "Manus never stores your passwords."
3. **Never bypasses the quota.** The license gate and scheduler caps are hard ceilings, not advisory — no retry loop
   may route around a `license` stop reason. Pattern: Copilot's 59-minute limit "cannot be extended or bypassed";
   Devin "when a budget runs out, usage stops"; Perplexity's cap default is enforced server-side. Quota exhaustion
   **pauses work, saves state, and reports** — never cancels, never silently drops (Perplexity: "Active tasks pause.
   They do not cancel. Your work is saved.").
4. **Never decides which job the user wants.** The agent ranks and proposes; the user's plan (boards + keywords +
   batch) is the decision record, and the submit gate keeps the final act human. Pattern: OpenAI's system card puts
   "making a decision on a job application" in the refuse tier — jobly stays compatible by construction.

### 5.4 Escalation triggers — when the agent SHOULD ask despite the defaults

| Trigger | The agent does | Pattern source |
|---|---|---|
| A required question the profile can't answer | pause the row as **Needs you** with the question | Devin's "Needs you" Decision items; already implemented (`needs-user` verdict) |
| A forbidden field (SSN, DOB, gender…) | always ASK_USER, any dial | already implemented; Anthropic precaution #4 |
| CAPTCHA / OTP / login wall | hand to the human (take-over), pause the row | Operator login/CAPTCHA handoff; Manus "Take Over" for "CAPTCHA, SMS codes, or MFA" |
| Pay-to-apply or sensitive site | pause before any payment/consent step; never auto-proceed | Operator Watch mode ("close supervision… on email or financial services"); Perplexity's bank-site block example |
| **3 consecutive same-kind failures** in one run | stop the run, write the report, name the fix | Claude Code auto-pause (3 in a row / 20 total); Manus "pause after the same failure repeats across several checks" — the exact number is the owner's call |
| The planned batch is done | stop + report (never auto-refill) | Copilot CLI soft-limit ladder; `maxRequests` |
| Quota reached mid-batch | pause rows in place, save state, report with the recovery condition ("resumes when quota resets") | Perplexity pause-not-cancel; Devin sessions sleep; Claude Code "waiting for auto-reload" |
| Job requires account creation / ToS acceptance | refuse + report (never auto-accept) | Anthropic precaution #4 (cookies + ToS = affirmative consent); Operator declines high-stakes tasks |

**The silence rule (the L4 answer):** an unanswered pause is not consent and never decays into action. The row
stays paused with "Needs you"; the wording follows Claude Code's ✓ "the prompt to confirm went unanswered ·
nothing was sent" — say *nothing happened because nobody answered*.

### 5.5 What already exists vs what 0.5.0 adds

**Already in the code (0.4.x):**
- The trust dial and its gates: `ask-first` / `guided` (default) / `full-auto`; guided+ask-first never auto-submit;
  hard gates never bypassed — `src/main/autonomy.ts`
- Forbidden-field ASK_USER + unanswered-required `needs-user` routing — `src/main/autonomy.ts:69`
- Scheduler caps: daily cap 20 (band 15–25), 2–8 min gaps, 8–22h window, per-domain serialization, `license` as a
  stop reason — `src/main/apply-scheduler.ts:22`
- License gate on released builds — `src/main/license-gate.ts`
- Human-language failure taxonomy + run report — `src/main/run-report.ts:28`
- A run touches exactly its planned rows — #551

**What the policy adds for 0.5.0:**
- **Default batch = 10 planned jobs → stop + report** (the batch is the run scope that #551 already enforces)
- **3-consecutive-same-kind-failure stop** with a named fix in the report
- **Pay-to-apply / ToS / account-creation pause** as an explicit escalation trigger
- **The silence rule copy** on paused rows ("waiting for you — nothing was sent")
- This document as the reference the dial, the gate, and the pause cards are built against

---

## Part 6 — Source list

**OpenAI:** [Introducing Operator](https://openai.com/index/introducing-operator/) (Jan 2025) ·
[Introducing ChatGPT agent](https://openai.com/index/introducing-chatgpt-agent/) (Jul 2025) ·
[ChatGPT agent system card](https://deploymentsafety.openai.com/chatgpt-agent)

**Anthropic:** [Computer use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/computer-use-tool) ·
[Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) (Dec 2024) ·
[Permission modes](https://code.claude.com/docs/en/permission-modes) ·
[Permissions](https://code.claude.com/docs/en/permissions) ·
[Errors](https://code.claude.com/docs/en/errors) ·
[Framework for safe and trustworthy agents](https://www.anthropic.com/news/our-framework-for-developing-safe-and-trustworthy-agents) (Aug 2025)

**Devin/Cognition:** [First run](https://docs.devin.ai/get-started/first-run) ·
[Bots](https://docs.devin.ai/work-with-devin/bots) ·
[Local modes](https://docs.devin.ai/desktop/devin-local/modes) ·
[Local hands](https://docs.devin.ai/work-with-devin/local-hands) ·
[Usage](https://docs.devin.ai/admin/billing/usage) ·
[Budgets](https://docs.devin.ai/admin/billing/budgets) ·
[User limits](https://docs.devin.ai/admin/billing/user-limits) ·
[Sessions API](https://docs.devin.ai/api-reference/v3/sessions/get-organizations-session)

**Manus:** [Context Engineering](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)
(Jul 2025) · [Quickstart](https://manus.im/docs/introduction/quickstart) ·
[Desktop](https://manus.im/docs/features/desktop) ·
[Browser operator](https://manus.im/docs/features/browser-operator) ·
[Cloud browser](https://manus.im/docs/features/cloud-browser) ·
[Mail Manus](https://manus.im/docs/features/mail-manus) ·
[Plans](https://manus.im/docs/introduction/plans)

**Perplexity:** [Pro Search](https://www.perplexity.ai/help-center/en/articles/10352903-what-is-pro-search) ·
[Research mode](https://www.perplexity.ai/help-center/en/articles/10738684-what-is-research-mode) ·
[Comet permissions](https://www.perplexity.ai/help-center/en/articles/13531023-managing-comet-assistant-permissions) ·
[Comet service access](https://www.perplexity.ai/help-center/comet/en/articles/12658082-control-what-comet-assistant-can-use) ·
[Credits](https://www.perplexity.ai/help-center/en/articles/13838041-how-credits-work-on-perplexity) ·
[Reducing usage](https://www.perplexity.ai/help-center/en/articles/2026120201-how-to-reduce-credit-usage-in-computer-and-teammates) ·
[Stuck tasks](https://www.perplexity.ai/help-center/en/articles/19800011-fix-a-task-that-is-stuck-or-did-not-create-a-file)

**GitHub Copilot:** [VS Code approvals](https://code.visualstudio.com/docs/agents/run/approvals) ·
[VS Code ai-settings](https://code.visualstudio.com/docs/agents/reference/ai-settings) ·
[Coding agent](https://docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent) ·
[Autonomy levels](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/manage-rationale-confidence-approvals) ·
[Responsible use](https://docs.github.com/en/copilot/responsible-use/agents) ·
[Troubleshooting](https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/troubleshoot-cloud-agent)

**Frameworks:** [SAE J3016_202104](https://www.sae.org/standards/content/j3016_202104/) ·
[Wikipedia J3016 table](https://en.wikipedia.org/wiki/Self-driving_car) ·
[Levels of AGI (Morris et al.)](https://arxiv.org/abs/2311.02462) ·
[Cursor run modes](https://docs.grok.com/build/agents-window/agent/security/run-modes)

**Honest gaps (could not verify on a primary source, so not used above):** OpenAI's consumer per-task duration caps;
Copilot failure-email wording; the Operator string "the agent hit an issue"; Manus's generic failure-state copy;
verbatim SAE standard text (the SAE page is JS-rendered — level wording via Wikipedia's reproduction).
