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
// This file is the TS half of the bridge: it spawns the bundled PyInstaller
// sidecar (browser-use-sidecar/, built to dist/browser-use-sidecar/) and
// multiplexes JSON-lines requests over its stdio. The sidecar is a DUMB
// executor — it refuses any op outside the documented table — so the
// closed vocabulary is enforced at both ends of the pipe. All page
// operations (scrapeFields/fillOne/clickSubmit/… with the PR-F readback
// ladder) live on the DriverPage surface in src/main/driver.ts, shared with
// the CDP driver, and every fill value comes from jobly's engine — never
// from an LLM.

import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { Driver, DriverLocator, DriverPage } from '../driver';

/** Where the PyInstaller sidecar bundle lives (owner-approved layout:
 * dist/browser-use-sidecar/). Env override for tests/dev.
 * Packaging decision (owner, 2026-12-26): the exe SHIPS via electron-builder
 * extraResources at <resources>/browser-use-sidecar/ — a packaged build must
 * never silently degrade to CDP just because cwd points somewhere else. */
export function sidecarPath(): string {
  const override = process.env.JOBBY_BROWSER_USE_SIDECAR?.trim();
  if (override) return override;
  const exe = 'browser-use-sidecar.exe';
  // Packaged builds: extraResources lands the bundle next to the app's
  // resources. resourcesPath exists inside Electron (dev or packaged);
  // plain node (tests) skips this rung.
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packaged = path.join(resourcesPath, 'browser-use-sidecar', exe);
    if (fs.existsSync(packaged)) return packaged;
  }
  // Dev: the locally built bundle (browser-use-sidecar/build-sidecar.py).
  return path.join(process.cwd(), 'dist', 'browser-use-sidecar', exe);
}

/** How to launch a given sidecar artifact: the PyInstaller .exe runs
 * directly; a .js mock runs under the current Node; a .py under python. */
export function sidecarLaunch(cmdPath: string): { cmd: string; args: string[] } {
  const cmdOverride = process.env.JOBBY_BROWSER_USE_SIDECAR_CMD?.trim();
  if (cmdOverride) {
    const argOverride = process.env.JOBBY_BROWSER_USE_SIDECAR_ARGS?.trim();
    return { cmd: cmdOverride, args: argOverride ? argOverride.split(' ') : [] };
  }
  const ext = path.extname(cmdPath).toLowerCase();
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') {
    return { cmd: process.execPath, args: [cmdPath] };
  }
  if (ext === '.py') return { cmd: 'python', args: [cmdPath] };
  return { cmd: cmdPath, args: [] };
}

interface SidecarRequest {
  id: number;
  op: string;
  args?: Record<string, unknown>;
}

interface SidecarResponse {
  id?: number;
  url?: string;
  result?: unknown;
  error?: string;
}

/** One live sidecar page: sends closed-vocabulary ops over stdio JSON-lines. */
class BrowserUseSidecarPage implements DriverPage {
  constructor(
    private readonly request: (op: string, args?: Record<string, unknown>) => Promise<unknown>,
    private readonly pageId: number,
    private readonly urlFn: () => string,
    private readonly closedFn: () => boolean,
    /** r18 re-drive (#434): the sidecar generation this page was born in.
     * A sidecar restart re-hands-out pageIds, so a pre-restart handle must
     * report itself closed and refuse ops — it would otherwise silently
     * reach a DIFFERENT page, which is exactly the submit re-drive context
     * loss measured live. */
    private readonly generationFn: () => number,
    private readonly generation: number,
    /** This page's OWN url — per page, never the driver-global last-seen. */
    private ownUrl: string
  ) {}

  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown> {
    return this.request('navigate', {
      pageId: this.pageId,
      url,
      waitUntil: opts?.waitUntil,
      timeout: opts?.timeout
    }).then((r) => {
      // Attribute the navigate result to THIS page (per-page url truth).
      const u = (r as { url?: unknown })?.url;
      if (typeof u === 'string') this.ownUrl = u;
      return r;
    });
  }
  url(): string {
    return this.ownUrl || this.urlFn();
  }
  isClosed(): boolean {
    // Closed when the driver died OR the sidecar was restarted since this
    // handle was created (its pageId no longer means what it meant).
    return this.closedFn() || this.generationFn() !== this.generation;
  }
  close(): Promise<unknown> {
    return this.request('closePage', { pageId: this.pageId });
  }
  evaluate<R = unknown>(fn: unknown, arg?: unknown): Promise<R> {
    // DriverPage.evaluate receives function sources / self-contained script
    // strings from jobly's deterministic engine (scrapeFields, consent-wall,
    // readback). Sent verbatim; nothing here invents a script.
    return this.request('evaluate', {
      pageId: this.pageId,
      script: typeof fn === 'string' ? fn : String(fn),
      arg
    }) as Promise<R>;
  }
  frames(): DriverPage[] {
    // The sidecar's frame ops are reserved; frame-aware ops run through
    // evaluate over the main frame. Empty until a design decision extends
    // the protocol.
    return [];
  }
  waitForLoadState(state: string, opts?: { timeout?: number }): Promise<unknown> {
    return this.request('waitForLoadState', {
      pageId: this.pageId,
      state,
      timeout: opts?.timeout
    });
  }
  waitForTimeout(ms: number): Promise<unknown> {
    return this.request('waitForTimeout', { pageId: this.pageId, ms });
  }
  screenshot(opts?: { type?: 'png' | 'jpeg' }): Promise<Buffer> {
    return this.request('screenshot', { pageId: this.pageId, type: opts?.type }).then((r) =>
      Buffer.from(String((r as { data?: string }).data ?? ''), 'base64')
    );
  }
  locator(selector: string): DriverLocator {
    const self = this;
    // A lazy proxy locator: every call resolves its locatorId on first use.
    let idPromise: Promise<number> | null = null;
    const ensureId = (): Promise<number> => {
      idPromise ??= self
        .request('locator', { pageId: self.pageId, selector })
        .then((r) => (r as { locatorId: number }).locatorId);
      return idPromise;
    };
    const rpc = (op: string, args: Record<string, unknown> = {}) =>
      ensureId().then((locatorId) => self.request(op, { locatorId, ...args }));
    const derive = (op: string, args: Record<string, unknown> = {}): DriverLocator =>
      BrowserUseSidecarPage.derivedLocator(rpc, op, args);
    return {
      count: () => rpc('locatorCount') as Promise<number>,
      first: () => derive('locatorFirst'),
      locator: (sel: string) => derive('locatorLocator', { selector: sel }),
      nth: (index: number) => derive('locatorNth', { index }),
      click: (opts2?: { timeout?: number }) => rpc('locatorClick', { timeout: opts2?.timeout }),
      fill: (value: string) => rpc('locatorFill', { value }),
      press: (key: string) => rpc('locatorPress', { key }),
      pressSequentially: (value: string, opts?: { delay?: number }) =>
        rpc('locatorPressSequentially', { value, delay: opts?.delay }),
      selectOption: (value: string) => rpc('locatorSelectOption', { value }),
      setInputFiles: (files: string | string[]) =>
        rpc('locatorSetInputFiles', { files }),
      getAttribute: (name: string) => rpc('locatorGetAttribute', { name }) as Promise<string | null>,
      allTextContents: () => rpc('locatorAllTextContents') as Promise<string[]>,
      evaluate: (fn: unknown, arg?: unknown) =>
        rpc('locatorEvaluate', {
          script: typeof fn === 'string' ? fn : String(fn),
          arg
        }),
      evaluateAll: (fn: unknown, arg?: unknown) =>
        rpc('locatorEvaluateAll', {
          script: typeof fn === 'string' ? fn : String(fn),
          arg
        })
    };
  }

  /** A derived locator (first/nth/nested): same lazy pattern over the parent's rpc. */
  private static derivedLocator(
    parentRpc: (op: string, args?: Record<string, unknown>) => Promise<unknown>,
    op: string,
    args: Record<string, unknown>
  ): DriverLocator {
    let idPromise: Promise<number> | null = null;
    const ensureId = (): Promise<number> => {
      idPromise ??= parentRpc(op, args).then((r) => (r as { locatorId: number }).locatorId);
      return idPromise;
    };
    const rpc = (op2: string, a: Record<string, unknown> = {}) =>
      ensureId().then((locatorId) => parentRpc(op2, { locatorId, ...a }));
    const derive = (op2: string, a: Record<string, unknown> = {}): DriverLocator =>
      BrowserUseSidecarPage.derivedLocator(rpc, op2, a);
    return {
      count: () => rpc('locatorCount') as Promise<number>,
      first: () => derive('locatorFirst'),
      locator: (sel: string) => derive('locatorLocator', { selector: sel }),
      nth: (index: number) => derive('locatorNth', { index }),
      click: (opts2?: { timeout?: number }) => rpc('locatorClick', { timeout: opts2?.timeout }),
      fill: (value: string) => rpc('locatorFill', { value }),
      press: (key: string) => rpc('locatorPress', { key }),
      pressSequentially: (value: string, opts?: { delay?: number }) =>
        rpc('locatorPressSequentially', { value, delay: opts?.delay }),
      selectOption: (value: string) => rpc('locatorSelectOption', { value }),
      setInputFiles: (files: string | string[]) => rpc('locatorSetInputFiles', { files }),
      getAttribute: (name: string) => rpc('locatorGetAttribute', { name }) as Promise<string | null>,
      allTextContents: () => rpc('locatorAllTextContents') as Promise<string[]>,
      evaluate: (fn: unknown, arg?: unknown) =>
        rpc('locatorEvaluate', { script: typeof fn === 'string' ? fn : String(fn), arg }),
      evaluateAll: (fn: unknown, arg?: unknown) =>
        rpc('locatorEvaluateAll', { script: typeof fn === 'string' ? fn : String(fn), arg })
    };
  }
}

/**
 * The browser-use Driver: spawns the bundled sidecar lazily and multiplexes
 * JSON-lines requests over its stdio. NO LLM loop exists on this path — the
 * sidecar only executes the closed-vocabulary ops jobly sends it, and the
 * sidecar itself refuses anything outside that table.
 */
class BrowserUseDriver implements Driver {
  private child: ChildProcess | null = null;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private currentUrl = '';
  private dead = false;
  private pageIds = new Set<number>();
  /** r18 re-drive (#434): bumped on every sidecar spawn so pre-restart page
   * handles can detect they no longer own a live page. */
  private generation = 0;
  /** Test seam: the raw op channel (the crash-restart test uses it). */
  readonly requestForTest = (op: string, args?: Record<string, unknown>): Promise<unknown> =>
    this.request(op, args);

  private async ensureSidecar(): Promise<void> {
    if (this.child && !this.dead) return;
    // Restart path (sidecar crash): in-flight requests were already
    // rejected; a fresh process serves the next op. Pages from the dead
    // process are gone — drop their ids so open() hands out fresh ones.
    this.pageIds.clear();
    // r18 re-drive (#434): every spawn bumps the generation — pre-restart
    // page handles report isClosed() and refuse ops (their pageIds would
    // otherwise be re-handed-out and silently point at a different page).
    this.generation++;
    const exe = sidecarPath();
    if (!fs.existsSync(exe)) {
      throw new Error(
        'browser-use sidecar not found — expected the PyInstaller bundle at ' +
          `${exe} (run browser-use-sidecar/build-sidecar.py to produce dist/browser-use-sidecar/)`
      );
    }
    const { cmd, args } = sidecarLaunch(exe);
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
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
      let msg: SidecarResponse;
      try {
        msg = JSON.parse(line) as SidecarResponse;
      } catch {
        return; // non-JSON line (banner/log noise) — ignore
      }
      if (typeof msg.url === 'string') this.currentUrl = msg.url;
      // The protocol also carries the url inside a result payload
      // (e.g. navigate returns { url }) — honor both shapes.
      else if (
        typeof msg.id === 'number' &&
        msg.result &&
        typeof (msg.result as { url?: unknown }).url === 'string'
      ) {
        this.currentUrl = (msg.result as { url: string }).url;
      }
      const id = msg.id;
      if (typeof id !== 'number') return;
      const p = this.pending.get(id);
      if (!p) return;
      this.pending.delete(id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    });
    this.child = child;
    this.dead = false;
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
    const { pageId } = (await this.request('open')) as { pageId: number };
    this.pageIds.add(pageId);
    // r18 re-drive (#434): pin this handle to the sidecar generation it was
    // born in. The guarded wrapper refuses ops from a stale handle — a
    // restart re-hands-out pageIds, so an unguarded op would silently reach
    // a DIFFERENT page (the submit re-drive context loss measured live).
    const gen = this.generation;
    const guarded = (op: string, args?: Record<string, unknown>): Promise<unknown> => {
      if (this.generation !== gen) {
        return Promise.reject(
          new Error('page handle is from a previous sidecar generation — re-open the page')
        );
      }
      return this.request(op, args);
    };
    return new BrowserUseSidecarPage(
      guarded,
      pageId,
      () => this.currentUrl,
      () => this.dead,
      () => this.generation,
      gen,
      'about:blank'
    );
  }

  async close(): Promise<void> {
    if (this.child) {
      try {
        this.child.stdin!.write(JSON.stringify({ id: 0, op: 'shutdown' }) + '\n');
      } catch { /* dead already */ }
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

export interface SidecarProbeOptions {
  cmd: string;
  args?: string[];
  timeoutMs?: number;
}

/**
 * Health probe: does the sidecar binary exist AND answer a `health` ping?
 * Used by the driver-selection probe (src/main/driver.ts) so availability is
 * reported honestly and selection falls back to CDP cleanly when not.
 */
export async function probeSidecar(
  opts: SidecarProbeOptions
): Promise<{ available: boolean; version?: string; reason?: string }> {
  if (!fs.existsSync(opts.cmd)) {
    return {
      available: false,
      reason: `sidecar binary not found (looked at ${opts.cmd}) — build it with browser-use-sidecar/build-sidecar.py`
    };
  }
  // 30s default: the one-file PyInstaller exe UNPACKS on first launch (~12s
  // observed on this machine) before it can answer the health ping — a short
  // window made selection silently fall back to CDP on every cold start.
  const timeoutMs = opts.timeoutMs ?? 30_000;
  return await new Promise((resolve) => {
    let settled = false;
    const done = (r: { available: boolean; version?: string; reason?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      resolve(r);
    };
    const timer = setTimeout(
      () => done({ available: false, reason: `sidecar health ping timed out after ${timeoutMs}ms — no response` }),
      timeoutMs
    );
    let child: ChildProcess;
    try {
      child = spawn(opts.cmd, opts.args ?? [], { stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (err) {
      done({ available: false, reason: `sidecar spawn failed: ${String((err as Error).message ?? err)}` });
      return;
    }
    const rl = readline.createInterface({ input: child.stdout! });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line) as { id?: number; result?: { version?: string } };
        if (typeof msg.id === 'number' && msg.result) {
          done({ available: true, version: msg.result.version });
        }
      } catch { /* noise */ }
    });
    child.on('error', (err) =>
      done({ available: false, reason: `sidecar not runnable: ${err.message}` })
    );
    child.on('exit', () =>
      done({ available: false, reason: 'sidecar exited before answering the health ping' })
    );
    child.stdin!.write(JSON.stringify({ id: 1, op: 'health' }) + '\n');
  });
}

/**
 * The selection-time probe: is the bundled sidecar usable AT ALL? Reports
 * exactly what is missing when it is not.
 */
export async function probeBrowserUseDriver(): Promise<{
  available: boolean;
  reason?: string;
}> {
  const exe = sidecarPath();
  const launch = sidecarLaunch(exe);
  const r = await probeSidecar({ cmd: launch.cmd, args: launch.args });
  return r.available ? { available: true } : { available: false, reason: r.reason };
}
