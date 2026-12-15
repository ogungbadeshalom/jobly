# Run modal lifecycle (issue #172)

End-to-end behavior of the "Applying to jobs" modal (`src/renderer/RunProgressModal.tsx`), so the behavior is defined, not accidental.

Screenshots from a live QA run (mock JobPond + throwaway userData, `JOBLY_QA_USER_DATA`): [docs/screenshots/issue-172/](screenshots/issue-172/) — stage 1 running modal, stage 2 minimized with the floating indicator, stage 3 global-stop confirm, stage 4 "Run stopped" end state.

## State model

The modal is stateless over the run view: every render derives from `deriveRunView(applyQueue)`, which the main process recomputes on every `apply:queue` broadcast. Minimized/dismissed are the only UI-local states; the run itself lives in the apply queue (SQLite), so closing, minimizing or restarting the app never loses run state.

## Stages

1. **Run starts** → the first `filling` transition opens the modal automatically (`deriveRunView` phase `running`). Header: "Applying to jobs". Per-job stage strip: Opening → Filling → Review.
2. **Minimize** (▾ button) → modal hides; the run continues in the background. A floating pill indicator (bottom-right, `.run-indicator`) shows the live `company — n of m` progress and pulses. Click it to re-open the modal; state persists across close/open because it is re-derived from the queue.
3. **Per-job stop** ("Stop applying to this job") → cancels the current job only (`apply:cancel` → row `cancelled`). The agent chains to the next queued job; the modal advances.
4. **Global stop** ("Stop entire run") → first click reveals the confirm row ("Cancel the current job and all queued jobs?"). Confirm calls `apply:cancel-all`: the filling/awaiting-review rows are cancelled and all queued rows are dropped (already-terminal rows keep their history). The queue broadcast makes every applicable row terminal → phase `complete`. Because all counts are cancelled, the header shows **"Run stopped"** with the per-job summary. "Keep running" disarms the confirm and the run continues.
5. **Natural completion** → every applicable row terminal without a stop → "Application run complete" with the submitted/failed/cancelled summary. Close (✕) is available in any end state.
6. **App restart mid-run** → startup recovery sweeps rows stuck in `filling`/`awaiting-review` to `failed` (retryable); if a live run is broadcast the modal re-opens on the same `apply:queue` path. Run state is never held in the modal component.

## IPC added

- `apply:cancel-all` (main) / `cancelAllApplications` (preload bridge) — global stop; broadcasts `apply:queue` after cancelling.
