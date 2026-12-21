# jobly — Design System Proposals

Three distinct design directions for jobly, a Windows-first Electron AI chat app for job
applications. Every direction covers the same token set (color light+dark, type, radius,
spacing) and the two defining screens: the chat conversation view and the jobs review modal.

| Direction | One-liner | Mockups |
|---|---|---|
| A — Linear-clean | Dark-first, technical-premium | `A-chat.png`, `A-jobs.png` |
| B — ChatGPT-simple | Light, airy, zero chrome | `B-chat.png`, `B-jobs.png` |
| C — Warm copilot | Light, human, encouraging | `C-chat.png`, `C-jobs.png` |

---

## Direction A — "Linear-clean"

### Manifesto

Applying to jobs is work, so the tool should feel like the best work tool you've ever used.
Dark-first, crisp edges, monospace numbers, zero decoration — the interface recedes and the
data leads. It appeals to people who *choose* software for a living: engineers, designers,
anyone whose text editor is dark. Premium comes from precision, not warmth.

**Design tokens**

```jsonc
{
  "color": {
    "light": {
      "bg": "#ffffff", "surface": "#f7f7f8", "surface2": "#efeff1",
      "border": "#e3e3e8", "text": "#111113", "muted": "#6b6b76",
      "accent": "#5a5fde", "success": "#1f9d63", "warning": "#c78a1d"
    },
    "dark": {
      "bg": "#08090a", "surface": "#101113", "surface2": "#16181b",
      "border": "#232629", "text": "#f7f8f8", "muted": "#9ca0a6", "faint": "#6b7076",
      "accent": "#6e79f4", "accentSoft": "rgba(110,121,244,.14)",
      "success": "#4cb782", "warning": "#d8a03d"
    }
  },
  "font": {
    "sans": "Inter (400/500/600/700) — UI, chat",
    "mono": "JetBrains Mono (400/500) — salaries, match %, tags, kbd"
  },
  "radius": { "sm": 6, "md": 10, "lg": 14 },
  "spacing": [4, 8, 12, 14, 16, 24, 28, 60]   // 4px base; 60px chat gutter
}
```

Signals in the mockups: dark `#08090a` canvas, purple `#6e79f4` accent, mono match
percentages, tag chips per job, dense right rail with queue state, keyboard hints under the
composer.

**Best when:** the audience skews technical; the brand wants to feel like Linear, Raycast,
Vercel. **Risk:** to non-technical job seekers "dark developer tool" can read as
intimidating — the opposite of the brief.

---

## Direction B — "ChatGPT-simple"

### Manifesto

People already know how to use ChatGPT, so jobly should look like the thing they trust.
White canvas, generous whitespace, one green accent, no sidebar clutter beyond chat history.
The interface is deliberately invisible: content is the interface. It appeals to everyone —
the 55-year-old career-switcher and the new grad alike — because there is nothing to learn.

**Design tokens**

```jsonc
{
  "color": {
    "light": {
      "bg": "#ffffff", "surface": "#f7f7f8", "border": "#ececf1",
      "text": "#0d0d0d", "muted": "#8e8ea0", "faint": "#acacbd",
      "accent": "#10a37f", "accentSoft": "rgba(16,163,127,.08)"
    },
    "dark": { // derived for parity; B is light-first
      "bg": "#1f1f22", "surface": "#2a2a2e", "border": "#3a3a40",
      "text": "#ececf1", "muted": "#a5a5b0",
      "accent": "#19b48e", "accentSoft": "rgba(25,180,142,.12)"
    }
  },
  "font": {
    "sans": "Source Sans 3 (400/600/700) — everything"
  },
  "radius": { "sm": 8, "md": 12, "lg": 20 },   // pill buttons: 20
  "spacing": [8, 12, 14, 16, 22, 24, 28]       // airy; ~740px max content column
}
```

Signals in the mockups: single-column 740px chat, pill composer, round checkboxes, plain
"94%" in green, footnote disclaimer under the composer. One font family, one accent color.

**Best when:** fastest path to "feels familiar on day one" for the broadest audience.
**Risk:** it looks like ChatGPT — including when jobly is *not* as capable. Nothing here is
ownable; the $49/$89 positioning ("we apply for you") needs some visual confidence that pure
minimalism doesn't supply. Monotone also flattens the moments that should feel rewarding
(a recruiter reply, a 94% match).

---

## Direction C — "Warm career copilot" *(recommended)*

### Manifesto

Job hunting is emotional — hope, rejection, imposter syndrome at 11pm. jobly is the
copilot that sits on your shoulder: confident but never corporate, warm but never cute.
Cream paper, ember orange, a serif voice for headlines. It appeals to people who want an
ally, not a tool — which is exactly who pays $49 for peace of mind.

**Design tokens**

```jsonc
{
  "color": {
    "light": {
      "bg": "#fdf9f4", "surface": "#ffffff", "cream": "#f5eee4", "border": "#eadfd2",
      "text": "#2d2a26", "muted": "#8a8177", "faint": "#b5aca0",
      "accent": "#e8643c", "accentDeep": "#c74a26", "accentSoft": "#fdeee8",
      "success": "#3f9d6e", "gold": "#e5a13d"
    },
    "dark": { // "dusk" variant, same hues deepened
      "bg": "#201b17", "surface": "#2a241f", "cream": "#332c26", "border": "#443a31",
      "text": "#f5ede4", "muted": "#b0a499",
      "accent": "#f07a50", "accentDeep": "#ff9a6b", "accentSoft": "rgba(240,122,80,.16)",
      "success": "#5cb98a", "gold": "#eab355"
    }
  },
  "font": {
    "display": "Fraunces (600/700, opsz) — headlines, greeting, logo",
    "sans": "Nunito Sans (400/600/700/800) — UI, chat, body"
  },
  "radius": { "sm": 8, "md": 14, "lg": 22 },   // chat bubbles get 18/18/4/18 tail
  "spacing": [8, 10, 12, 14, 16, 18, 26, 30]   // 4px base, generous card padding
}
```

Signals in the mockups: cream `#fdf9f4` canvas, ember `#e8643c` primary, Fraunces serif for
"Good morning, Sarah ☀️" and the modal headline, "Why it fits" explainer strips, an
encouragement callout with real stats ("7 applied, 3 replies"), momentum card with a refill
CTA, human microcopy ("your call", "skipping it unless you say otherwise").

**Why this fits jobly best:**

1. **It sells the paid promise.** The product's differentiator is *agency* — it applies for
   you. C is the only direction whose UI narrates that agency: why-it-fits strips, warm
   CTAs ("Approve & apply for me"), progress framed as momentum.
2. **Premium ≠ dev-tool.** Warm paper + serif display reads "thoughtful consumer product"
   (Headspace, Notion-adjacent) — premium to a non-technical audience without intimidating
   them the way A does.
3. **Ownable.** A is Linear, B is ChatGPT. C is jobly. For a consumer brand at $49/$89,
   distinctiveness compounds: the brand should be recognizable from one screenshot.
4. **The dark variant already exists** ("dusk") in tokens, so dark mode doesn't cost a
   redesign later.

---

## Comparison

| | A — Linear-clean | B — ChatGPT-simple | C — Warm copilot |
|---|---|---|---|
| First impression | precise, serious | familiar, neutral | friendly, confident |
| Appeals to | technical users | everyone (lowest common denom.) | non-technical seekers, emotionally invested |
| Differentiation | low ( Linear clone risk) | very low (ChatGPT clone risk) | **high** |
| Premium signal | precision | restraint | warmth + narrative |
| Risk | intimidates non-tech users | generic; weak brand | "too soft" for power users (mitigate: keep data density) |
| Dark mode | native | parity-only | dusk variant, tokenized |

## Recommendation

**Adopt C as the default design language**, keeping two things from the others:

- From A: the right-rail **queue/status column** pattern (scan-able application state) and
  mono (JetBrains Mono) for credit counts and match %, so numbers stay factual.
- From B: the **740px single-column chat** discipline and the disclaimer line under the
  composer — trust matters when software sends applications on your behalf.

Concretely: ship v1 on C-light with the dusk tokens wired from day one; revisit A only if
research shows a strong technical user segment asking for it.

## Implementation notes (faster-chat fork)

- Tailwind: add tokens as CSS custom properties under `:root[data-theme]` (light / dark);
  map into `tailwind.config` colors as `bg`, `surface`, `accent`, etc.
- Fonts via Google Fonts CDN or `@fontsource`: Fraunces + Nunito Sans (+ JetBrains Mono
  if the A-derived numeric treatment is adopted).
- Radius and spacing map to existing Tailwind scales; the 22px "lg" replaces `rounded-2xl`
  usages in the fork's components.

---

# Apply-Flow Redesign — C-Hybrid (2026-12-21, owner-approved)

- **Intent:** chat becomes the only cockpit. The Applications panel is demoted to a read-only ledger. A run starts from a chat command, streams as per-job cards inline in chat, detaches when the user walks away, and notifies when it needs them. Auto-submit is the default; review-before-submit is opt-in. The startup modal is removed.
- **Approval:** approved by the owner 2026-12-21. Docs merge to main now; implementation follows (no builds while the release hold is in effect).
- **Integration constraint:** closed vocabulary, stop epoch, `UNKNOWN_SUBMIT`, and all control-plane behaviors are **immutable** — this flow is a new surface over them, never a weakening of them (see `docs/control-plane-safety-design.md`).

## The flow, start to finish

1. **Launch:** app opens straight to chat. NO modal. NO startup popup (removes the "applying to jobs" popup — it was panel machinery leaking).
2. **Command:** user types "apply to 20 jobs" (or any variant). The intent router (PR-K classification: ACT intent) starts a run DIRECTLY — a plan card appears in chat (kept: it's useful), then the run begins. No profile picker, no panel visit. Browser profile = default (settings can change it; not a run-blocking step).
3. **Live run cards in chat:** one card per job, collapsed by default; the ACTIVE job's card is expanded streaming steps (`Opening ✓ / Filling 9/14 / CAPTCHA solved ✓ / Submitted ✓`). Card states map 1:1 onto the control-plane queue states:
   - `Submitted ✓` ← `SUBMITTED`
   - `Filling ●` ← `CLAIMED` / `FILLING` / `READY` / `SUBMITTING`
   - `Needs you ⏸` ← `NEEDS_USER`
   - `Failed ✗` ← any `FAILED_*` / `CANCELLED` (taxonomy label shown in the card)
   - `Unknown SUBMIT ?` ← `UNKNOWN_SUBMIT` (never rendered as success, never auto-retried — PR-C rules hold on this surface too)
4. **Needs-you moments:** forbidden-field question (PR-D closed vocabulary — `ASK_USER`), CAPTCHA fallback (no shipped key), OTP timeout → the card shows the question inline + a Windows notification fires. User answers in the card (input + "Answer & continue"). Answers flow through the existing `NEEDS_USER` → back-to-`QUEUED` resolution path; the LLM still never supplies values, only the user does.
5. **Detach:** a `[Detach]` button collapses the whole run to a pill: "▶ Run #4 running in background — 3/20 · tap to re-attach". The run continues in the main process (already true — control plane). **Closing the app PAUSES the run** — queue rows persist; relaunch re-attaches and resumes from the queue (in-flight job restarts cleanly via the attempt path). The detach pill reflects paused state on relaunch. *(Builder-check resolution, owner decision 2026-12-21: pause-on-close accepted over an out-of-process worker — that is Phase-2-sized; revisit only if the owner later asks.)* Notifications keep flowing for needs-you moments while the app is open. STOP from the pill or from chat still fires the epoch transaction — stopping detached works identically to stopping attached. *(Builder-check Q3 additions: `run_id` → `chat_id` binding is needed for pill re-attach; Windows notification plumbing for needs-you moments while detached must be built — blockers currently only fire the in-app modal; STOP-from-pill already works via the epoch transaction.)*
6. **Finish:** final tally card: "17 ✓ submitted · 2 need review · 1 unknown-submit" + `[Open Applications ledger]`. Unknown-submit items in the tally link to the PR-C resolution pair ("I applied manually / it's confirmed" · "it did not go through").
7. **Applications panel = ledger only:** read-only history (per-job outcome, logs, filters). ALL start/queue/configure actions removed from it. Re-include stays (it's a ledger action). *(Builder-check Q5 demotion detail: remove onStart / profile-picker / config from `ApplyPanel.tsx`; keep ledger rows, pagination, filters, job-log dialog, re-include, unknown-submit resolution links.)*
8. **Auto-submit default:** submissions happen automatically. Settings → "Review before submitting" toggle (default OFF). When ON, each job pauses at the review gate as today. When OFF, only forbidden-field questions pause — the PR-D never-auto-answer list (EEO, salary, work authorization, relocation, criminal history, attestations) is **hard**: auto-submit never bypasses it, default is ask. *(Builder-check Q4 gate addition: the auto-submit wrapper must refuse to submit when `unansweredRequired.length > 0` or forbidden-field `ASK_USER` results exist → route to `NEEDS_USER` instead. Strengthens the gate; ~20 lines in the shell's auto-submit wrapper.)*
9. **Per-chat run history:** each chat conversation shows its own run cards in its timeline (chat-scoped, not global). The ledger remains global. *(Builder-check Q2 plumbing note: run cards are EPHEMERAL timeline items rendered from live queue state — not persisted messages; history comes from the ledger. Per-chat binding via `chat_id` on the run + `executionId` re-keyed as `apply-${runId}-${jobId}`.)*

## Requirements mapped from the owner's complaints (verbatim intent)

- "finds the jobs and doesn't apply" → chat starts runs directly (2)
- "application panel annoys tf out of me" → ledger-only (7)
- "didn't i tell you to adopt how actify does it" → live cards in chat (3)
- "startup modal for what??" → removed (1)
- "auto-submit by default, changeable in settings" → (8)
- "review before submit... meant to be autonomous" → same as above (8)
- "applying to jobs modal pop up" → same as (1)

## Constraints

- Closed vocabulary + stop epoch + `UNKNOWN_SUBMIT` + all control-plane behaviors are IMMUTABLE (integrate, don't weaken)
- Driver architecture *(builder-check Q1 resolution, owner directive: browser-use as main, but constrained)*: **Driver interface extracted in Phase 1** (cheap refactor — `launchContext`/`launchForProfile` seams exist). The **CDP-attach TS driver remains PRIMARY** — it implements browser-use's useful patterns (frame-aware DOM extraction, consent-wall navigation, fill ladder with readback) in a deterministic, closed-vocabulary-safe way. **browser-use** (https://github.com/browser-use/browser-use, Python) slots in as an **OPTIONAL driver behind the interface WITHOUT its own LLM loop** (custom-action/restricted mode only) — its autonomous agent loop would violate the immutable closed vocabulary. browser-use's own Playwright-managed browser is incompatible with the real-Chrome fingerprint design; it supports `connect_over_cdp` for attach if ever needed. Phase 1 (flow UI) is driver-agnostic and ships before Phase 2 (driver swap).
- Applications panel keeps pagination, filters, logs (QA-passed features)
- Release hold in effect: this design merges to main; implementation follows but NO builds

## Implementation outline (for the plan, not this session)

1. Run-card chat components + activity-stream → chat-timeline plumbing
2. Run detachment (pill state, re-attach, notifications)
3. **Phase 1 scope addition (builder check): Driver interface extraction** (~1 day, driver-agnostic refactor using existing `launchContext`/`launchForProfile` seams)
3. Auto-submit default + review toggle in settings
4. Startup modal removal + panel demotion (remove start buttons, keep ledger)
5. Per-chat run binding
6. Guide update + QA round

## Phase 2 — Driver swap

*(Amended by builder check Q1, owner directive: browser-use as main but constrained — see the driver-architecture constraint above.)* Driver swap: the Driver interface (extracted in Phase 1) gets a browser-use implementation as an OPTIONAL driver — custom-action/restricted mode only, NO autonomous LLM loop (closed vocabulary is immutable); the CDP-attach TS driver remains PRIMARY; browser-use's Playwright-managed browser is incompatible with the real-Chrome fingerprint design (use `connect_over_cdp` if attach is ever needed); canary/bot-detection checks before switching per-ATS behavior over.

## Approaches considered

- **A fire-and-forget:** rejected — needs-you moments arrive too late, debugging is opaque
- **B live-always:** rejected — floods chat by job 9, breaks if streaming breaks
- **C hybrid:** CHOSEN — live when interesting, detach when not, notification for needs-you; degrades to A gracefully
