# UX Design Brief — User ↔ Agent Interaction

**Status:** proposal for the next development cycle · 2026-12-16
**Scope:** conversation UX, act-or-ask contract, autonomy settings, panel↔chat unification
**Benchmark sources:** Jobly code (primary), Actify build artifacts (`Desktop/REA ACTIFY/actify-extracted`, obfuscated — IPC surface readable), general agent-UX best practice (OpenAI Operator / ChatGPT tasks, Claude plan mode & permission UX — from knowledge, uncited; treat those patterns as design references, not sourced requirements)

---

## 0. The defect, precisely

Real user report: user typed

> "Apply to the 3 best-fit jobs in my queue. Use my saved Chrome profile, attach my resume. Don't auto-submit"

Jobly answered **"jobs found for you"** and went silent. Root cause chain, verified in code:

1. **Intent detected, then dropped.** `detectJobIntent` (`src/main/intent-router.ts:42`) correctly classifies this message as `'apply'` — `\bapply\b[^.?!]*\b(jobs?|...)` matches. But the router's result is collapsed to a boolean before use: `chat.ts:110` computes `detectJobIntent(userText) !== null` and `index.ts:662` wires `detectIntent: (t) => detectJobIntent(t) !== null || isJobIntent(t)`. The `'apply'` branch of the discriminated union **never fires**. Every job-ish message, including "apply to my queue", runs the *search* pipeline, whose narration ends with "They're in the 'Jobs found for you' panel" (`chat.ts:58`) — announcing instead of acting.

2. **No bridge from chat to the apply pipeline.** The apply machinery exists and is good — `apply:start` (`index.ts:719`) gates on profile/email, enqueues approvals, launches CDP Chrome — but it is reachable **only** via `ApplyPanel`'s "Start applying" button (`ApplyPanel.tsx:208`). The chat has no handler for it. The user had to *know the magic button*.

3. **The composer goes dark during modals.** `App.tsx:1109` disables the composer whenever any modal is open ("Close the open dialog to chat…"). A run in progress locks the chat out at the exact moment the user most wants to talk to the agent ("skip this one", "why is it stuck?").

4. **Narration is capped at search.** `chat:status` lines exist for search only. The apply run narrates through `AgentActivity` (collapsed one-liner, `AgentActivity.tsx`) and `RunProgressModal` — three disconnected surfaces (chat pane, activity tree, run modal, apply panel) with no shared spine.

The pattern behind all four: **the agent announces and stops, and the user must learn a GUI to continue.** This brief defines the fix as a UX contract, then concrete changes.

---

## 1. Conversation UX: multi-step requests become plans

### 1.1 The core loop: Detect → Plan → Confirm → Execute → Report

Every imperative chat message that implies work follows one loop. Concretely for the reported message:

| Stage | What happens | Where it renders |
|---|---|---|
| **Detect** | `detectJobIntent` returns `'apply'` with modifiers parsed from the message: `{ count: 3, selector: 'best-fit', profile: 'saved', attachResume: true, submit: false }` | invisible |
| **Plan** | Agent replies with a **plan card**: "I'll apply to your 3 best-fit jobs (Acme 92% · Globex 88% · Initech 84%) using your saved Chrome profile, attaching `resume.pdf`. I'll fill each form and pause for your review — nothing gets submitted without you." + buttons `[Start now] [Edit plan] [Cancel]` | new **plan card** in chat (message with structured actions) |
| **Confirm** | User clicks **Start now** (or types "go"). Plan card flips to **execution state** | same card |
| **Execute** | Card shows live per-job rows mirroring the queue state machine: `Acme — filling… → awaiting your review [Review]` | plan card + RunProgressModal stays available |
| **Report** | On completion the card summarizes: "3 filled · 2 awaiting your review · 1 skipped (login wall)" with per-row actions | card + final chat message |

### 1.2 Plan cards: the central new UI element

A **plan card** is an assistant message carrying structured data (new IPC: `chat:plan`), rendered as a bordered block in the transcript:

```
┌──────────────────────────────────────────────────────┐
│ ⚡ Plan — Apply to 3 best-fit jobs                    │
│                                                      │
│ 1. Acme Corp — Senior Engineer (92%)     will fill   │
│ 2. Globex — Frontend Engineer (88%)      will fill   │
│ 3. Initech — Full-stack (84%)            will fill   │
│                                                      │
│ Chrome profile: Saved-Work  ▾   Resume: resume.pdf ✓ │
│ Submission: held for your review on each job  (lock) │
│                                                      │
│ [▶ Start now]   [Edit]   [Cancel]                    │
└──────────────────────────────────────────────────────┘
```

Rules:
- A plan card is **an offer, not an announcement**. It has buttons; it waits. This is the single sentence that fixes the reported bug.
- Any row can be excluded inline (same `excluded` flag the queue uses).
- "Don't auto-submit" in the message **pins** the submission line as a visible lock. If the user's phrasing is ambiguous about submission, the lock defaults ON — Jobly never auto-submits unless the current autonomy setting says otherwise (§3).
- Mid-execution the same card shows per-row live state (bound to `apply:queue` broadcasts, which already exist and drive the run modal — reuse, don't fork).

### 1.3 Intent model: from boolean to router table

Replace the boolean collapse with a real dispatch. Specific handlers (main process, pre-LLM like today's search path):

| Intent (`JobIntent`) | Handler today | Handler required |
|---|---|---|
| `search` | pipeline → JobsModal + narration | keep |
| `match` | pipeline + resume-study line | keep |
| `apply` | **falls through to search** | new `applyHandler`: parse scope (count/selector/specific company), plan card → on confirm: enqueue + `apply:start` |
| `apply-status` | none | new: "where are my applications?" → reply from `apply:queue` rows ("Acme: filled, awaiting your review") |
| `queue-manage` | v0.4.x (#265): "wipe/clear queues", "stop the run", "remove failed jobs", "re-include excluded" → `QueueManager` (`queue-manage.ts`) via the panel's own actions; destructive wipes arm-and-confirm (#189 pattern) | keep; "skip Acme" / "retry Globex" per-row selection is still future work |
| `review-submit` | none | new: "submit the Acme application" → routes through the same review payload flow as the panel button (never a shortcut past the gate) |

Implementation shape (respects the existing architecture): `chat.ts` keeps one entry point; the `jobSearch` handler slot becomes `intentHandlers: Partial<Record<JobIntent, PipelineFn>>`. `index.ts` registers each handler. The LLM path stays as fallback for chat that matches no intent. `detectIntent` boolean is deleted; `chat.ts` switches on `detectJobIntent(t)` directly.

Modifier parsing (`count: 3`, "best-fit", profile names) is a small deterministic parser in `intent-router.ts` — regex-based like the rest, unit-tested. "Best-fit" = top-N by `fitScore`, which the queue already orders by (`apply-queue.ts` `fitScore` field, "best-fit-first processing order").

### 1.4 Comparison: Actify's interaction model

Read from the obfuscated build (preload IPC surface is legible):

- **Automation is conversation-scoped.** Actify's `findRunConflict` keys sessions by `conversationId` — "This chat is already running a job automation. Let it finish or stop it." Runs belong to chats, not to a global slot. *Jobly should adopt this:* the plan card lives in the conversation that created it; a second automation request in the same chat gets "already running" with a Stop affordance, not silent parallel chaos.
- **Typed blocker prompts, with reload recovery.** Distinct request kinds — `otp_response`, `password_response`, `dialog_response`, `auth_token_response` — plus `get-outstanding-prompts` so a reloaded renderer re-shows prompts still awaiting an answer. *Lesson for Jobly:* our blocker modal (`applyBlocker`) is render-state only; a reload loses it. Persist outstanding blockers in the main process and re-emit on subscribe, like `agent-activity:subscribe` already does.
- **Per-job controls exist at the IPC layer** (`skipJob`, `retryJob`, `removeJob`, `stop`) — same shape as Jobly's `apply:toggle-excluded/retry/remove-row/cancel-all`. Feature parity is fine; the gap is that **Actify exposes these from the chat surface too** (chat is the primary shell there). That is this brief's §4.
- **Run outcomes are first-class records** (`run_outcomes.jsonl` with per-session per-job outcomes + reversal records). Jobly's analytics derives from live queue rows; an appendable outcome log is the better source for "what happened in that run" chat answers.

### 1.5 Comparison: best-in-class agent patterns (general best practice)

The mechanics below are the widely-adopted patterns across operator-style agents (OpenAI Operator / ChatGPT tasks, Claude plan mode and permission prompts); no per-claim citations — they are design references, not sourced requirements. The ones that map directly onto Jobly:

- **Plan-preview-then-execute** (Claude Code plan mode, Operator's step preview): the agent shows what it will do and waits for approval. Jobly's plan card is exactly this, scoped to job applications.
- **Takeover moments are explicit handoffs** (Operator pauses for login/password entry; Actify's password/OTP prompt taxonomy): the agent never types credentials itself; it announces "I need you" and waits. Jobly already does this for CAPTCHA/OTP (`pauseForBlocker`) — extend the same treatment to login walls: **pause, don't fail.** Today a login wall at navigation = `failed` with reason (`apply-agent.ts:1297-1307`); the user then must know to Retry. It should become a blocker state: "Acme needs a login — sign in in the Chrome window, then Continue" with the same modal pattern already used for CAPTCHA.
- **Streaming narration beats final summaries** (both Operator and Claude Code stream intermediate steps): Jobly's search pipeline does this (`onStatus` per source batch); the apply run does not narrate into chat at all ("chat narration banned — issue #102/#106 contract"). That ban was correct when chat and run-modal were rivals for the same real estate; with plan cards owning execution state in-chat, per-stage narration returns **into the card**, not as free-floating chat lines.

---

## 2. The silent-failure rule: act or ask, never announce-then-stop

### 2.1 The contract

> **Every assistant turn ends in exactly one of: (a) an action taken or in progress, (b) a question back to the user, (c) an offer with buttons (plan/offer card), or (d) a terminal report. "I found jobs for you" with no next step is a bug class, not a style.**

Enforcement is testable at the message layer: `handleChatSend` returns `{ assistant, jobSearch }` — add an assertion surface (dev-mode only) that every produced assistant message contains at least one of: an in-flight executionId, a `chat:plan` payload, or ends with a question/offer. CI test `chat-never-announces-then-stops.test.ts` runs the existing narration corpus (search success, search empty, search error, apply plan, blocker, gateway-busy) against the rule.

### 2.2 Confirmation gates: when to ask vs proceed

One table, keyed by consequence. This codifies what the codebase already does piecemeal:

| Action | Gate | Rationale |
|---|---|---|
| Search jobs | none — proceed | read-only, reversible |
| Score/match jobs | none — proceed | local computation |
| **Fill a form in Chrome** (agent opens real browser) | **plan card confirm once per run** | consequential (visible automation on user's machine, their identity) |
| Pause at review (`awaiting-review`) | hard gate — always ask | nothing submits without review (existing core safety property, `apply-queue.ts:24-26`) |
| **Submit** | hard gate — panel review flow only; chat may *request* it but renders the same review UI | existing `submit only from awaiting-review` invariant is non-negotiable |
| Skip/exclude a job | none — proceed, narrate | reversible (`excluded` flag toggles back) |
| Retry a failed job | none — proceed, narrate | cheap |
| Cancel a filling job / stop entire run | inline confirm (one click, not a modal) | destructive-ish, mid-run |
| Learn an answer (`apply:learn`) | proceed, but narrate what was stored ("Saved: ' Are you authorized…' → Yes") | user data, but already exposed in panel |
| Open a new Chrome profile / create profile | ask (plan card handles it: profile picker inline) | touches user identity |

Two rules of thumb that generate the table: **the harder something is to undo, the earlier the gate**; **gates attach to the plan, not scattered per-step** (a run = one plan confirm + the per-job review gate; everything between narrates without asking).

### 2.3 Progress narration cadence

- **Per stage transition, not per token:** form-scraped → "Reading Acme's application form…"; filled 8 fields → "Filled 8 of 11 fields"; blocker → pause + question; review → "Acme is ready for your review" + Review button. Stage transitions already exist as `onActivity` events — plan card subscribes to them (no new event plumbing).
- **Never more than one line per ~5s of work** (search pipeline already behaves this way with its 250-300ms scripted delays; apply runs get it from real state changes, not timers).
- **Silence ceiling: 20 seconds.** Any pipeline step exceeding 20s must emit a "still working on X…" heartbeat. Today `searchJobPond` can run minutes with only per-batch progress (issue #112 fixed search; the *apply* run has no chat heartbeat at all). Track with a watchdog timer in the plan card, not per-pipeline code.
- **Blockers surface in three places simultaneously:** plan card row, blocker modal (existing), and a chat line with the Continue action mirrored as a chat button ("[I solved it — continue]"). The user chooses their surface; the state is shared.

### 2.4 Blocker taxonomy (extend Actify's, mapped to Jobly)

| Blocker | Today | Brief |
|---|---|---|
| CAPTCHA | `pauseForBlocker('captcha')` modal | keep; mirror continue-button into plan card + chat |
| OTP not found | `otp-timeout` blocker | keep; add "paste the code here" as chat input alternative |
| Login wall / auth redirect | `failed` row | **change to blocker pause**: "Sign in in the Chrome window, then Continue" (reuses blocker modal + `blocker-continue` IPC unchanged) |
| Profile requirements missing (name/email) | `apply:start` returns `{ok:false, blocked}` — panel shows link | chat surfaces same as a question with a Settings deep-link button, *then re-offers the plan* — the request is not lost |
| LinkedIn / loopback target | hard `failed` with reason | keep hard-fail (user directive), but plan card pre-filters LinkedIn jobs **before** confirm so the user sees "2 of 5 will be skipped (LinkedIn)" in the plan itself |
| Gateway busy / unreachable | friendly narration | already correct; add auto-retry offer button ("Retry now") instead of manual re-send |

---

## 3. The autonomy dial

### 3.1 Setting

One user-facing setting in Settings → Agent, stored as a preference (`autonomyMode`), with three levels. It maps onto — never replaces — the existing hard gates:

| | **Ask-first** | **Guided** (default) | **Full-auto** |
|---|---|---|---|
| Plan card before a run | Always confirm | Confirm (same as today's flow) | Preview only, auto-starts after a 5s "Starting in 5… Cancel?" window |
| Review before submit | Every job, every run | Every job (today's behavior) | Only jobs below a per-run confidence bar the user sets (e.g. forms where <80% of required fields were answered); all others submit without pause |
| Filling a new ATS form shape | Confirm first | Proceed, narrate | Proceed |
| Asking learned-answer questions | Ask in chat, wait | Ask in chat, wait | Ask via blocker modal, wait (learned answers still required — the agent never guesses) |
| Stop/skip mid-run | On request | On request | On request (always available, all modes) |

**Invariants across all modes (the ban-avoidance contract):**
1. `submitted` is reachable only from `awaiting-review` in the state machine — Full-auto relaxes the *UI* pause, never the invariant. Implementation: Full-auto auto-approves rows at `awaiting-review` after the confidence check, going through the exact same `apply:submit` path (audit-logged), not a bypass.
2. Anti-bot honesty stays: real Chrome, real fingerprint, no evasion (README + `apply-agent.ts` header). The dial changes *how often the agent pauses for humans*, never *how it evades* — no mode adds stealth behavior.
3. No mode auto-answers questions the agent doesn't know: learned answers and blocker waits apply in all modes.
4. The dial is surfaced where the decision happens: the plan card shows the current mode ("Guided — I'll pause for your review before each submission") so the user's mental model matches the machine's.
5. Architecture doc alignment: "the agent earns autonomy gradually: early runs pause for approval more often" (`docs/architecture.md:45`) — the dial is the user-visible control for this; a future "earned trust" heuristic can suggest (never force) a higher level after N clean runs.

### 3.2 Per-message override

The dial is default, not prison. A message can override for one run: "apply to 5 jobs, don't ask me anything" → plan card shows "⚡ one-time full-auto for this run" with the cancel window. "always ask me first from now on" → updates the preference. The parser lives beside the intent parser; both are deterministic.

---

## 4. Panel ↔ chat unification

### 4.1 Principle: one state, two surfaces

Every queue state change already broadcasts `apply:queue` to all windows (`index.ts:794`, `index.ts:864`); panels re-render from it. **The chat must subscribe the same way.** The plan card is a *view* of `applyStore`, exactly like `ApplyPanel` — that alone fixes drift.

### 4.2 Concretely: every panel action gets a chat path

| ApplyPanel action | IPC | Chat equivalent |
|---|---|---|
| "Start applying" | `apply:start` | "start applying" / confirm plan card |
| "Don't apply" (exclude) | `apply:toggle-excluded` | "skip Acme" / "don't apply to Globex" |
| Re-include | `apply:toggle-excluded(false)` | "include Globex again" |
| Submit (review) | `apply:submit` | "submit Acme" → renders review payload as a chat-embedded card with same fields + Submit |
| Cancel ("Don't apply" at review) | `apply:cancel` | "cancel the Acme one" |
| Retry | `apply:retry` | "retry Initech" |
| Remove row | `apply:remove-row` | "clear the failed ones" |
| Stop entire run | `apply:cancel-all` | "stop everything" (inline confirm) |
| Continue after blocker | `apply:blocker-continue` | "[Continue]" button on blocker chat line |
| Learn answer | `apply:learn` | typed answer in chat in reply to the agent's question |
| Profile pick | `apply:start {profileId}` | "use my Saved-Work profile" — parsed into the plan |

And the reverse direction — **every chat action is visible in the panel**: queue rows change from both surfaces; the panel already re-renders on broadcast. The only missing piece today is chat→action, which §1's intent handlers supply.

### 4.3 Composer unlock

Remove the blanket `modalOpen` composer disable (`App.tsx:1110`). Rules instead:
- Composer stays live during JobsModal/RunProgressModal/blocker — chat messages route through intent handlers, so "skip Acme" works mid-run.
- When a modal *must* be modal (review payload with unsaved edits), the chat returns a one-line reply: "Close the review dialog first, then I can submit" — an *answer*, not a dead composer.

### 4.4 Applications is a sidebar tab (v0.4.0 design decision)

The Applications queue and review UI is a **tab in the sidebar tab strip** alongside Chat, Analytics and Inbox watch — not a floating panel over the chat. Selecting Chat gives the chat column its full width back; switching tabs is the minimize, so no collapse/expand affordance is needed. The run state lives in the `apply:queue` broadcast in App state, so filling continues while another tab is selected and a pending review appears the moment the Applications tab is opened (unsaved review answers also survive tab switches). A filling transition auto-selects Applications; queued-only updates never steal focus from Chat. Analytics and Inbox watch keep their existing dialog surfaces, launched from the same strip.

### 4.5 Reaching state without magic buttons

The reported failure's second half — the user had to discover ApplyPanel's "Start applying". After §1: the plan card **is** the start button, offered at the moment of intent. ApplyPanel remains for queue review (its real job), and its "Start applying" becomes redundant-but-consistent (same handler as the plan card's confirm). No action exists in only one surface.

---

## 5. Implementation order (for the planning cycle)

Rough sequencing with dependencies, sized for PRs:

1. **Fix the routing collapse** (small, unblocks everything): `chat.ts` / `index.ts` stop collapsing intent to boolean; add `applyHandler` that returns a plan-card payload instead of announcing. Even before cards exist, this fixes the reported bug — "apply" intents get a correct "here's what I'll do" + pointer, not a search.
2. **Plan card renderer + `chat:plan` IPC** (medium): card component, confirm/cancel wiring to `apply:start`, live rows bound to `apply:queue`.
3. **Intent handlers for queue-manage / apply-status / review-submit** (medium): table §4.2, each a thin IPC call + narration; deterministic tests per phrase family.
4. **Silence ceiling + blocker unification** (small): watchdog in plan card; login-wall → blocker pause reusing `blocker-continue`; persist outstanding blockers in main.
5. **Autonomy dial** (medium): preference + plan-card integration + Full-auto auto-approve path with confidence bar; invariants test (`apply-safety.test.ts` extension).
6. **Composer unlock + chat-embedded review card** (medium-large): §4.3, §4.2 review flow.

Each PR keeps the existing test discipline (every behavior change ships with tests — `docs/architecture.md:99`).

---

## 6. Open questions for the planning session

- Confidence bar for Full-auto submit (what fraction of required fields answered counts as "confident"?) — propose 80% + no unanswered *required* fields, tuned from `unansweredRequiredFields`.
- Whether "best-fit" selection should ask when candidates are close (92/91/90) or just take the top N — propose just take top N, show all in the plan card for editing.
- Run-mode naming if Actify-style multi-mode (apply/outreach) ever lands — not now; note that Actify's conflict model assumes it.
