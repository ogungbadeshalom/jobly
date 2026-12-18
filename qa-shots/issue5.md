## Summary
Search does not reflect the query's terms. Searching for something completely unrelated to the cached job feed returns the exact same 200 cached jobs with the same "strongest match" line as the previous, different query.

## Repro
1. Search "find me software engineering roles" → "found 200 roles... strongest match Senior Software Development Engineer, Execution Services - Options at 29%."
2. New chat, search "find me underwater basket weaving instructor roles".
3. Same reply: "found 200 roles... strongest match Senior Software Development Engineer, Execution Services - Options at 29%." Same panel contents.

## Expected
Either real query-aware search, or an honest "no jobs found for X" message (guide §8-style honest failure). Silently returning irrelevant cached results is worse than both: it manufactures false hope and erodes trust in fit scores.

## Impact
High for search credibility: every query "succeeds" with the same results, so users can't tell whether search works at all.

## Evidence
qa-shots/18-zero-probe.png

🤖 Generated with [Claude Code](https://claude.com/claude-code)
