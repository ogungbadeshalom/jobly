# ACTIFY Features — Replication Study for Jobly

**Date:** 2026-12-17 · **Source:** `C:/Users/NEW USER/Desktop/REA ACTIFY/actify-extracted` (Actify 2.1.75, obfuscated Electron build — main-process modules + preload + renderer bundles)
**Reads first:** REA-actify-analysis.md, UX-brief-agent-interaction.md (both on main). This doc deliberately does not re-list their items; it extends them with the deeper Application-Panel / run-card / lifecycle findings and a full feature inventory.
**Method note:** the main-process JS is string-obfuscated (base64 table + hex indices) but structure, identifiers, IPC names, JSONL schemas and ~500 readable UI strings survive. Everything below was read from those artifacts.

---

## 0. What Actify actually is (one paragraph)

Actify ("Your Career Automation Assistant") is a chat-first Electron app: a Career Agent conversation drives scheduled **automation runs** (apply runs, recruiter-outreach runs, mailbox runs) that execute in a Python-sidecar (spawned with a WS bridge token), one browser per "agent worker". Every run is bound to the conversation that started it, renders as a **workflow card inside the chat transcript**, and is backed by main-process-owned durable state (`run_outcomes.jsonl`, outstanding-prompt registry, FSM snapshots). The Applications Panel equivalent is exactly that in-chat run card plus an Applications analytics surface — there is no separate floating queue panel.

---

## 1. FOCUS 1 — The Applications Panel equivalent: the in-chat Run Card + session model

### 1.1 Where run state lives (Actify)

- **Conversation-scoped binding** (`automation-run-mode.js` — `findRunConflict`): each session carries `{mode: 'apply'|'outreach', sessionId, conversationId}`. Conflicts are typed:
  - `outreach_already_running` — "An outreach run is already going. Stop it before starting another — …"
  - `conversation_busy` — **"This chat is already running a job automation. Let it finish or stop it"** (+ "…before starting a job automation here — starting one now would end it between sending an invitation and recording it." for the reverse direction).
  - Only *live* sessions (`running|starting|stopping`) conflict; finished ones never block a conversation.
- **Renderer-side run-message state** (`workflow_state` on the assistant message): `{state: 'idle'|'automating'|'stopped'|'needs_review'|'done', context: {messageId, conversationId, sessionId, selectedJobIds, jobIds, lastSessionJobIds, jobMetadata, concurrency, loopMode, queuePosition, counts:{success,failure,skip,stopped}, jobResults, toolErrors, runCount}}`. The card is a *view* of this object; every `automation:*` event maps to a reducer (big `Zp` table marks each event type `'consumed'` vs keep-alive).
- **Durable outcomes** (`run-outcomes-store.js`): append-only JSONL `run_outcomes.jsonl`, records `{t, s(sessionId), j(jobId), o: 'success'|'failure'|'skipped'|'stopped'|'-', u?(url)}`. `'-'` = reversal record (remove/re-queue deletes the outcome on replay). `readSessionOutcomes(sessionId)` / `readSessionOutcomeUrls(sessionId)` let a **reloaded renderer recover counts its FSM snapshot never persisted** (preload comment: "SURVIVES the app being killed, which is what lets a workflow card recover counts"). Compaction: replay → keep newest-first per session → cap 8 MB / 50 000 records / 14 days, tmp-file + rename.
- **Per-job log buffer** (`job-log-buffer.js`): ring buffer per `sessionId:jobId`, ≤200 entries × ≤500 chars, entries `{ts, kind:'status'|…, message, agentId?, data?}`. Backfilled via `automation:get-job-logs` on dialog open; live entries stream via the `automation:job_log` forwarded event. UI: "Application logs" dialog, opened from the card's **"View job log"** action ("Show the log for {job}").

### 1.2 What the card shows

- **Progress grid** (`content_type:'progress_grid'` message): a 4-step `workflow_steps` list — ids `analyze` ("Planning and analyzing profile") → source-select ("Narrowing your selection…") → job-search/apply → automation — each step `{id, title, description, status: 'pending'|'active'|'completed'}`. `first_step_data` carries the live payload for step 1.
- **Run stats block**: success/failure/skip/stopped counters (grid), **"Top failure reasons"** list (aggregated from outcomes), "Attempt N" per job ("No attempts yet" when fresh), duration (`automation_summary: {duration_ms, success_count, failure_count, skip_count, total_jobs, top_company?, top_company_apply_count?}`).
- **Live status label**: `status/complete/exit` events update the card header; `automation-finalReason.js` derives `finalReason` = `error | stopped | completed` and `failureCategory` ∈ `crashed | <systemStopReason> | hung | unknown`, plus `resolveCleanExitStatus` (reportedResultCount>0 → completed else error). UI strings: "Automation error", "Job pending", "Job queued", "Session already ended", "App was closed before this finished" (dirty-shutdown marker detection → recovered card).
- **Per-job controls at the card level** (preload `automation.*`): `skipJob(sessionId, jobId, reason, kind)`, `retryJob`, `removeJob(sessionId, jobId, opts)`, `stop(sessionId, force, origin)` (origin sanitized `renderer-<tag>`), `stopAgent(sessionId, agentId)` (per-browser stop from tooltip), `resumeAgent`, `addAgent`, `addJobs(sessionId, jobs)` (inject more jobs mid-run), `finishLoop(sessionId)` (end loop mode gracefully — UI fallback: "finishLoop IPC unavailable; falling back to stop").
- **Site-limit (rate-limit) indicator**: `automation:get-site-limits` / `override-site-limit`; payload sanitized `{limits:[{site, siteLabel, kind, reason, until, overridable}], override?}` (max 50). The card shows the latest limit a session reported and a confirmed **Override** control.

### 1.3 How Jobly does it today

- `ApplyPanel.tsx` (sidebar Applications tab, v0.4.0): rows `{state, error, excluded, fitScore, interview_preview}`, per-row controls `onSubmit/onCancel/onRetry/onRemove/onToggleExcluded`, review dialog with unmapped-question answers. State machine `apply-queue.ts` with the `submitted ← awaiting-review` invariant.
- `apply:start` returns `{ok, started, queued, blocked, pendingConfirmation, plan}` — plan card exists in-chat (v0.4.0) bound to `apply:queue` broadcasts.
- `agent-activity.ts` snapshot covers chat-side narration; **no per-job log, no run-outcomes ledger, no outcome recovery, no loop/add-jobs/agent workers, no site-limit UI, no final-reason taxonomy** (`friendly-failure.ts` covers only per-row failure copy).

### 1.4 Gap + replication spec

| Gap | Replication | Effort |
|---|---|---|
| Run counts live only in queue rows; a reload of the renderer mid-run can desync chat narration from reality | **`apply-run-outcomes.ts`**: append-only JSONL in `app.getPath('userData')/apply-state/`, record `{t, sessionId, jobId, outcome: 'success'|'failure'|'skipped'|'stopped'|'-', url}` written by `applyStore` on every transition; `apply:get-run-outcomes(sessionId)` IPC; PlanCard backfills `counts` from it on mount (merge with live queue by URL key to avoid double-count). Reversal record on `remove-row` of a counted row. Compaction same constants as Actify. | ~1 day (store + IPC + tests) |
| Blockers are render-state only (`applyBlocker` in App.tsx); reload loses the modal while the agent still waits | **Outstanding-blocker registry in main** (`apply-agent.ts` already has `blockerWaiters` Map): add `outstandingBlockers: Map<jobId, {kind, message, requestId}>`; persist per session; new IPC `apply:get-outstanding-blockers` + re-emit on `apply:queue` subscribe. This is Actify's `OutstandingPromptRegistry` + `get-outstanding-prompts` (#1110) 1:1. | ~half day |
| No per-job log beyond the activity tree | **`apply:job-logs` ring buffer** in main (200 entries/job, `{ts, kind, message}`); events already flow through `onActivity` — tap them per jobId; "View log" per queue row → dialog. | ~1 day |
| Skip reasons untyped (just `error`) | Adopt Actify's skip-kind taxonomy on the row: `already_applied | expired | limit_reached | job_email | batch_exhausted | agent_stopped_early | disk_full` + human labels ("Application limit reached for this company", "Email-only application — apply by email"). `skipJob(sessionId, jobId, reason, kind)` shape. | ~half day, copy-only |
| Stop reasons untyped | `finalReason`/`failureCategory` derivation on run end (`completed | stopped | error`; category `crashed|hung|<reason>|unknown`) → shown as the card's terminal line. | ~2 h |

---

## 2. FOCUS 2 — End-to-end user workflow (every surface)

Actify's loop, surface by surface:

1. **Onboarding tour** — "Four steps to autopilot": steps `Upload your documents` → (set search) → (review) → (run), with per-step body copy, `continueTour`/`finish` actions, and an "Add your resume" card (drop hint, retry, "choose another", "Skip for now"). Profile validation runs client-side: `$C` sections — `Personal Information / (resume) / CV / Education / Links`, each `{id, name, description, route:'/career-agent/profile'}` → card "missing_sections" with deep-link buttons.
2. **Profile completeness gate** — "First name, last name, email, and phone are required" (`route:'/career-agent/profile'`); the run refuses with a card linking there.
3. **Chat request** — server-agent chat (mode selector: **Career Agent / Outreach / Mailbox** — `Ap=[{id:'agent'|…, name, icon, accentVar…}]`, outreach mode has its own accent vars). The agent replies with typed **content cards** on assistant messages: `text | progress_grid | companies | recruiters | confirmation | loader | outreach_emails | outreach_run | outreach_targets | resume | stopped`. Job search is itself a card: `query_params` + `jobs` + `search_status` (`finding → ready`) + `loosening_info` ("removed salary minimum", "removed minimum experience" — the agent relaxes filters when the market is thin, shown as a chip on the card).
4. **Confirm** — `content_type:'confirmation'` messages: `{intent, queryParams, queryVersion, scheduleData?, readOnly}` with `onConfirm/onCancel/onQueryParamsChange`; editing bumps `queryVersion`. This is Actify's plan card: an editable offer, not an announcement.
5. **Execute** — `progress_grid` card live-updates (§1.2); prompts surface as typed blockers (§3); per-stage narration strings: "Analyzing profile", "Narrowing your selection…", "Updating your job selection…", "Skipping job…", "Finding details…", "Tailoring resume and cover letter", "Drafting cover letter", "Checking your inbox…", "Stopping automation…", "Finalizing".
6. **Report** — `automation_summary` card (counts + duration + top company), plus `run_outcomes`-backed "Run stats" and "Top failure reasons". After a big run (>10 failures) a **silent bug report** with the run log is filed automatically (`AUTO_BUG_REPORT_MIN_FAILURES=10`, `bug-report:auto` IPC).
7. **Track** — Applications analytics: "All applications (…)", "Applications at {company}", status chips `submitted/applied/confirmed/additional_information/interview/offer/denied/pending/failed/skipped/viewed`, "Applied today / this week / this month", "Applications that reached an interview or offer". Interview emails flip statuses and offer "I have an upcoming interview (application status: …)" chat actions.

**Jobly today:** plan card (v0.4.0) + Applications tab + review dialog + act-or-ask lint cover stages 4–6 for apply runs. **Gaps:** no onboarding/completeness tour with section deep-links (Jobly's `apply:gate` reply is text-only); no query-loosening narration; no run-report card with stats/failure-reasons; analytics has no time-bucket or top-company roll-up.

**Replication spec (highest-value slice):** after each run ends, emit a `chat:run-report` payload — reuse `applyStore` counts + outcomes ledger — rendered as a compact card: `N submitted · N awaiting review · N skipped (reasons)` + "Top failure reasons" list. ~1 day.

---

## 3. FOCUS 3 — Conversation-scoped run binding, typed blocker prompts, reload recovery

- **Binding:** session carries `conversationId` (§1.1); the renderer keeps `conversationId → run state` in the transcript and exposes `cancelConversation(convId)` and `conversation-deleted` on its cross-tab bus, so deleting a chat stops its run. A `filterConflictingJobIds`/`getRunningJobIds`/`addSessionJobIds`/`releaseSession` registry prevents the same job being double-queued across concurrent runs ("All selected jobs are already queued in another task.").
- **Multi-run capacity:** `tryReserveAgents({taskName, conversationId, agents, maxAgents:3})` with `_agentReservations` (seq-stamped) and `device-capacity` OS-pressure gating (RAM/cores → `ok|warn`, `fallbackUsed`), `memory-supervisor` + `getDeviceCapacity`. Free tier: `max_concurrent_tasks:1` ("Automation already using your plan's …").
- **Typed blocker prompts** (main owns the request; renderer answers over IPC):
  - `get_otp` → `automation:otp_response {sessionId, requestId, otpCode}`; auto-fill paths: macOS iMessage `chat.db` scraper, **Apple-device 2FA dialog OCR** (screen-capture + "You are Actify, an expert computer-use vision model… Reply with ONLY a compact JSON object" with `ACTION_SCHEMA {dialog:'confirm'|'ignore'|'type', allow:[x,y], code, done}`); relay to companion app when unavailable (`otpAutofillAvailable`).
  - `get_password` → `automation:password_response {sessionId, requestId, email, password, resetPassword?}` — the *Reset Password* answer makes the agent reset the site password instead; incorrect/correct login events feed learning (`incorrect_login`, `correct_login`, `password_updated`, `password_reset`).
  - `get_auth_token` → `automation:auth_token_response`.
  - `show_dialog`/`dismiss_dialog` → `automation:dialog_response {acknowledged}`.
  - All outstanding prompts live in an **`OutstandingPromptRegistry`** in main (`key = sessionId:requestId`), cleared per response or `clearSession`; `automation:get-outstanding-prompts` re-shows them after a renderer reload (preload #1110 comment).
- **Reload recovery, full stack:** (a) prompts re-shown (above); (b) outcomes recovered from `run_outcomes.jsonl` + `get-run-outcome-urls` (§1.1); (c) `dirty-shutdown.js` sentinel file → "App was closed before this finished" on next launch; (d) `automation-state.js` salvage: bundle-stray state files moved/removed on upgrade, `.tmp-` leftovers cleaned; (e) bridge reconnect grace + heartbeat watchdog (`evaluateHeartbeat`: hung after 30 s pong gap, frozen on 90 s drift; CPU-time probe `decideHungProbe` → reap) so a killed sidecar is reaped, not shown as running.
- **Other main-owned guards:** `browser-lock-state` (lock/unlock session browsers, "keep behind Actify"), `chrome-profile-lock` + `browser:profile-in-use` ("is this profile exclusively locked by a running browser?" → explicit "Continue" closes the user's browsers and verifies release), `browser-reaper`, `focus-guard`, `battery-watcher` (warn 10 % / pause-soon 5 % / critical 3 %, re-arm 15 %, 30 s poll, "Battery at N%…" notifications + memory/screen-lock/battery notices map `Bv={memory_pressure, screen_locked, battery_critical}`), `display-brightness` sleep toggle owned by main so a reload can't strand the panel dimmed.

**Jobly gaps:** blockers untyped/unpersisted (§1.4 fix covers it); no profile-lock detection UX (Jobly has `profile-session.ts` but no "profile in use → close browsers?" flow); no watchdog taxonomy for a hung CDP page (Jobly has per-navigation deadlines, not process-level hung/frozen distinction); no battery/system-pressure awareness.

**Replication spec:** (1) blocker registry + `get-outstanding-blockers` (§1.4) — half day. (2) "Profile in use" pre-flight on `apply:start`: if the Chrome profile dir is locked by a live browser, return `{ok:false, blocked:'profile-in-use'}` and render a confirm that offers to close those browsers (Jobly's `qa-kill-stale-instances` rule: only Jobly-spawned Chrome) — ~half day + tests.

---

## 4. FOCUS 4 — Full feature inventory beyond the documented set

Everything notable in the build not already covered by REA-actify-analysis.md §4 or UX-brief §1.4:

**Run architecture & controls**
1. **Loop mode** (`loopMode`, `applyGoal`, `applyTarget`, `successTarget`): a run that keeps fetching more jobs until a success target is met ("How loop mode works", "Couldn't reach more matching jobs (search depth limit)", "Could not fetch more jobs to apply to. Stopping."), `finishLoop` for graceful stop, `runCount` per conversation.
2. **Parallel agent workers**: `addAgent`/`stopAgent`/`resumeAgent` per browser ("In parallel", "Agents are running", "Agents starting", "N jobs — the rest are busy in your other tasks"), `concurrency`/`workerCount` on status, device-capacity gated, tooltip stop on the browser window itself.
3. **Add jobs mid-run** (`addJobs`), **job requeue** events (`job_requeued`), **queue position** display (`queuePosition`), **batch exhaustion** handling (`batch_exhausted`).
4. **Site-limit override UI** (§1.2) with `until` timestamps and `overridable:false` kinds.
5. **Tune-in remote screenshots** (`automation:set-tune-in`, global + per-session override tracker) — phone companion can pull screenshots of running sessions; companion-promo heuristics (`companionPromo`).

**Email / mailbox side**
6. **Local mailbox agent** (`mailbox:run/status/cancel`, power-aware: interval choice depends on `powerMonitor`, battery events re-broadcast) filing applications-by-email with per-run JSONL log.
7. **Recruiter outreach batches** (`mail:batch-*`): journal versioned, per-message event types (`message_sending`, `waiting`, done copy map), SMTP error taxonomy `SMTP_AUTH | SMTP_QUOTA | SMTP_RECIPIENT | attachment_refused | timeout | no_result` with retryable vs per-message classification and `MAX_CONSECUTIVE_TRANSPORT_FAILURES=3` circuit breaker ("Circuit open due to failures. Will retry in …"); token-expiry mid-batch asks renderer to re-mint (`mail:batch-token-request`); session-displacement 409 guard (`X-Session-ID`).
8. **Inbox tracking**: interview invites/offer/rejection/assessment classification with priority weights (interview/offer = 3, assessment = 2, status_update = 1) driving an Inbox watch with "Show me recent activity", reply drafts ("Draft a reply to the …"), read/unread actions, webhook notifications ("Add webhook", "Discard this webhook", "No webhooks yet").

**Application intelligence**
9. **Job-link import** (`job-link-import` tool + CSV file type in file labels) — paste/CSV a list of job URLs into a run.
10. **Per-company application caps**: `company-applications` rolling-30-day local tally read before search (avoid-set) and again at apply time ("applications per company", "Application limit reached for this company"); **failed-jobs soft avoid-set** (`failed_jobs.json`, 10-day retention, 5 000 id cap).
11. **Board coverage**: 13 URL-regex boards (`supported-boards.js`): apple, bamboohr, generic_jobs_numeric, glassdoor, greenhouse, indeed, jobvite, linkedin, naukri, pinpoint, workable, yc_workatastartup, ziprecruiter — plus ATS name/domain-pattern matcher (Eightfold, Fillout, Gem, Typeform, Bamboo, Comeet, Airtable, TeamWork Online, UKG Pro, Polymer, SmartRecruiters, Workable, iCIMS, Taleo, myworkdayjobs…) and company→careers-domain map (Tesla, TikTok, Uber, Walmart, Microsoft, NVIDIA, Siemens…).
12. **Job-answers store per job** (`job-answers-store.js`): `{company, question, input_type:'text'|'file'|'other', answer, source, at}` — the analytics "job overlay" answers the question "what did the agent answer *here*".
13. **Tailored resume + cover letter per job** (`tailored_resume`, "Tailoring resume and cover letter", "Drafting cover letter", "Resume tailored", `file:ensure-cover-letter/delete-cover-letter`, `file:open-tailored-doc`, transcript + optional portfolio files, `pdfPreviewTemp`).
14. **Profile validation tool-call card** (`validation_tool_call`, `missing_sections` → `profile_validation`) — the agent itself requests a validity check and the UI renders a fix-it card with deep links.

**Scheduling & automation modes**
15. **Scheduled runs** ("Agent Schedule", `schedule_run_data {event_id, event_title, slot_key, phase, failures[]}`, "Adding this to your schedule…", "Scheduled event blocked by failed checks", "Run it overnight", "Finished running the [[schedule:…]]", gate checks before firing).
16. **Apply Behavior setting** (`affectsApply:true` section in Settings) + free-plan limits messaging ("Free plan limit reached — all …", "The user is on the Free plan: …").

**Ops & resilience (mostly already noted in REA doc, new specifics)**
17. Extension companion: localhost HTTP with bearer auth + allow-listed extension ids (`ext-allowlist`), `GET /jobs-snapshot`, `POST /jobs` → `extension:jobs_added`, theme/dismiss/snapshot-set request/response corridors, idempotency LRU + mutation dedup + SSE ring buffer/snapshot cache.
18. Launch/update gates (`updater:get-gate-state`, update-ready install-now), `crash-policy`, `disk-diagnostics` (disk space gate, "disk_full" events, clean-actify/reveal/open-storage-settings), `device-identity` salted-hash free-tier ledger, `deep-link` protocol, `tray:set-conversations` + tray navigate, bug-report capture with auto-report on >10 failures (§2), `logs:open-folder/read-recent` support surface.
19. Cross-tab single-writer: `leader-heartbeat` + processInstanceId election over BroadcastChannel, `sync-started`/`sync:flush-request` flush handshake so two windows never double-run.
20. Renderer i18n-ish token system, `success-*.wav` completion sound, framer-motion card transitions, react-virtuoso transcript.

**What Jobly should NOT copy** (kept for the record): multi-mode chat (outreach/mailbox), free-plan metering, OCR OTP auto-entry on macOS (privacy + platform cost), companion-phone sampler, Firebase-cloud account model.

---

## 5. Ranked replication backlog (impact × effort)

| # | Feature | Why it matters to Jobly users | Effort |
|---|---|---|---|
| 1 | **Durable run-outcomes ledger + card recovery** (§1.4-1) | Reload/kill today loses chat-side run truth; this makes runs *auditable* and unblocks #3/#5 | 1 day |
| 2 | **Persisted outstanding blockers + re-show** (§1.4-2) | The #1 "agent is stuck and I lost the dialog" support class | ½ day |
| 3 | **Run-report card** with failure-reason taxonomy (§2, §1.4-4/5) | "What happened in that run?" is answerable in one glance; reuses #1 | 1 day |
| 4 | **Profile-in-use pre-flight** (§3-2) | Prevents the confusing double-Chrome/lock failure mode before it happens | ½ day |
| 5 | **Per-job log dialog** (§1.4-3) | Debuggability surface users can self-serve; reuses onActivity taps | 1 day |
| 6 | Typed skip kinds on rows (§1.4-4) | Cheap copy-level win, rides along with #3 | ½ day |
| 7 | Onboarding completeness tour w/ deep-links (§2-1/2) | First-run conversion; Jobly's gate replies become actionable cards | 1–2 days |
| 8 | Loop mode + success target (§4-1) | The core "keep applying until I have N" ask | 2–3 days |

Items 1–4 fit the v0.4.x plan-card work already on main (UX-brief §5 sequencing: they slot in as PRs 4a/4b alongside "silence ceiling + blocker unification").

---

## 6. Cleanup list — dead CodeDen worktrees (paths only, no sizes)

Sessions finished/stopped today whose PRs are merged. Each path is **safe to delete if it exists** — verify before `rm`. Excluded: this session's worktree (`d6c6473a`), the active session (`1ea28f24`), and `df7694c7` (still in use).

```
C:/Users/NEW USER/.codeden/wt/jobly-codeden/c77a8794
C:/Users/NEW USER/.codeden/wt/jobly-codeden/ffb3dc29
C:/Users/NEW USER/.codeden/wt/jobly-codeden/25931266
C:/Users/NEW USER/.codeden/wt/jobly-codeden/0ed871e6
C:/Users/NEW USER/.codeden/wt/jobly-codeden/6504a4f0
C:/Users/NEW USER/.codeden/wt/jobly-codeden/eb3a0b04
C:/Users/NEW USER/.codeden/wt/jobly-codeden/34809173
C:/Users/NEW USER/.codeden/wt/jobly-codeden/5d32ced7
C:/Users/NEW USER/.codeden/wt/jobly-codeden/b8b40c1d
C:/Users/NEW USER/.codeden/wt/jobly-codeden/badf8069
C:/Users/NEW USER/.codeden/wt/jobly-codeden/1ef8e052
C:/Users/NEW USER/.codeden/wt/jobly-codeden/71f8df1b
C:/Users/NEW USER/.codeden/wt/jobly-codeden/1a0b5d9c
C:/Users/NEW USER/.codeden/wt/jobly-codeden/e88af239
C:/Users/NEW USER/.codeden/wt/jobly-codeden/53a3ce07
```

After deleting, prune the stale worktree registrations once: `git worktree prune` in the main jobly checkout.
