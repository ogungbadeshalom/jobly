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
// What this file is TODAY (owner decision APPROVED 2026-12-21 — the Python
// sidecar ships): a stdio/IPC adapter over the bundled PyInstaller sidecar.
// The sidecar binary is expected at dist/browser-use-sidecar/ (PyInstaller
// one-file/folder build); it is spawned lazily on the first newPage() so a
// bare construction (selection, probes, tests) never touches the filesystem.
// When the sidecar binary is absent, construction still succeeds and the
// FIRST page open fails with the explicit gap — createDriver's probe
// (src/main/driver.ts) is what steers selection away from this driver when
// the sidecar is not installed.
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

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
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
 * Where the PyInstaller sidecar bundle lives (owner-approved layout:
 * dist/browser-use-sidecar/). Resolved relative to the app's compiled
 * location, with an env override for tests/dev.
 */
export function sidecarPath(): string {
  const override = process.env.JOBBY_BROWSER_USE_SIDECAR?.trim();
  if (override) return override;
  return path.join(process.cwd(), 'dist', 'browser-use-sidecar', 'browser-use-sidecar.exe');
}

/**
 * Wire protocol: JSON-lines over the sidecar's stdio. Every request is a
 * closed-vocabulary action (navigate / extract / fill / submit — the SAME
 * operations the CDP driver performs over DriverPage, executed verbatim by
 * the sidecar, never re-decided by an LLM). The TS side owns ALL decisions.
 */
interface SidecarRequest {
  id: number;
  op: string;
  args?: Record<string, unknown>;
}

/** One live sidecar page: sends closed-vocabulary ops over stdio JSON-lines. */
class BrowserUseSidecarPage implements DriverPage {
  constructor(
    private readonly request: (op: string, args?: Record<string, unknown>) => Promise<unknown>,
    private readonly urlFn: () => string,
    private readonly closedFn: () => boolean,
    private readonly onClose: () => void
  ) {}

  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown> {
    return this.request('navigate', { url, ...opts });
  }
  url(): string {
    return this.urlFn();
  }
  isClosed(): boolean {
    return this.closedFn();
  }
  async close(): Promise<void> {
    this.onClose();
  }
  evaluate<R = unknown>(fn: unknown, arg?: unknown): Promise<R> {
    return this.request('evaluate', { script: String(fn), arg }) as Promise<R>;
  }
  locator(): never {
    throw new Error(
      'browser-use sidecar: locator() is not part of the closed-vocabulary IPC — ' +
        'use the sidecar extract/fill ops'
    );
  }
  waitForLoadState(state: string, opts?: { timeout?: number }): Promise<unknown> {
    return this.request('waitForLoadState', { state, ...opts });
  }
  waitForTimeout(ms: number): Promise<unknown> {
    return this.request('waitForTimeout', { ms });
  }
  screenshot(opts?: { type?: 'png' | 'jpeg' }): Promise<Buffer> {
    return this.request('screenshot', opts).then((r) => {
      const data = (r as { data?: unknown }).data;
      return Buffer.isBuffer(data)
        ? data
        : Buffer.from(String(data ?? ''), 'base64');
    });
  }
}

/**
 * The browser-use Driver: spawns the bundled sidecar lazily and multiplexes
 * JSON-lines requests over its stdio. NO LLM loop exists on this path — the
 * sidecar only executes the closed-vocabulary ops jobly sends it.
 */
class BrowserUseDriver implements Driver {
  private child: import('node:child_process').ChildProcess | null = null;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private currentUrl = '';
  private dead = false;

  private async ensureSidecar(): Promise<void> {
    if (this.child && !this.dead) return;
    const exe = sidecarPath();
    if (!fs.existsSync(exe)) {
      throw new Error(
        'browser-use sidecar not installed — expected the PyInstaller bundle at ' +
          `${exe} (run the sidecar build to produce dist/browser-use-sidecar/)`
      );
    }
    const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.on('error', (err) => {
      this.dead = true;
      this.rejectAll(new Error(`browser-use sidecar crashed: ${err.message}`));
    });
    child.on('exit', () => {
      this.dead = true;
      this.rejectAll(new Error('browser-use sidecar exited unexpectedly'));
    });
    const rl = readline.createInterface({ input: child.stdout! });
    rl.on('line', (line) => {
      let msg: { id?: number; url?: string; result?: unknown; error?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        return; // non-JSON line (banner/log noise) — ignore
      }
      if (typeof msg.url === 'string') this.currentUrl = msg.url;
      const id = msg.id;
      if (typeof id !== 'number') return;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    this.child = child;
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) p.reject(err);
    this.pending.clear();
  }

  private async request(op: string, args?: Record<string, unknown>): Promise<unknown> {
    await this.ensureSidecar();
    const child = this.child!;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try {
        child.stdin!.write(JSON.stringify({ id, op, args } satisfies SidecarRequest) + '\n');
      } catch (err) {
        this.pending.delete(id);
        reject(new Error(`browser-use sidecar write failed: ${String((err as Error).message ?? err)}`));
      }
    });
  }

  async newPage(): Promise<DriverPage> {
    await this.ensureSidecar();
    return new BrowserUseSidecarPage(
      (op, args) => this.request(op, args),
      () => this.currentUrl,
      () => this.dead,
      () => {
        /* single sidecar browser — closing a page is a sidecar-level op */
      }
    );
  }

  async close(): Promise<void> {
    if (this.child) {
      try { this.child.kill(); } catch { /* already dead */ }
      this.child = null;
    }
    this.dead = true;
    this.rejectAll(new Error('browser-use driver closed'));
  }
}

/**
 * Create the browser-use driver (owner decision APPROVED 2026-12-21: the
 * Python sidecar IS bundled going forward). Construction is cheap and never
 * touches the filesystem — the sidecar process spawns lazily on the first
 * newPage(), and a missing bundle fails THERE with the explicit gap, while
 * createDriver's probe (src/main/driver.ts) steers selection before that.
 */
export function createBrowserUseDriver(): Driver {
  return new BrowserUseDriver();
}

/**
 * Reserved: the sidecar-backed DriverPage. Shown as the target shape so the
 * sidecar work has a contract to implement — navigate/extract/fill/submit
 * are jobly's closed-vocabulary actions executed 1:1 by the sidecar.
 */
export type BrowserUseDriverPage = DriverPage;
