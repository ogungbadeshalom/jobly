# Error-Handling Audit (the quality program's third axis)

Audit date: 2026-12-30. Base: fresh `origin/main` (carries #529/#531/#532/#533 + the gate).

**Goal:** every failure path in the pipeline + renderer surfaces a SPECIFIC,
human-readable reason — no silent deaths, no generic "try again", no false states.

## Verdicts

| # | Surface | Current behavior | Gap? | Fix | Status |
|---|---------|------------------|------|-----|--------|
| A | **Apply terminal failure (`friendlyFailure`)** | Known classes → specific; any miss → hollow `"Something went wrong filling this application — retry, or skip it."` | **YES** — generic swallowed the real cause | Taxonomy-aware fallback: names the class (anti-bot, captcha, login-wall, validation, closed, duplicate, recipe) + situation/action for the true unknown | **PR #534** (TDD, green) |
| B | **Sourcing chat status line** | Timeout + unreachable surfaced; **HTTP 502/503/429 → SILENT** (no status line; error only in the persisted modal snapshot) | **YES** — silent death on HTTP status | Pure `sourcingStatusLine` names every error incl. `HTTP 502/503/429` | **PR #535** (TDD, open) |
| C | Renderer submit/cancel/stop fallbacks | `(err.message) || "Submit failed" / "Couldn't cancel — try again" / "Couldn't stop the run — try again"` | **SMALL** — hollow generic only when the IPC error has no message (rare; `friendlyFailure` returns strings) | Minor polish; lower priority | record-only |
| D | Settings → wipe | `"Could not wipe — try again"` | **SMALL** — generic fallback | Reuse underlying error | record-only |
| ✓ | **Scheduler deferrals** | `SchedulerDecision` ends in specific `reason` (`gap`\|`domain-busy`\|`daily-cap`\|`window`\|`license`) | no | — | **known-good — holds** |
| ✓ | **Captcha (#533)** | `"hCaptcha token not obtained"` skip; `"2Captcha submit/poll failed"`, `"2Captcha solve timed out"` — never a tokenless click | no | — | **known-good — holds** |
| ✓ | **Submit window (#505)#529** | `"refusing to submit an incomplete form"`, `"submit aborted (CAS/epoch)"`, `"no submission evidence after the click"`, `"outcome unknown — verify manually"` | no | — | **known-good — holds** |
| ✓ | **Apply-agent guards** | `"LinkedIn excluded"`, `"mock/loopback rejected"`, `"opening timed out (deadline)"`, `"no resume/profile uploaded"`, profile-in-use verbatim | no | — | **known-good — holds** |
| ✓ | **JobPond 502 modal surfacing (r46)** | Error persisted via `failedSearchSnapshot` → Jobs modal shows the error + retry | (chat line was the only silent gap → B) | — | **known-good — holds** |
| ✓ | **LLM / chat** | `"AI gateway unreachable"`, `"AI is busy (rate-limited)"`, `"empty reply"`, mid-stream partial persisted | no | — | **known-good — holds** |

## TDD rule
Each fix above is delivered failing-test-first (see the linked PRs). No drive-by
timeout changes: `tests/silent-failures.test.tsx` (bugs-6/bugs-9) times out at the
5000ms vitest default under this Windows environment — a pre-existing render-slowness
flake, unrelated to the audited changes (verified in isolation and unrelated to any
code changed here).