# Jobly v0.3.0 — Applications Queue Rework

Jobly's apply flow is rebuilt around a queue: search once, and the agent works through every matching role in order — attaching to your real Chrome to fill forms, pausing for your review before anything is submitted, and narrating what happened per job.

## What's New

### Applications

- **Apply-agent v2 (tiered form filling)** — attaches to a real Chrome via CDP (jobly-owned debug port) and fills application forms tier by tier, pausing at a review panel before anything submits.
- **Queue with auto-enqueue** — search results enqueue automatically; a per-job "Don't apply" button excludes any role you want skipped. The jobs modal drops the old pick-a-job flow in favor of queue status.
- **Collapsed-by-default Applications panel** — the panel starts collapsed as a pill and auto-opens when the agent starts filling; expand/collapse works live (PR #68, #71).
- **Cancellation** — a Cancel button during an active fill flips the row to "cancelled — won't apply" and stops the loop; cancelled rows are terminal and never resurrect after restart.

### Settings

- **C.Q (commonly-asked-questions) tab** — the learning loop's learned answers now live in their own Settings tab; saves and deletes refresh the apply panel live (~1s).
- **Resume management moved out of the main chat** — upload/manage resumes in Settings; the main chat UI keeps a single focus.

### UI

- Cleaned-up renderer: emoji labels removed, proper focus states, ghost buttons styled, lucide-react icons on Analytics/Settings sidebar buttons.
- Chat narration copy updated for the queue model ("I'll work through these in order — use 'Don't apply' on any you want me to skip").

### Fixes

- **60s navigation timeout** (`DEFAULT_NAVIGATION_TIMEOUT_MS`) — a dead Chrome debug endpoint now fails a row with a readable reason instead of hanging in "filling" forever; the queue keeps processing the rest.
- **Idempotent recovery** (`recoverInterrupted`) — after a restart, only `filling`/`awaiting-review` rows are swept; `cancelled`/`failed` rows stay put.
- **Failure-path narration** — every failed application gets a per-row reason in the transcript plus a Retry button in the queue panel.
- Stale checkbox-era chat copy removed; dead expand button fixed.

## QA

Sealed via QA v13 (final re-seal, 340 tests) and QA v15 addendum (344 tests), both run live against the packaged `win-unpacked` app via CDP with screenshot evidence. Full reports: [`docs/qa-report.md`](docs/qa-report.md).

## Install

Windows installer: **jobly-setup-0.3.0.exe** (attached below).

<!-- ASSET_PLACEHOLDER: jobly-setup-0.3.0.exe — will be attached when the build session completes; will not auto-fill -->
