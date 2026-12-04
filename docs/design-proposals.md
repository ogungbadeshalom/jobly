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
