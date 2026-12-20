# Issue #280 — Full-surface audit (evidence first)

Date: 2026-12-20 · Method: `npm run build` → live app via electron-driver → every surface
screenshot in `qa-shots/audit-280/*.png` (both themes where reachable) + computed-style
probes in the running renderer for every measurement below. Surfaces NOT reachable in the
audit build (no API key / no onboarding reset without behavior change): onboarding wizard,
streaming live view, run-report card, update banner. Those ship with the same tokens and
are covered by the token-level fixes in PR A.

Defects cataloged per surface; each fix batch (PR A–D) references these IDs.

## Global (PR A)

| ID | Finding | Evidence |
|---|---|---|
| G1 | Type scale drifts 9→24px with 13 distinct steps in one screen (10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14, 14.5, 15, 16, 18, 20, 22, 24). Smallest `.analytics-day-label` 9px / 11px month labels are sub-legible at 100% DPI. | 06, 11 |
| G2 | Hit targets: sidebar kebab 22×22, conv-item kebab 16px icon w/ 0 padding, `.jobs-close` renders 13px wide glyph without padding (26px declared box), `.apply-section-head` caret is a 10px text glyph, pagination buttons 26×23. All below the 24px effective minimum. | 05, 22 |
| G3 | Focus states: most buttons have `outline: none` via browser default only — `:focus-visible` exists for `.conv-item`, `.sidebar-tab`, `.shad-*`, but NOT for `.apply-*` buttons, `.tab-btn`, `.ctx-item`, `.jobs-close`, `.composer` generic `button`. Keyboard-only tabbing through Applications panel shows no focus ring on row actions. | measured |
| G4 | Hardcoded colors outside tokens: `#818cf8` interview accent ×5, `rgba(110,121,244,…)` accent-alpha ×6, `rgba(229,72,77,…)` danger-alpha ×4, `rgba(216,160,61,…)` warning bg, `rgba(255,99,99,…)` remembered-delete hover, `rgba(128,128,128,.15)` inbox tags + literal Material colors `#4caf50 #2196f3 #f44336 #ffc107` — none respond to theme. Light theme keeps dark-tuned alpha over white → washed. | 15 |
| G5 | `--radius-*` tokens exist (6/10/14) but 24 rules hardcode `border-radius` (0, 2, 3, 4, 5, 8, 10, 11, 999px, 14px). Job cards 10px, inbox rows 8px, skill chips 6px, empty-logo 11px — same visual tier, four different values. | measured |
| G6 | Spacing scale: paddings vary 1–24px with no rhythm (`.apply-row.compact` 8/12, `.job-card` 14, `.settings-body` 18/22, `.analytics-body` 18/22, `.messages` 32/48). Not a defect per-row, but adjacent surfaces differ: jobs list gap 10px vs apply queue gap 8px vs remembered list gap 6px. | 05, 22 |
| G7 | Theme switch in chat-topbar: sun + 36×20 switch + moon but the sun/moon are 14px SVGs (below hit-min) and only the switch is clickable — icons aren't separate buttons (OK a11y-wise, the label wraps them, but the visual target looks like 3 controls). | 01 |

## Sidebar + chat (PR B)

| ID | Finding | Evidence |
|---|---|---|
| C1 | Sidebar search input collapses to 23px wide (48px shell) at default 240px sidebar — unusable without resizing. The header row crams logo+wordmark+search on one line. | 01 |
| C2 | `.conv-item` 13.5px / muted-on-dark contrast 4.0:1 (156,160,166 on 16,17,19) — passes AA for large text only. Active item loses the aria-current visual weight: `.conv-item.active` = accent-soft bg + text color, but the inactive→active delta is subtle vs. hover. | 02 |
| C3 | `.assistant-text` (15px) vs `.bubble` (14px) vs composer (14.5px) — three text sizes for one conversation. Assistant plain text max-width 85% vs bubble 75% vs messages column 860px — the three measures don't share a left edge when the window is wide. | 03 |
| C4 | `.msg-actions`/`.assistant-actions` opacity 0.7 + 26px buttons with 2px gap — hit targets adjacent with no spacing. | 03 |
| C5 | Composer: `height: 60px` fixed textarea for a 1-line placeholder — tall empty box; focused border-color change only (0.67px→accent, no width/offset change) is nearly invisible. | 24, 25 |
| C6 | Jobs overlay modal: max-height 520px fixed, header h2 18px, list gap 10px; `.jobs-close` ✕ is text-glyph 13px effective (no padding) — smallest close button in the app; inconsistent with `.shad-dialog-close` (28×28 padded). | 02, 22 |
| C7 | Jobs footer "0 queued" is 13px mono muted — the one actionable status in the modal is the quietest text on the surface. | 22 |

## Panels: Applications/Jobs/Apply/Analytics/Inbox (PR C)

| ID | Finding | Evidence |
|---|---|---|
| P1 | `.apply-head` (175px tall) crams "Applications (227)" + rows-per-page + browser-profile select + Delete + new-profile input + seed checkbox + Create button + startable chip + hint on one row with `justify-content: space-between` — title vertically centered against a 175px action stack; FAILS at 1086px window (form overlaps title). | 04 |
| P2 | `.apply-section-label` 11px/700/uppercase vs `.conv-group-heading` 10.5px/600 — two near-identical but different "section header" styles; count chips 10px inside 999px pills read as noise next to 12px row titles. | 05 |
| P3 | `.apply-view-log` is a bare 16px link-style button (no border, no padding, no bg, 61×24) sitting next to 11px bordered chips — reads as a different component family; alignment `align-self: center` puts it at cap-height against 23px chips. | 05 |
| P4 | Pagination buttons 26×23px, gap 4px; current page uses accent bg. Disabled ‹ at 0.45 opacity is indistinguishable from enabled at small size. aria-labels correct (kept from #284). | 08 |
| P5 | `.job-card` (Jobs modal) 96px tall for a title + meta + link — the "View application page" link (12px) is the only interactive element and its hit target is 16px tall. | 22 |
| P6 | Analytics tiles: `.analytics-num` 22px mono but success-rate "—" tile has no `analytics-tile-accent` differentiation when empty; section titles 12px uppercase muted vs panel labels 11px/700 uppercase — two uppercase systems again. 14-day chart bars 3px min-height with 9px labels. | 06 |
| P7 | Inbox watch: rows use literal grays (`--text-muted, #888` fallback), tag chips use Material-palette colors (G4); `.inbox-row` padding 8/10 vs apply-row 8/12 vs remembered 8/10 — same tier, inconsistent. | 10 |
| P8 | ~~Analytics modal opens as Radix dialog; Applications FAILS & SKIPPED "View log" opens a second overlay (.jobs-overlay) — Esc handling differs~~ **Correction (PR C re-test):** the job log uses `useDialogA11y(!!logJobId)`, which moves focus into the dialog on open and closes on Escape — the audit probe had fired Escape on `document` (outside the dialog), which correctly does nothing. No code change needed; both modal systems handle Esc when focus is inside. | 07 |

## Settings + modals + empty/error (PR D)

| ID | Finding | Evidence |
|---|---|---|
| S1 | Settings modal 720×620 fixed; `.tab-list` 170px + 10 tabs; active tab = accent-soft bg + accent text (12.5px) but inactive tab text is 13px muted — active tab renders SMALLER than inactive (font-size pinned 13px, but the active pill's padding makes the hit area look off; icon 14px vs text 13px alignment drifts when label wraps, e.g. "Remembered answers" two-line). | 11, 12 |
| S2 | Remembered-answers Delete chip: 11px text on 1px danger border, 2px 10px padding — destructive action is the smallest control in the modal, directly under the answer text it deletes. No spacing rule separates it from the answer. | 12 |
| S3 | Appearance tab: single "Light mode" checkbox + explainer — the Settings-side theme control duplicates the topbar switch, and the checkbox style (accent-color) doesn't match the shad-switch used in the topbar. | 13 |
| S4 | `.form-col input` focus = border-color only (outline: none) — matches G3; Profile tab's 4 inputs show no visible focus when tabbed. | 11 |
| S5 | Empty chat state: `.empty-headline` 24px/600 with typewriter caret — the `min-height: 1.3em` reserves space, but the caret sits inline causing a 2px layout shift per frame in some fonts; subline 14px muted OK. Light theme headline #1c1c1a passes. | 16, 18, 23 |
| S6 | Light theme: `.apply-state` pill borders (border: var(--border) #e0e0de on #fff bg) — 1.6:1 contrast, below the 3:1 UI-component minimum. Same for pagination non-current buttons. | 15 |
| S7 | Error chat state: error text renders as a normal assistant paragraph — no icon, no tone (danger color only in some paths); "Try again" mentioned in copy has no corresponding button affordance in the transcript. (Behavior constraint: copy/affordance pairing kept as-is; visual tone pass only.) | 19 |
| S8 | Gate banner, run modal, remembered dock share `.danger-btn`-family styles with 4 alpha variants of the same danger hue (G4). | measured |

## Cross-cutting motion

| ID | Finding |
|---|---|
| M1 | Entrance animations exist for modals (160–200ms) but NOT for the sidebar collapse (220ms width only — fine), status lines (240ms in), or hover transitions (150ms). Mixed 150/160/200/220/240ms — consolidate to two durations (fast 150ms, modal 200ms) + one easing. |
| M2 | `prefers-reduced-motion` handles the typewriter caret only; activity-pulse + run-indicator-pulse + jobs-overlay-in keep animating. |

## Contracts preserved (checked before any edit)

- act-or-ask, calibration labels ("Worth a look"/"Strong match"), aria-current on sidebar tabs + pagination semantics (`tests/apply-pagination-overflow.test.tsx` wrap contract), composer 60px height + `.chat` padding (`composer-responsive`, `editorial-round`), `.apply-expand` bottom offset (ui-fixes-round2), modal fixed heights (modal-dimensions), provenance markers (out/ bundles), status-line/jobs-modal keyframes (v2-qa-defects), light-theme token block presence (ui-round2).
