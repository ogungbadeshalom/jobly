## Summary
Opening "Inbox watch" from the sidebar while another dialog (e.g. Analytics) is already open stacks a second modal on top of the first instead of switching views. Both remain open; the user must click two ✕ buttons to get back to a clean state. Dialogs don't raise/focus clearly — the first dialog stays visible behind.

## Repro
1. Click Analytics (modal opens).
2. Click Inbox watch (second modal opens on top).

## Expected
Switching sidebar views should close/replace the previous modal, or Inbox watch should be reachable only when no other modal is open.

## Impact
Low-medium: UI confusion, doubled close actions, and a visually broken state (two modals + backdrop overlap).

## Evidence
qa-shots/20-inbox.png

🤖 Generated with [Claude Code](https://claude.com/claude-code)
