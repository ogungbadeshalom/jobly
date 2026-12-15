# Apply run lifecycle — the run progress modal, end to end (issue #172, part B)

The authoritative spec for what the user sees from "Start applying" to the
modal's end state — and how each transition is enforced. Code refs:
`src/main/apply-run.ts` (pure view derivation), `src/renderer/RunProgressModal.tsx`
(the modal), `src/main/apply-agent.ts` (the worker), `src/main/index.ts` (IPC +
broadcasts).

## The data flow (one direction, always)

The renderer never polls. The main process owns the apply queue (sql.js,
`apply.db`) and broadcasts the **full row snapshot** on `apply:queue` after
every state change. The renderer re-derives the modal's view from that
snapshot with the pure `deriveRunView()` — the modal has no state machine of
its own; everything on screen is a function of the rows.

## Stage 1 — run starts → modal opens automatically

1. User presses **Start applying** in the Applications panel (`apply:start`).
   The gate check (profile + email configured) must pass first.
2. Main moves approvals into the queue (`queued`) and starts the first job:
   `queued → filling`.
3. Every `onStateChange` broadcasts the queue. The renderer auto-opens the
   modal on a filling transition (a run going live re-opens it even if a
   previous end state was dismissed) and shows:
   - **n of m** counter + company/title,
   - the stage strip `opening → filling → review`,
   - the per-item queue list (Queued / Running / Review / Submitted / Failed /
     Don't apply).
4. Stages per job: `opening` (queued, page loading) → `filling` (form fill)
   → `review` (`awaiting-review` — paused for the user; the per-job stop
   control hides here, the review panel takes over).

## Stage 2 — minimize (issue #172)

- The header **— (Minimize)** button hides the modal **while the run stays
  live**. Available at any live stage (opening/filling/review); not shown on
  the end state (the ✕ close already dismisses that).
- A floating **dock indicator** (bottom-right) shows live progress —
  "Applying to jobs · n of m · company" — updated by every queue broadcast
  while minimized.
- Clicking the dock re-opens the modal in its current state. Minimize/
  re-open is lossless: the modal renders purely from the latest snapshot.

## Stage 3 — per-job stop ("Stop applying to this job")

- Visible while the current job is `opening`/`filling` (hidden during
  `review` — use the review panel's Don't apply).
- `apply:cancel` → the agent sets the cancel flag; the fill loop bails at its
  next safe point (never clicks submit afterwards); row → `cancelled`.
- The queue **advances automatically**: `onStateChange` triggers
  `processNextQueued()`, so the next `queued` job starts filling.

## Stage 4 — global stop ("Stop entire run", issue #172)

- Lives next to the per-job stop, **while the run is live**.
- **Confirm step** (destructive): first click swaps the button to
  "Stop all N jobs?" + **Confirm stop** / **Keep applying**. Keep applying
  backs out with nothing fired.
- Confirm → `apply:stop-all` → `ApplyAgent.stopAll()`:
  1. every `queued` row → `cancelled` first (so no chain step can pick one
     up mid-stop; enabled by the `queued → cancelled` transition),
  2. the active row (`filling`/`awaiting-review`) → the existing per-job
     cancel path (flag + terminal state; the loop stops before submit).
- The next broadcast makes every row terminal → `deriveRunView` reports
  `phase: 'complete'` → the modal's end state reads **"Run stopped"** with
  the per-job summary (submitted / failed / cancelled counts). A global stop
  is sticky for this run (`runStopped` in the renderer, cleared only when a
  new run starts filling).

## Stage 5 — natural completion

- The agent chains jobs one at a time (`processNextQueued`, single-flight
  guard). When every applicable row is terminal — `submitted`, `interview`,
  `failed`, `cancelled` — the phase flips to `complete` and the modal shows
  **"Applications complete"** with the summary counts ("Nothing was applied"
  if all zeros).
- ✕ dismisses the modal for the session; a new run re-opens it.

## Stage 6 — restart mid-run (recovery)

- Rows are persisted in sql.js, so a quit mid-run leaves rows in transient
  states (`filling`/`awaiting-review`).
- At startup `recoverInterrupted()` sweeps transient rows → `failed`
  ("interrupted — retry"), so nothing is stuck and Retry works.
- Submitted rows stay submitted (history); queued rows stay queued but do
  NOT auto-resume — the user presses Start applying (or Retry) to continue.
- Stale loopback-URL rows and stale failed/cancelled rows from earlier
  sessions are swept once at startup (they can never be re-applied / would
  mix into new runs).

## Test map (the spec, executable)

| Stage | Test |
|---|---|
| auto-open on start | `tests/apply-run-modal-lifecycle.test.tsx` — "opens the modal on a filling transition" |
| minimize → dock → re-open | `tests/apply-run-modal-lifecycle.test.tsx` — "minimize hides the modal…", `tests/run-modal-minimize-stop.test.tsx` |
| per-job stop advances queue | `tests/apply-safety.test.ts` — D3 cancel tests |
| global stop + confirm + end state | `tests/run-modal-minimize-stop.test.tsx`, `tests/apply-run-modal-lifecycle.test.tsx` — "global stop confirms…" |
| natural completion summary | `tests/apply-run.test.ts`, `tests/run-progress-modal.test.tsx` |
| restart mid-run recovery | `tests/apply-queue.test.ts` — recovery tests, `tests/startup-stale-failure-sweep.test.ts` |
| state machine (`queued → cancelled`) | `tests/apply-queue.test.ts` |
