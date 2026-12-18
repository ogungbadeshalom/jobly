## Summary
Plan card correctly offered exactly 3 jobs ("Plan — Apply to 3 best-fit jobs", 3 rows, "will fill"). After clicking **Proceed**, the Run Progress window showed **"1 of 304"** and began processing the entire 304-job queue — not the 3 planned jobs. The user's instruction ("the 3 best-fit jobs") and the plan card's explicit scope were both ignored by the run engine.

## Repro
1. Queue had 304 jobs.
2. New chat → typed exactly: `Apply to the 3 best-fit jobs in my queue. Use my saved Chrome profile, attach my resume, don't auto-submit`
3. Plan card appeared listing exactly 3 jobs, each "will fill".
4. Clicked **Proceed**.
5. Run Progress window: "1 of 304", "2 of 304", "3 of 304"... job list showed all 304 queue rows.

## Expected
Run processes exactly the 3 planned jobs, best-fit first, then stops with a run report of 3 items.

## Actual
Run processed the whole queue. First 3 jobs failed "Application form did not load" and the run continued to job 4, 5, ... of unrelated queued jobs. Run was stopped via "Stop entire run"; ledger recorded **4 failed, 299 skipped, 1 cancelled**.

## Impact
- Critical safety/trust issue: user approved 3 applications; engine attempted 300+.
- The run hit real ATS sites for jobs the user never approved.
- After the stop, 299 queued rows were marked "skipped" in the ledger while remaining "Queued"+"Excluded" in the UI.

## Evidence
- Plan card screenshot: 3 jobs, "Guided", "🔒 Submission: held for your review on each job." (qa-shots/06-plan-card.png)
- Run window: "4 of 304" with the full 304-job list (qa-shots/08-run-window.png — locally retained; attached if possible)

Guide v0.4.1 §4 claims: "Saying a number ('the 3 best-fit jobs') limits the plan to exactly that many jobs, highest match first."

🤖 Generated with [Claude Code](https://claude.com/claude-code)
