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

### Registry + selection (implemented, Phase 2)

- `src/main/driver.ts` holds the **driver registry** (closed ids:
  `cdp`, `browser-use`) and **selection**: `JOBBY_APPLY_DRIVER` env var or
  `jobly.env` (default `cdp`; unknown id → warn + cdp).
- **Capability probe** at selection time: browser-use is probed for the
  Python sidecar / restricted-mode / `connect_over_cdp` (see
  `probeDriver` in driver.ts and `BrowserUseProbe` in
  `browser-use-driver.ts`). Probe failure logs the gap and falls back to
  the CDP driver — an absent optional driver never kills an apply run.
- `src/main/drivers/browser-use-driver.ts` is the TS half of the bridge: it
  spawns the bundled PyInstaller sidecar
  (`browser-use-sidecar/` → `dist/browser-use-sidecar/`), multiplexes
  JSON-lines ops over stdio, and restarts the sidecar after a crash. The
  sidecar is a dumb executor that REFUSES ops outside the documented table
  (closed vocabulary enforced at both ends of the pipe); the PR-F DOM
  readback ladder stays on the TS side.
- Probe: `probeDriver` health-pings the sidecar binary; a missing/unresponsive
  bundle reports unavailable (with the exact gap) and selection falls back to
  CDP. Building the bundle requires a Python env — `browser-use-sidecar/build-sidecar.py`.
