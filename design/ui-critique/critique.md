# jobly UI Critique & Top-10 Improvements

Date: 2026-12-10 · Scope: critique + mockups only (no production code changes)
Evidence: `scratch/01–09*.png` (this repo) · Mockups: `design/ui-critique/mockup-1..5*.html` (self-contained, dark + light, jobly palette)

## Reference apps studied
Linear, Slack, Discord, Notion, ChatGPT desktop, Claude desktop, Raycast, Arc.
Pattern notes are from working knowledge of these products (live web research was attempted
twice; both passes failed on network errors — searches returned no results). The patterns
cited are stable, well-documented conventions (hover-reveal actions, ~720px text measure,
blur-backdrop dark modals, icon rails with tooltips), not version-specific details.

---

## Top 10 improvements (impact-ordered)

### 1. Always-visible message action buttons → hover-reveal icon row  ⭐ highest impact
- **Wrong today:** every assistant message permanently shows 5 ghost buttons (Copy / Good / Bad / Retry / More) — `09-agent-activity-tree.png`, `04-light-mode-chat.png`. With 5 messages on screen that's 25 low-contrast buttons competing with the content, and they read as broken/dead because they sit at ~30% opacity.
- **Reference:** ChatGPT & Claude desktop show the action row only under the *hovered* (or most recent) message; Slack reaction/toolbar icons appear on row hover.
- **Fix:** wrap each message in a `.turn` group; actions `opacity:0 → 1` on turn hover/focus-within, 150ms ease. Keep them always visible for the *last* message so discoverability survives. See **mockup-2**.

### 2. Sidebar rows: rename/delete affordances & density
- **Wrong today:** conversation rows are tall with actions surfaced as separate buttons/overflow menus; rows like "hi", "hello" repeat with no secondary affordance visible until interaction (`02-chat-expanded-sidebar.png`). Row height wastes ~30% vertical space vs Linear/Slack.
- **Reference:** Linear 32px rows, hover reveals a compact icon cluster (rename/more); Slack hover shows quick actions in-place. Date-group headers are 10–11px uppercase muted.
- **Fix:** 32px rows, actions (✏️ ⋯) fade in on hover/focus, uppercase group labels, unread accent dot. See **mockup-1**.

### 3. Composer: split "Type a message…" + wide Send block → one pill with inline tools
- **Wrong today:** composer is a full-width flat rectangle with a large squared "Send" button visually detached at right (`01-initial.png`). Tools (Applications, Jobs for you) float far away as separate floating buttons. No focus ring.
- **Reference:** Raycast / ChatGPT composer = single rounded pill; tool buttons inside the bottom row; compact accent send button with ⏎ hint; whole pill glows on focus.
- **Fix:** 16px-radius pill, `:focus-within` accent border + soft ring, tools inside, Send 30px accent pill with ⏎ kbd. See **mockup-3**.

### 4. Modal: hard dim backdrop → blur + hairline border + deep shadow
- **Wrong today:** Settings/Analytics modals sit on a dark dimmed backdrop with a barely-visible border; on dark theme the modal edge nearly dissolves into the app (`06-settings-modal-dark.png`, `07-analytics-dark.png`).
- **Reference:** Slack & Linear dark modals use backdrop-blur, 1px hairline border, and large soft shadow for elevation; radius 14–16px.
- **Fix:** `backdrop-filter: blur(8px) saturate(1.1)`, border 1px `--border`, shadow `0 24px 64px rgba(0,0,0,.5)`, radius 16px. See **mockup-4**.

### 5. Collapsed sidebar: unlabelled grey dots → 52px icon rail with tooltips
- **Wrong today:** collapsed state shows a column of anonymous grey dots; the only way to know which chat is which is clicking (`03-sidebar-collapsed.png`). Expand control is ambiguous.
- **Reference:** Discord/Slack collapsed rails label on hover via tooltip; active item gets accent indicator; nav pinned bottom.
- **Fix:** 52px rail, hover tooltips naming each chat, active accent dot, bottom-anchored Analytics/Settings/Expand. See **mockup-5**.

### 6. Warning banner is a full-bleed orange strip
- **Wrong today:** the profile-incomplete banner spans the entire content width in saturated amber and pushes content down (`01-initial.png`). It's the loudest element on screen for a non-fatal state.
- **Reference:** Linear/Notion use slim inline callouts (24–36px, soft tinted background, small icon, dismiss affordance) or toasts.
- **Fix:** slim inline callout under the header (icon + one line + "Open Settings" link), soft warning tint, dismissible.

### 7. Chat typography: no max measure, uneven line-height, bubble asymmetry
- **Wrong today:** assistant text spans the full content width (very long lines on wide windows), user messages are full-radius pills that visually shout (`02`, `04`).
- **Reference:** ChatGPT/Claude cap text at ~720–800px, assistant prose is full-width plain text at 14px/1.65; user messages get a soft rounded-rect bubble (~10px radius, not 50%).
- **Fix:** `.turn { max-width:720px; margin:auto }`, assistant 14px/1.65, user bubble radius 10px in `--accent-soft`.

### 8. Theme toggle affordance: sun/moon + oversized switch
- **Wrong today:** a big switch flanked by sun/moon icons sits in the header (`01`, `04`) — three elements for one boolean, heavy visual weight in the top-right corner.
- **Reference:** Linear/Raycast use a single small icon-button that swaps glyph (or ⌘K command). Claude desktop: one subtle moon icon.
- **Fix:** single 28px icon-button (sun in dark / moon in light), keyboard shortcut, move into Settings for a quieter header.

### 9. Analytics modal: empty-state bars and mono digits inconsistent
- **Wrong today:** "STATUS BREAKDOWN" bars render as full-width faint tracks even at 0 with a lone red bar for `failed` at total width (misleading — reads as 100% of something) (`07-analytics-dark.png`); bar scale isn't relative.
- **Reference:** Linear insights: bars scale to max value, zero states show "No data yet" placeholder text; digits use tabular/mono alignment.
- **Fix:** scale bars to max count, show a proper empty state ("No applications yet — queue one from chat"), keep JetBrains Mono for numbers.

### 10. Micro-polish pass
- Scrollbars: native grey thumb next to the near-black sidebar (`02`) — style thin overlay scrollbars (Arc/Linear).
- "Jobs for you" / "Applications" floating buttons cast heavy borders; make them quiet ghost buttons or move into the composer tool row (ties to #3).
- Focus states: existing `:focus-visible` outline is good; extend to conversation rows.
- Motion: add 120–160ms ease transitions on sidebar collapse/expand and modal enter (scale .98→1 + fade).

---

## What's already good (keep)
- Token-driven dual theme with correct light palette (`styles.css`).
- Job search results panel with match % + "why it fits" chips (`08-chat-activity.png`) — genuinely distinctive.
- Keyboard focus outline consistency.
- Sidebar date grouping already exists (TODAY / LAST 7 DAYS).

## Mockups
| File | Covers improvements |
|---|---|
| `mockup-1-sidebar-affordances.html` | #2 sidebar rows, hover reveals, density |
| `mockup-2-chat-typography.html` | #1 hover-reveal actions, #7 typography/measure |
| `mockup-3-composer.html` | #3 composer pill with inline tools |
| `mockup-4-modal-treatment.html` | #4 blur/border/shadow modal |
| `mockup-5-collapsed-rail.html` | #5 icon rail with tooltips |

All mockups: self-contained HTML, jobly palette tokens, dark+light via "Toggle theme" button top-right.
