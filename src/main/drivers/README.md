# Drivers

Browser-automation drivers behind the `Driver` interface (`src/main/driver.ts`).

- **`cdp-driver.ts` — PRIMARY.** Attaches to the user's real Chrome (Edge
  fallback) over CDP: spawn with minimal flags, connectOverCDP, frame-aware
  DOM extraction, consent-wall navigation, fill ladder with DOM readback.
  All page operations (scrape/fill/submit) are driver-agnostic functions in
  `src/main/driver.ts` — every driver gets them, which is what keeps any
  implementation closed-vocabulary-safe.

## Phase 2 seam: browser-use (optional driver)

Per docs/design-proposals.md (builder-check Q1 resolution, owner directive):
browser-use (https://github.com/browser-use/browser-use, Python) slots in
HERE as an OPTIONAL driver implementing `Driver`. Constraints are hard:

- **Restricted mode only — NO LLM loop.** browser-use's autonomous agent
  loop would violate the immutable closed vocabulary
  (docs/control-plane-safety-design.md). Custom-action/restricted mode only;
  the closed vocabulary is immutable.
- Its own Playwright-managed browser is incompatible with the real-Chrome
  fingerprint design; use `connect_over_cdp` for attach if ever needed.
- The CDP-attach TS driver remains PRIMARY; canary/bot-detection checks
  happen before switching per-ATS behavior over.
