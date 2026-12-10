# Jobly Desktop — UI Critique Round

Date: 2026-12-10 · Scope: critique + mockups only (no production code changes)
Evidence: `scratch/01-initial.png` … `09-restart-recovery.png` (dark theme, primary flow: resume upload → job search → jobs modal → approve → applications panel → failures/retry).

Reference research: Linear (dense lists, keyboard-first), Slack/Discord (chat affordances, unread markers), Notion (calm typography), ChatGPT/Claude desktop (assistant chat layout, streaming states), Raycast (command palette), Arc (sidebar collapsing).

---

## 1. Observations from screenshots

### Sidebar
- Resume card (SW Engineer / skill chips / Remove resume) and chat history compete for vertical space; chat list items are truncated identically ("find me software engineering ro…") — no differentiation between chats.
- "+ New chat" is the primary button, good. Analytics button is a one-off card with a different visual weight.
- Settings is pinned bottom — fine, but sits on a divider with no grouping.

### Chat transcript
- User messages are bubbles (indigo); assistant messages are **plain full-width text** — inconsistent and ambiguous where the assistant answer ends (message 04).
- "Opening application at ServiceNow…" status rows use a left border + italic — reads as a quote block, not an activity/progress row.
- Repeated identical status rows stack 6+ times — no grouping, no collapse.

### Jobs modal ("Jobs found for you")
- Match badges ("17% match") are low-contrast pills; ordering logic not visible (17 → 15 → 14, ok, but no sort label).
- Row checkboxes are small; the whole row should be tappable.
- Footer "0 selected / Approve selected" — approve button disabled state is only a slightly-dimmer fill, weak affordance.

### Applications panel (right side)
- Error text is loud and technical ("Failed — the Chrome debug endpoint did not open at http://127.0.0.1:60165") — port numbers/driver details leak into user UI.
- Retry buttons per card are fine, but there's no bulk retry-all and no sense of progress (how many are running?).
- Panel overlaps the composer at the bottom; its scrollbar is separate, feels like a browser popup.
- "Nothing queued" pill is good, but the panel mixes statuses (Won't apply / Failed / retried) without grouping or filtering.

### Modals / layering
- Jobs modal blocks the chat behind it; no blur/dim, so the stacked panels behind look messy (04).
- Escape-to-close and click-outside-close are not visually hinted.

### Light theme
- Light theme screenshots (03) show washed borders and the indigo accent losing contrast on white; skill chips fade into the background.

### Typography & spacing
- Base font size is small and line-height tight in the transcript; timestamps absent, so long transcripts have no temporal anchors.
- Skill chip font is monospace while all other text is sans — two type systems, unclear intent.

---

## 2. Top 10 ranked improvements

| # | Improvement | Where | Impact | Effort |
|---|---|---|---|---|
| 1 | **Group & collapse repeated activity rows** into one "Applying to N roles…" expandable block | Chat transcript | High — transcript is the core surface, currently 6+ identical rows | Med |
| 2 | **Translate technical errors into user language** ("Chrome failed to launch — retry?" with an ⓘ details expander) | Applications panel | High — the raw 127.0.0.1:60165 text is the single worst text in the UI | Low |
| 3 | **Assistant messages get a container**: subtle surface + tighter measure, aligned with the bubble system | Chat transcript | High — removes ambiguity between streamed content and user turns | Low |
| 4 | **Applications panel: status filter chips** (All / Running / Needs attention / Done) + a live progress bar of queued jobs | Applications panel | High — long sessions produce a mixed list with no overview | Med |
| 5 | **Modal polish**: dim + blur backdrop, larger hit targets for rows, "select all", footer shows count on the button ("Approve 3") | Jobs modal | Med-high — this is the main decision surface | Low |
| 6 | **Chat history differentiation**: first-line-as-title, two-line clamp, time grouping (Today / Yesterday / Earlier) | Sidebar | Med — every row currently looks identical | Low |
| 7 | **Bulk retry**: "Retry failed (4)" action in panel header | Applications panel | Med — failures are common in this domain | Low |
| 8 | **Light theme contrast pass**: accent-on-white contrast ≥ 4.5:1, chip borders darkened, panel borders re-tiered | Global | Med — light theme reads washed out | Low |
| 9 | **Single typography scale**: monospace reserved for code/job URLs only; skill chips in sans | Global | Low-med — two type systems feel accidental | Low |
| 10 | **Timestamps on transcript turns** (hover-reveal, like Claude desktop) + date dividers | Chat transcript | Low-med — transcripts have no temporal anchors | Low |

## 3. Mockups (top 5 → HTML)

| Mockup file | Covers improvements |
|---|---|
| `mockup-1-activity-block.html` | #1 grouped activity, #3 assistant container, #10 timestamps |
| `mockup-2-applications-panel.html` | #2 human errors, #4 filter chips, #7 bulk retry |
| `mockup-3-jobs-modal.html` | #5 modal polish, select-all, count-on-button |
| `mockup-4-sidebar.html` | #6 chat history grouping & titles |
| `mockup-5-light-theme.html` | #8 light contrast, #9 typography scale |

Each is self-contained (inline CSS), dark + light toggle at top-right, jobly palette `#101113 / #16181b / #6e79f4`.
