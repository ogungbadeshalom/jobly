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

## Research findings (per product)

- **ChatGPT (o1/Operator):** one collapsible strip under the reply; running shows
  shimmering "Thinking…" label (no spinner glyph); done collapses to "Thought for 1m 19s"
  — verb phrase + exact duration, muted gray, clickable. Expanded = first-person
  paraphrased bullets, deliberately lower contrast than the answer. Flat, no tree.
- **Claude (tool-use rows + artifacts):** each tool call is a full-width row (icon +
  animated "Searching the web…" label); done collapses to "Searched the web · 4 results"
  with chevron re-expand; only the active step animates; heavy output moves to a side
  panel (artifacts) so the chat stays clean.
- **Cursor (Composer):** dense ledger of uniform-height tool rows ("Read file src/x.ts"),
  mono for paths, diffstat chips ("+12 −3") as edit summaries, terminal cards collapse to
  last line + exit status, grouped sub-results inside one collapsed row.
- **Copilot Workspace (sunset):** plan-as-checklist — the plan *is* the progress UI;
  Spec → Plan → Implementation tabs, checkmarks fill in, git checkpoints as undo chips.
- **Perplexity Pro Search:** linear pipeline chips (Searching → Reading → Reasoning →
  Writing); favicons as the icon language; completed steps vanish, leaving only a
  "Sources" row as residue.
- **Manus:** chat + "Manus's Computer" live panel + progress timeline; verb-phrase
  narration labels ("Browsing LinkedIn…"); tool detail opens in the computer panel, not
  inline; produces a task replay when done.
- **v0.dev:** "Thinking" panel auto-collapses; progress = the artifact streaming;
  monochrome restraint — only the streaming region animates; file chips as summaries.
- **Devin:** one unified activity log cross-linking chat updates to raw shell commands;
  time-travel scrubbing instead of inline output dumps; plan checklist at session start.

## Cross-product patterns (ranked, adoptable)

1. **Everyone auto-collapses completed steps to one muted summary line**; only the
   active step stays expanded/animated. (The current always-open tree is the main
   noise source.)
2. **Completion summary = outcome, not event**: "Thought for 1m 19s", "Searched · 4
   results", "+12 −3". One measurable number, past tense.
3. **Three contrast tiers**: answer = full contrast, completed trace = muted, pending =
   barely visible.
4. **Animate only the active row** — shimmer on the label reads calmer than a spinner.
5. **Flat beats tree** — nesting as grouped children inside one collapsed row
   (Cursor) or click-through (Devin); no top-tier product uses tree connectors in chat.
6. **Past-tense narration labels** ("Reading jobly.com/careers…"), not event-type nouns.
7. **Residue over history**: after collapse keep a "receipt" row (sources/links/jobs
   submitted), Perplexity-style.
8. **Uniform 14–16px left-rail glyphs, uniform row height** so a 40-step run scans
   like a ledger (Cursor).
9. **Error is the only color in the collapsed state**; reserve green for the final
   outcome, not per-step.
10. **Separate plan from activity** (Copilot Workspace): checklist of intended steps
    as its own block, trace subordinate to it.
11. **Task replay** (Manus/Devin): when done, offer "View full log" instead of keeping
    the trace expanded.

*(Confidence note: ChatGPT, Claude-artifacts and Devin pages were fetched live; Cursor,
Copilot Workspace, Perplexity and Manus specifics come from widely-shared public UI —
their docs are gone, 404, or blocked. Details marked uncertain in the research were not
used as the basis for any mockup decision.)*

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
