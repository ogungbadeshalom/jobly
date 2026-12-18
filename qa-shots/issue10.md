## Summary
The first 3 jobs in the apply run failed with **"Application form did not load"** within ~60 seconds of the run starting — all three were Workday-hosted postings (`perkinscoie.wd115.myworkdayjobs.com`, Mercy). The run then moved on without any distinguishing handling: no retry, no blocker modal, no hint that all failures shared one cause (likely Workday's anti-bot or slow SPA rendering needing wait/retry).

Per the guide §8, "Application form did not load" means "broken embed, script error" — but 3/3 jobs from two different companies failing identically suggests a systematic handling gap for Workday sites (the most common ATS), not broken postings.

## Expected
- A wait-and-recheck pass for slow-loading forms (Workday apps render asynchronously).
- Failure-rate circuit breaker: 3 identical failures in a row should pause the run and surface a message ("All 3 attempts failed with the same reason — continue?") instead of ploughing through 300 queued jobs.

## Impact
High: if most ATS feeds are Workday, most runs will fail wholesale while the queue keeps burning through jobs.

## Evidence
Run window screenshot (qa-shots/08-run-window.png) showing "Failed — Application form did not load" ×3 then "Running" on job 4.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
