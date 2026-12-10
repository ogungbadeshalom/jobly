# Jobly UI Critique Round — comparison

Full critique: [`critique.md`](critique.md). Evidence screenshots: `../../scratch/01–09*.png`.
Each mockup is self-contained HTML with a dark/light toggle (top-right). Palette: `#101113 / #16181b / #6e79f4`.

## Current UI vs. mockups

| Area | Current (screenshots) | Mockup | Key change |
|---|---|---|---|
| Chat activity | 6+ identical italic "Opening application at X…" rows, no overview | [`mockup-1-activity-block.html`](mockup-1-activity-block.html) | One collapsible "Applying to 6 roles…" block with live per-job dots (done/fail/running) |
| Assistant turns | Full-width plain text, ambiguous vs. streamed content | mockup-1 | Bounded surface container + hover timestamps |
| Applications panel | Raw driver errors ("Chrome debug endpoint … 127.0.0.1:60165"), mixed-status list | [`mockup-2-applications-panel.html`](mockup-2-applications-panel.html) | Plain-language errors with Details expander, filter chips, progress bar, bulk "Retry failed" |
| Jobs modal | Hard-edged modal over messy panels, tiny checkboxes, "0 selected" | [`mockup-3-jobs-modal.html`](mockup-3-jobs-modal.html) | Dim+blur backdrop, whole-row selection, select-all, "Approve 3 applications" on the button |
| Sidebar | 8 identical truncated rows, no grouping | [`mockup-4-sidebar.html`](mockup-4-sidebar.html) | First-line titles, status dot + result line, Today/Yesterday/Earlier groups, unread badge |
| Light theme | Washed borders, low-contrast accent, mono/sans mix | [`mockup-5-light-theme.html`](mockup-5-light-theme.html) | Darkened accent (#5560e8) on white, re-tiered borders, single type scale |

## Top 5 to implement first

1. Grouped activity block (mockup 1) — biggest transcript readability win
2. Human-language errors + bulk retry (mockup 2)
3. Applications filter chips + progress bar (mockup 2)
4. Jobs modal backdrop + row hit targets + count-on-button (mockup 3)
5. Light-theme contrast pass (mockup 5)
