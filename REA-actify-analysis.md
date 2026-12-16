# REA ("Reverse Engineer Anything") — analysis for Jobly

**Repo studied:** https://github.com/morluto/rea — cloned at commit `888840d` (Dec 2026, main).
**Date:** 2026-12-16 · **License:** MIT · **Verdict up front:** the brief's premise is wrong in one important way — **there is no "Actify AI" in this repo, and no job-application agent of any kind.** REA is a reverse-engineering *tool platform* that coding agents (Claude Code, Codex, Cursor) call via MCP. It is not an autonomous agent, has zero LLM calls of its own, and does nothing with job applications.

What the repo *does* contain is a large, unusually disciplined body of patterns for **deterministic, evidence-preserving tool design for agents** — which is directly relevant to Jobly's apply-agent. The sections below map what REA actually is, then extract what's adoptable, what Jobly already does better, and what's merely interesting.

---

## 1. What REA actually is (architecture map)

**Product:** "See a feature you like. Understand how it works, down to the binary level." The user asks their *existing* coding agent about an app/game/website; REA supplies ~100+ MCP tools that let that agent inspect native binaries, Electron apps, JS bundles, firmware, network captures, and browser sessions — locally, with no cloud.

**Layer cake (dependencies flow inward — `rea-study/AGENTS.md`, `src/composition/`):**

```
CLI adapter (src/cli.ts, src/cliOneShot.ts)     MCP server (src/server/)
        └────────────┬──────────────┘
   Shared application workflows (src/composition/* — 60+ wires)
        └────────────┬──────────────┘
   Provider adapters (src/providers/, src/browser/, src/ghidra/, src/frida/…)
        └────────────┬──────────────┘
   Domain semantics + contracts (src/domain/* — errors, budgets, evidence)
```

- **Entry points:** `src/main.ts` (MCP server over stdio/HTTP), `src/cli.ts` (one-shot `npx rea-agents analyze-javascript-application …`), plus an installer (`npx rea-agents setup`) that registers the MCP server into the user's coding agent and never touches unrelated software.
- **Agent roles:** none. There is **no planner, no orchestrator, no LLM anywhere in `src/`** (grep for `openai|anthropic|llm|gemini` finds only test-verification scripts). The "agent" in REA's architecture is *the host coding agent*; REA is a deterministic tool library it calls. The orchestration logic lives in two places outside code:
  1. **`rea-study/.agents/skills/reverse-engineer-anything/SKILL.md`** (562 lines, versioned to v64) — the agent-facing playbook: route the target → pick one tool → summary-first paging → evidence ledger → recovery ladder.
  2. **`docs/development/tool-design.md`** — the maintainers' constitution for how tools must behave so agents can use them.
- **A "user request travels end-to-end" like this:** host agent reads the skill → picks ONE tool from the MCP catalog (`open_binary`, `inspect_artifact`, `capture_browser_scenario`, …) → tool runs a deterministic local analysis → returns **inline summary + `parent_evidence_id`** pointing at a complete retained Evidence record → agent pages deeper with `inspect_analysis_view` only for the exact unanswered question → agent composes multi-tool investigations, keeping a **finding ledger** mapping each conclusion → Evidence IDs. REA never calls a model; it optimizes purely for *the calling agent's* token budget and correction loops.
- **Page understanding:** DOM/a11y-tree capture via **Playwright over CDP** (`src/browser/PlaywrightCdpSession.ts`, `CdpObservationSession.ts`), launch mode (owned temp profile) or connect mode (user's real browser via loopback CDP endpoint). Screenshot only "when pixels are needed." No vision model, no Midscene-style fallback — captures are structured facts (a11y tree, DOM namespaces, network events), not pixels.
- **Error recovery:** arguably the deepest part of the codebase. Every refusal is typed with its **remediation + retry semantics** (`src/domain/analysisError*.ts` — refusal / cancellation / cleanup / recovery projections); the skill has a "recovery ladder" for connection vs. server vs. target failures; `docs/development/tool-design.md` §"Design recovery around the failure" specifies that "make a call teach the rule it violated" and that a fallback named in recovery must provably accept the refused input.
- **Memory/state:** no long-term memory at all. State = **session-scoped Evidence ledger** (retained analysis results addressable by `evidence_id`, with coverage + limitations preserved), plus explicit lifecycle ownership rules for spawned processes (`src/process/`).

## 2. The claimed "Actify AI agent workflow" — does not exist

Verification performed (all negative):

1. Case-insensitive grep for `actify` across all 10,855 files: **0 hits**.
2. Grep for job-application vocabulary (`job application`, `resume`, `cover letter`, `apply to jobs`, `autopilot`) in `src/`: 0 relevant hits.
3. GitHub: `morluto` has 296 public repos — **none named actify** (checked profile + filtered repo search; confirmed via WebFetch).
4. GitHub global search `gh search repos actify`: 10 results, none is an AI job-application agent (React component lib, actor-macro crate, wellness app, etc.).
5. Web search for "Actify AI" job-application agent: no such product surfaced.
6. `git log --all --grep=actify`: empty.

Most likely explanations for the brief's premise: (a) "Actify AI" is a **closed-source SaaS** (nothing to clone — the research goal as stated is unfulfillable); (b) a name mix-up; or (c) the brief intended *this* repo for its agent-adjacent architecture, under a mistaken description. **Option (a) or (c) both leave us with the same asset worth studying, so this document analyzes the real REA repo** — but the "Actify AI end-to-end user workflow" deliverable as literally specified (orchestration → planning → LLM calls → completion) **cannot be produced from this codebase, because none exists in it.** Nothing was padded to fill that gap.

## 3. REA's "workflow" restated honestly (as tool-calling protocol, not agent autonomy)

Though not an agent, REA *does* impose a disciplined end-to-end procedure on whatever agent calls it — this is the closest thing to the "5–8 step workflow" the brief asked for, and it is genuinely instructive:

1. **Route first contact by parsed facts.** On an unfamiliar target, the first tool call decides everything; a dead end there is treated as a product defect (`docs/development/tool-design.md` §"Route first contact"). For a browser task the agent starts with `list_browser_targets` (passive) or `capture_browser_scenario` (declared actions).
2. **Declare, don't improvise.** Browser actions are declared up front as a typed scenario: `{step_id, action: fill|click|press|navigate|wait_for|request, locator, value, timeout_ms, expected_status}` — with **secrets declared separately** (`{secret_id, environment_variable}`) and redacted at capture time. No ad-hoc clicking; the whole run is a replayable plan.
3. **Summary-first delivery under an explicit token budget.** Default result is a ≤32 KiB summary + `parent_evidence_id`; the complete record is retained server-side and paged on demand (`src/domain/agentResultBudget.ts`, "delivery budgets size inline output for the consumer, never refuse"). The skill explicitly forbids repeating oversized calls.
4. **Every result carries its limitations.** Captures ship with a `limitations[]` array (e.g., "CDP attachment cannot recover pre-attach events," "receipt order does not prove causality" — `src/browser/BrowserScenarioPartialObservation.ts:25`). Uncertainty is data, not apology.
5. **Refusals teach.** A validation failure reports the violated rule and the accepted form at the field path ("A page's fetch cannot set `Sec-`-prefixed headers…") — never a bare `Invalid value`, and never echoing a possibly-secret refused value.
6. **Agent keeps a finding ledger; REA keeps the evidence.** Multi-step investigations maintain conclusions→Evidence-ID maps with confidence and unknowns, so later passes/parallel workers reuse them; questions end answered / partial / unresolved — never silently "complete."
7. **Closed-loop cleanup.** Session/cleanup status is part of the result (`browser.cleanup`), with ownership retained by the owner until disposal is confirmed; cancellation is never treated as cleanup-success (`rea-study/AGENTS.md` lifecycle invariants).

## 4. Adopt / keep / adapt — for Jobly

### Adopt (REA does better)

1. **Declared-secret capture with at-source redaction.** REA redacts `secret_id`-declared values *as the capture records* — including header values ≥8 chars read from page cookies/storage after a secret was read — rather than scrubbing after the fact. Jobly currently handles the user's profile data (name/email/phone) through the deterministic fill layer; extending the same declaration model (profile fields = secrets, redact in logs/transcripts/evidence) would harden H1/H4-style privacy guarantees (cf. Jobly issue #128).
2. **"Refusals teach the rule" as a UX contract.** Jobly already converts raw Playwright errors to friendly copy (issue #112); REA's sharper version is that *every* refusal states (a) what rule was violated, (b) the accepted form, (c) whether retrying unchanged can succeed. Mapping Jobly's tier-3 "needs-human" messages onto that triple would make failures self-explanatory in one read.
3. **Summary-first result budgets.** REA's 32 KiB inline cap + retained full record + explicit paging is exactly the discipline Jobly's chat/Agent-Activity transcript needs when a long apply run generates hundreds of events: inline summary + a persistent run-evidence record the user can expand, instead of streaming everything.
4. **Limitations as first-class output.** Every capture ships `limitations[]`. Jobly's apply transcript could do the same per step ("frame-scoped fill did not check iframe B; content matched selector X in main frame only") — which would also make QA regressions easier to localize after the fact.

### Keep (Jobly does better — REA can't or won't)

1. **Autonomous end-to-end workflow.** REA deliberately has no planner, no LLM calls, no goal-seeking; Jobly's agent (intent routing → search → queue → fill → learn) is the actual thing REA's docs call "the host agent's job." Nothing to copy here — Jobly is ahead by construction.
2. **Vision fallback (Midscene).** REA is DOM/a11y-only and explicitly says pixels are for humans. Jobly's tier-3 vision fallback covers exactly the cases REA refuses to touch (pixel-level form weirdness).
3. **Learning memory (Graphiti).** REA is session-scoped by design; Jobly's cross-run learned answers / Graphiti memory is a capability class REA doesn't attempt.
4. **User-profile-aware filling.** REA's scenario actions carry literal values or env-var secrets, never a user profile; Jobly's profile→field mapping (incl. cover-letter fields, issue #185) is application logic REA treats as out of scope.

### Adapt (different-but-interesting)

1. **Declared-action scenarios as a replay format.** REA's `capture_browser_scenario` plan — typed steps, per-step timeouts, `expected_status`, `wait_for` before asserting — is a cleaner run-log format than free-form activity events. Jobly could record each apply run as such a scenario (and replay the DOM-first layer against it in tests) without adopting any of REA's other machinery.
2. **Cleanup/ownership invariants.** "Cancellation is not proof cleanup completed; retain ownership until disposal is confirmed" maps 1:1 onto Jobly's stale-Chrome-instance pain (the `qa-kill-stale-instances` problem). Worth lifting as an internal invariant for the CDP attach/relaunch path.
3. **"Route first contact by parsed facts."** For Jobly's apply-agent, the first action on an unknown ATS page should classify what it *is* (Workday? Greenhouse? modal-over-form? iframe-wrapped?) from parsed DOM facts before choosing the fill strategy — the same "a dead end on first contact is a defect" standard REA sets for its tool catalog. Jobly's Workday selector map is a start; a general "classify ATS from parsed facts" first probe would generalize it.
4. **Lifecycle regressions as a named test category.** REA's `docs/development/testing.md` enumerates "late handshakes, cancellation during final cleanup, mixed child outcomes, cleanup retry" as first-class regression classes — a good template for Jobly's apply/CDP test matrix.

## 5. License & maintenance health

- **License: MIT** (`rea-study/LICENSE`, "Copyright (c) 2026 morluto") — no AGPL/SSPL concern whatsoever. We could vendor code into a shipped installer with only a copyright notice; practically we'd adopt *patterns*, not code.
- **Maintenance: exceptionally healthy.** ~500k GitHub stars; deep-shallow clone shows continuous high-cadence commits (perf/fix/test stream with PR numbers up to #20063); CHANGELOG (3,879 lines) shows structured release-please flow; THIRD_PARTY_NOTICES.md, SECURITY.md, CONTRIBUTING.md, knip/stryker configs all present; governance-grade contributor docs. This is one of the most actively maintained repos I've inspected.
- **Security posture:** no telemetry/analytics/Sentry in `src/`; local-only analysis; explicit **DISCLAIMER.md** forbidding bot-protection bypass/credential theft; `docs/development/tool-design.md` mandates not echoing refused values that may carry secrets. The declared-secret redaction design is security *positive*.
- **One caveat for pattern-adoption:** REA's discipline is achievable because its "agent" is a **full coding agent with its own context window and retries**. Jobly's apply-agent runs constrained inside an Electron app against real ATS pages — adopt the *contracts* (refusals that teach, budgets, limitations, declared secrets), not the *inference-time loop*, which REA doesn't have.

---

### Bottom line

The premise "Actify AI = this repo" is false — verified six ways. REA is a MIT-licensed, hyper-maintained **MCP tool platform for reverse engineering**, not a job-application agent, and it contains no LLM calls, no planner, no user workflow. What it *is* is a masterclass in **agent-facing tool contracts**: declared-action browser scenarios with at-source secret redaction, token-budgeted summary-first results with retained evidence, typed refusals that teach their rule, and limitations carried as data. Those four contracts are the adoptable patterns for Jobly's apply-agent; REA has nothing to offer (and makes no attempt) at autonomous orchestration, vision fallback, or cross-run memory — the three areas where Jobly is already the more ambitious system.
