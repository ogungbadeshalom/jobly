## Summary
The Applications tab "Start applying" button reads **"297 in queue"** and is **disabled**, while all 297 rows display status **"Queued"**. There is no explanation of why nothing is startable.

Root cause (from data): every row also carries an "Excluded" chip (`excluded=1`), and excluded jobs aren't startable. But the header still counts them as "in queue", the rows still say "Queued", and nothing tells the user "re-include jobs to enable applying".

Guide §8 documents this trap ("Jobs in my queue but Start says 'N in queue'") but the app's own UI doesn't follow the guide's advice — the guide says the button is disabled when "everything is failed, awaiting review, or already submitted", yet here rows are plain Queued+Excluded.

## Expected
- Either count only startable jobs in the button ("0 startable"), or
- show a hint on hover/disabled state: "All queued jobs are excluded — Re-include some to start applying."

## Impact
High: this is a full dead-end state for the primary action of the app, with 297 jobs "in queue" and no path forward except noticing a small chip on each row.

## Evidence
qa-shots/21-start-disabled.png

🤖 Generated with [Claude Code](https://claude.com/claude-code)
