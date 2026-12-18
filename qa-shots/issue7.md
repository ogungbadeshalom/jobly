## Summary
Analytics tab shows **Failed: 0** and **Queued: 297** immediately after a run that — per the durable ledger (`getRunOutcomes`) — had **4 failed** and **1 cancelled**. The status breakdown bars likewise show failed=0, awaiting-review=0, submitted=0.

Analytics appears to read live queue-row state only (all rows re-read as "queued" after restart because failed states weren't persisted — see related issue on vanished failed rows), and ignores the run-outcomes ledger.

## Expected
Analytics should agree with the ledger at minimum after a restart (the ledger exists precisely to survive restarts). "4 failed" in the header "Last run:" line and "Failed 0" in Analytics on the same screen is contradictory.

## Impact
Medium: user can't trust either number; success-rate metric (shown as "—") is computed from data known to be wrong.

## Evidence
qa-shots/20-inbox.png (shows Analytics behind the Inbox watch dialog: Failed 0 / Queued 297)

🤖 Generated with [Claude Code](https://claude.com/claude-code)
