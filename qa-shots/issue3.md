## Summary
Per the guide (§6), the per-job log dialog has a **filter box** and an **Export log** button. In the installed v0.4.1 app, the Job log dialog has **neither** — it's just a title, the job name, and the log body ("No activity recorded for this job yet." on every row checked).

## Repro
1. Applications tab → click **View log** on any row.
2. Dialog shows: "Job log — <title> — ✕" and the log text only.

## Expected
- A case-insensitive filter box to search the log.
- An "Export log" button saving a `.txt` file.

Neither element exists in the DOM (`dialog.querySelector('input')` → null; no /export/i text). Verified on multiple rows, both pre- and post-run.

## Impact
Medium: users can't search or export logs for bug reports — the guide explicitly tells them they can.

## Evidence
qa-shots/14-viewlog.png

🤖 Generated with [Claude Code](https://claude.com/claude-code)
