## Summary
The "Jobs found for you" panel and chat summary use "Excluded" + "Re-include" wording. The guide (§3, §6) and the chat assistant's own message both say **"Don't apply"**:
- Chat after search: "...use 'Don't apply' on any you want me to skip."
- Guide §3: "click **Don't apply** on it — the agent will skip it. Changed your mind? Click **Re-include**."

The Applications tab rows DO show "Don't apply" (for queued rows), but the search panel shows "Excluded" immediately — inconsistent vocabulary for the same action across two panels, and the chat's instruction names a button that doesn't exist in the panel it refers to.

## Repro
1. Search "find me software engineering roles".
2. Read the chat reply ("use 'Don't apply' on any you want me to skip") while the panel shows "Excluded" / "Re-include" chips on rows.

## Impact
Low-medium: confusing flow — the user is told to click a button that isn't there. Vocabulary should be unified (either "Don't apply" everywhere or "Exclude" everywhere).

## Evidence
qa-shots/05-search.png

🤖 Generated with [Claude Code](https://claude.com/claude-code)
