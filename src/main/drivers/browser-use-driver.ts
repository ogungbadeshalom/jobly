// C-Hybrid Phase 2 — browser-use OPTIONAL driver (RESTRICTED MODE).
//
// ┌──────────────────────────────────────────────────────────────────────────┐
// │ HARD CONSTRAINT (owner directive, immutable): browser-use drives the     │
// │ browser, but EVERY action is supplied by jobly's deterministic engine.   │
// │ browser-use's autonomous LLM agent loop — the thing that invents values  │
// │ to type — is NEVER invoked here. The closed vocabulary                   │
// │ (docs/control-plane-safety-design.md) is immutable. Restricted mode /    │
// │ custom-action mode only.                                                 │
// └──────────────────────────────────────────────────────────────────────────┘
//
// What this file is TODAY: a thin adapter skeleton + capability probe seam.
// browser-use is a Python library; no Python sidecar is bundled in this PR
// (that is a separate owner decision). The seam is wired end-to-end so that
// when the sidecar decision lands, the driver is the only file that changes.
//
// What browser-use must expose for this to become functional (the probe in
// src/main/driver.ts reports the gap until then):
//  1. A no-LLM programmatic mode: its browser-control primitives
//     (navigate / DOM extraction / execute custom actions) reachable WITHOUT
//     constructing its autonomous agent loop (no LLM call in the path at all).
//  2. `connect_over_cdp` attach to jobly's REAL Chrome (its own
//     Playwright-managed browser is incompatible with the real-Chrome
//     fingerprint design).
//  3. A local IPC surface jobly (TS) can call: a Python sidecar exposing
//     navigate/extract/fill/submit — the SAME closed-vocabulary actions the
//     CDP driver performs via DriverPage — executed verbatim by the sidecar,
//     never re-decided by an LLM.
//
// All page operations (scrapeFields/fillOne/clickSubmit/…) live on the
// DriverPage surface in src/main/driver.ts — shared with the CDP driver,
// which is exactly what keeps this driver closed-vocabulary-safe: fills come
// from jobly's engine, never from browser-use's brain.

import type { Driver, DriverPage } from '../driver';

/**
 * Capability probe result for the browser-use sidecar. Kept here (not just
 * in driver.ts) so the driver and its probe evolve together.
 */
export interface BrowserUseProbe {
  installed: boolean;
  restrictedModePossible: boolean;
  connectOverCdpPossible: boolean;
  reason?: string;
}

/**
 * Create the browser-use driver. TODAY this throws: without the Python
 * sidecar there is nothing to attach to, and createDriver's probe
 * (src/main/driver.ts) never reaches this factory while the sidecar is
 * absent — the probe reports unavailable and jobly falls back to the
 * PRIMARY CDP driver. When the sidecar ships, this constructor attaches to
 * the real Chrome over CDP and hands out DriverPages backed by the sidecar.
 */
export function createBrowserUseDriver(): Driver {
  throw new Error(
    'browser-use driver: Python sidecar not bundled (owner decision pending) — ' +
      'the capability probe should have fallen back to the CDP driver before this point'
  );
}

/**
 * Reserved: the sidecar-backed DriverPage. Shown as the target shape so the
 * sidecar work has a contract to implement — navigate/extract/fill/submit
 * are jobly's closed-vocabulary actions executed 1:1 by the sidecar.
 */
export type BrowserUseDriverPage = DriverPage;
