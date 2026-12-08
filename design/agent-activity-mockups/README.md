# Agent Activity redesign — 5 mockups

Research + design exploration for jobly's Agent Activity panel (currently: tree of
execution events in the chat column — ✓ / pulsing dot / muted / ✕, nested tool calls,
per-op durations). Each file is self-contained, clickable, and uses the jobly palette
(dark `#101113`/`#16181b`, accent `#6e79f4`, radius 6/10/14). All include a dark/light
theme toggle and realistic activity data (Searching jobs → Reading application form →
Filling fields → Paused for review).

| # | File | Pattern source | Pros | Cons |
|---|------|----------------|------|------|
| 1 | `1-chatgpt-inline-steps.html` | ChatGPT o1/Operator "Working" strip | Familiar; one collapsible strip keeps the chat clean; header summarizes when done ("3 steps · 48s") | Less structure for many nested tool calls; detail lives in rows |
| 2 | `2-claude-tool-blocks.html` | Claude.ai tool-use blocks | Richest: per-call card with icon, verb+object, result stat, expandable inputs/results; nests sub-steps inside the running card | Tallest; can feel heavy when 6+ calls run |
| 3 | `3-cursor-mono-log.html` | Cursor Composer step log | Most information-dense; mono verb column + tree gutter glyphs + right-aligned durations; devs love it | Terminal-ish; less approachable for non-technical users |
| 4 | `4-timeline-rail.html` | Perplexity Pro Search / Manus progress rail | Calmest; single vertical rail, one node per step, hover-to-peek detail; near-zero chrome | Weakest for failures/detail; nesting is subtle |
| 5 | `5-phase-cards.html` | Copilot Workspace / Devin plan panel | Groups the run into human phases (Plan → Execute → Review) with progress meters; matches jobly's pause-for-review workflow | Requires mapping raw events → phases; most build effort |

## Research findings (cross-product patterns)

- **Collapse when done.** Nearly every product auto-collapses completed activity to a
  one-line summary (ChatGPT "Thought for 12s", Claude header-only blocks) and keeps only
  the current step expanded.
- **Small left-aligned status glyphs** (12–16px) with color reserved for state:
  success green, error red, running accent, pending faint gray.
- **One running indicator at a time** gets motion (spinner or pulsing dot); everything
  else is static.
- **Durations right-aligned in mono** — ChatGPT, Cursor and Devin all set timings in a
  monospace face, de-emphasized.
- **Verb + object headline** ("Searched jobs", "Read application form") with the result
  count as a stat chip (Claude, Cursor, Perplexity).
- **Detail on demand**: raw payloads/results are always one click (or hover) away, never
  shown by default.
- **Human-legible grouping**: Copilot Workspace and Devin bucket steps into named phases
  instead of exposing raw event trees.

## Recommendation

**Option 5 (phase cards) as the target, borrowing Option 2's expandable tool block rows
inside the Execute card.** The Plan → Execute → Review structure mirrors what jobly
already does (search → apply → pause for human approval), gives non-technical users a
clear progress story, and meters communicate state at a glance. If build effort must be
minimal first, Option 1 is the cheapest upgrade over the current panel: keep the existing
event tree but wrap it in a ChatGPT-style collapsing strip with a "N steps · total time"
header and per-row detail expansion.

## Viewing

Open any file in a browser. Interactions: header click = collapse/expand the whole
block, row click = expand raw detail, theme button = dark/light.
