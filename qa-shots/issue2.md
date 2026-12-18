## Summary
After an apply run is stopped and Jobly restarted, the 4 jobs that FAILED during the run have disappeared from the Applications tab entirely. The durable ledger (`getRunOutcomes`) still reports `4 failed, 1 cancelled`, and the header shows "Last run: 4 failed · 299 skipped · 1 cancelled" — but no row in the list shows a Failed status, and there are zero **Retry** or **Remove** buttons anywhere in the tab.

The queue (`getApplyQueue`) contains 297 rows, all with `state: "queued"` and `error: null`. The 4 failed rows (Perkinscoie ×2, Mercy ×2, "Application form did not load") are gone — their failure state, error reason, and log entries were not persisted.

## Repro
1. Run an apply run; let some jobs fail (e.g. "Application form did not load").
2. Click **Stop entire run** → confirm.
3. Quit and relaunch Jobly.
4. Open Applications tab.

## Expected (guide §6, §8)
"Failed rows stay in the Applications tab with **Retry** and **Remove** buttons — retry what you want, clear the rest." Per-job failure reason ("the row tells you *why* in one line") and per-job log ("View log shows exactly what happened") should survive restart (the ledger was built for exactly this).

## Actual
- 0 rows with Failed status; 0 Retry buttons; 0 Remove buttons in the whole tab.
- All 297 remaining rows show "Queued" + "Excluded" chips inside the "FAILED & SKIPPED (297)" section — i.e. user-excluded rows, not failed ones, fill the failed section.
- `getJobLog(id)` returns `[]` for all 3 attempted planned jobs — per-job logs were not persisted either.

## Impact
High: the core recovery loop ("fail → see why → Retry") is broken after restart. The ledger counts failures that the UI can't show or act on.

## Evidence
qa-shots/13-failed-section.png (no failed rows), qa-shots/14-viewlog.png ("No activity recorded for this job yet").

🤖 Generated with [Claude Code](https://claude.com/claude-code)
