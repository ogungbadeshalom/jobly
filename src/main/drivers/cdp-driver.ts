// C-Hybrid Phase 1 (docs/design-proposals.md, builder-check Q1 resolution):
// the CDP-attach driver — the PRIMARY Driver implementation. Extracted from
// apply-agent.ts as a pure REFACTOR (zero behavior change): we spawn the
// user's real Chrome (Edge fallback) with a minimal flag set and attach over
// CDP — see tests/apply-cdp.test.ts for the pinned contract (connectOverCDP
// used, Playwright-owned profile launches never, spawn with minimal flags).
//
// This file also keeps the launch mechanics modules (spawn-and-connect,
// launchForProfile, session persistence) that apply-agent re-exports so its
// public surface (and every suite importing from it) stays intact.
//
// browser-use slots in BEHIND this interface as an OPTIONAL Phase-2 driver:
// restricted mode, NO LLM loop — closed vocabulary is immutable. See
// drivers/README.md and docs/control-plane-safety-design.md.
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Driver, DriverPage } from '../driver';
import {
  buildCdpLaunchArgs,
  findBrowserExecutable,
  browserLabelFor,
  copyProfileSnapshot,
  waitForCdpEndpoint,
  isExistingSessionFailure,
  cdpLaunchFallbackDir,
  pickFreePort
} from '../apply-agent';
import { readSession, clearSession, isSessionFresh, writeSession } from '../profile-session';
import { ProfileRegistry, DEFAULT_PROFILE_ID, ProfileRecord } from '../profile-registry';

/** Default Chrome user-data dir to snapshot (per-user profile). */
export function defaultChromeProfileSourceDir(): string {
  return path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\User Data');
}

/** Persist the current CDP session for a later reattach (Phase 3). */
export function persistSessionForProfile(
  sessionRoot: string,
  profileId: string,
  endpoint: string,
  targetIds: string[]
): void {
  const port = Number(endpoint.match(/:(\d+)$/)?.[1] ?? 0);
  if (!port || targetIds.length === 0) return;
  writeSession(sessionRoot, { profileId, port, targetIds, at: new Date().toISOString() });
}

/**
 * Adapter: a Playwright Page satisfies DriverPage structurally — we hand the
 * agent the page typed as DriverPage so it can never reach past the interface.
 * The operations it needs (scrapeFields/fillOne/clickSubmit/…) live on the
 * DriverPage surface in src/main/driver.ts.
 */
function asDriverPage(page: Page): DriverPage {
  return page as unknown as DriverPage;
}

/** frames() may be absent on some doubles — production Pages always have it. */
export function pageFrames(page: DriverPage): DriverPage[] {
  return typeof page.frames === 'function' ? page.frames() : [];
}

export interface CdpDriverOptions {
  /** Chrome profile dir to snapshot into the spawned browser's user-data-dir. */
  chromeProfileSourceDir?: string;
  /** Per-launch read of the "Show apply browser window" preference. */
  showBrowserPref?: () => boolean;
  /** Test seam: launch the browser and return the connected context. */
  launchContext?: (profileDir: string) => Promise<BrowserContext>;
  /** Issue #153: named-profile registry (persistent dir + session reattach). */
  profileRegistry?: ProfileRegistry;
  /** Profile id for THIS run. Default 'default'. */
  joblyProfile?: () => string;
}

/**
 * The B1 CDP-attach Driver. Behavior byte-for-byte identical to the
 * apply-agent launcher it was extracted from:
 *  - find an installed browser, snapshot the user's Chrome profile into the
 *    user-data-dir, spawn with minimal flags, wait for the debug socket,
 *    connectOverCDP;
 *  - profile-snapshot failure → fresh dir; spawn failure ("existing browser
 *    session") → ONE retry with a fresh jobly-dedicated dir;
 *  - named profiles go through launchForProfile (ProfileInUseError surfaced,
 *    never a silent swap);
 *  - a dead cached context is relaunched once (the AGENT gates that relaunch
 *    through the PR-B relaunch-allowed check — the driver just reports).
 */
export class CdpDriver implements Driver {
  private opts: CdpDriverOptions;
  private context: BrowserContext | null = null;
  private spawnedBrowser: { kill: () => void } | null = null;
  /** Issue #366: OS pid of the browser we spawned (teardown tree-kill seam). */
  private lastSpawnedPid: number | undefined = undefined;
  /** Set when the cached context died (Chrome killed / crashed). */
  contextDestroyed = false;

  constructor(opts: CdpDriverOptions = {}) {
    this.opts = opts;
  }

  /** Phase 2: the registry constructs the driver before the agent applies
   * its CDP options — merge them in (later calls win per key). */
  setOptions(opts: CdpDriverOptions): void {
    this.opts = { ...this.opts, ...opts };
  }

  /** Hand out the connected context (the agent's cached-context path uses
   * this through the launcher seam; newPage is the interface path). */
  async connect(profileDir: string): Promise<BrowserContext> {
    if (this.opts.launchContext) {
      this.context = await this.opts.launchContext(profileDir);
      return this.context;
    }
    // Issue #153: a named profile (registry wired + id != default) launches
    // through launchForProfile — persistent dir, session reattach, and a
    // ProfileInUseError surfaced to the UI instead of a silent swap.
    const requested = this.opts.joblyProfile?.() ?? DEFAULT_PROFILE_ID;
    if (this.opts.profileRegistry && requested !== DEFAULT_PROFILE_ID) {
      const result = await launchForProfile({
        registry: this.opts.profileRegistry,
        profileId: requested,
        showBrowser: this.opts.showBrowserPref ? this.opts.showBrowserPref() : true,
        sessionRoot: profileDir
      });
      this.context = result.context;
      this.spawnedBrowser = result.child;
      this.lastSpawnedPid = result.childPid;
      // Phase 3: persist the session so a NEXT run for the same profile can
      // reattach instead of spawning cold. Only for cold spawns — a
      // reattached session is already persisted.
      if (!result.reattached) {
        try {
          const list = await fetch(`${result.endpoint}/json/list`, {
            signal: AbortSignal.timeout(1500)
          });
          const targets = list.ok
            ? ((await list.json()) as Array<{ type?: string; id?: string }>)
                .filter((t) => t.type === 'page' && t.id)
                .map((t) => t.id as string)
            : [];
          persistSessionForProfile(profileDir, requested, result.endpoint, targets);
        } catch {
          // session persistence is best-effort; the next run just spawns cold
        }
      }
      return this.context;
    }
    this.context = await this.launchOverCdp(profileDir);
    return this.context;
  }

  /** Expose the spawned child handle for the shell's kill-order teardown. */
  get spawned(): { kill: () => void } | null {
    return this.spawnedBrowser;
  }

  /** Issue #366: the OS pid of the browser we spawned (undefined for a
   * reattached session — we did not spawn it, we must not tree-kill it). */
  spawnedPid(): number | undefined {
    return this.lastSpawnedPid;
  }

  async newPage(): Promise<DriverPage> {
    if (!this.context) throw new Error('cdp driver not connected — call connect() first');
    return asDriverPage(await this.context.newPage());
  }

  /** Issue #551: all open pages, oldest first (popup adoption). */
  async pages(): Promise<DriverPage[]> {
    if (!this.context) return [];
    const raw = (this.context as unknown as { pages?: () => unknown[] }).pages?.() ?? [];
    return (await Promise.resolve(raw)).map((p) => asDriverPage(p as never));
  }

  async close(): Promise<void> {
    if (this.context) await this.context.close().catch(() => {});
    this.context = null;
    this.contextDestroyed = false;
    // The spawned browser is ours: shutting the driver down shuts it down too.
    if (this.spawnedBrowser) {
      try { this.spawnedBrowser.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
    }
    this.lastSpawnedPid = undefined;
  }

  /**
   * The B1 CDP-attach launcher: snapshot + spawn + wait + connectOverCDP.
   * A profile-snapshot failure falls back to a fresh dir; a Chrome spawn
   * failure retries with Edge-compatible handling via the existing-session
   * fallback.
   */
  private async launchOverCdp(userDataDir: string): Promise<BrowserContext> {
    try {
      return await this.spawnAndConnect(userDataDir, true);
    } catch (err) {
      // B1: profile lock — the user's own Chrome (or a stale instance) is
      // holding the snapshot dir. Retry ONCE with a fresh jobly-dedicated dir
      // instead of failing every launch while Chrome is open.
      const message = String((err as Error).message ?? err);
      if (isExistingSessionFailure(message)) {
        console.error(
          '[apply-agent] user-data-dir appears locked — retrying with a fresh dir:',
          message
        );
        return await this.spawnAndConnect(cdpLaunchFallbackDir(userDataDir), false);
      }
      throw err;
    }
  }

  /**
   * One spawn attempt: snapshot (optional), spawn the browser with minimal
   * flags, wait for the debug socket, connectOverCDP. `snapshot` is false on
   * the B1 retry — a locked dir means the copy itself may be poisoned.
   */
  private async spawnAndConnect(userDataDir: string, snapshot: boolean): Promise<BrowserContext> {
    const exe = findBrowserExecutable();
    if (!exe) {
      throw new Error(
        'no browser available — install Chrome or Edge so the apply agent can attach to it'
      );
    }
    const label = browserLabelFor(exe);
    // Snapshot the user's real profile (logins/preferences ride along). On
    // failure use the configured dir as-is (fresh/agent-owned).
    if (
      snapshot &&
      !copyProfileSnapshot(
        this.opts.chromeProfileSourceDir ?? defaultChromeProfileSourceDir(),
        userDataDir
      )
    ) {
      console.error('[apply-agent] profile snapshot failed — using a fresh user-data-dir');
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    const port = await pickFreePort();
    const endpoint = `http://127.0.0.1:${port}`;
    // Issue #150: read the visibility preference per launch, not at startup.
    const showBrowser = this.opts.showBrowserPref ? this.opts.showBrowserPref() : true;
    const child = spawn(exe, buildCdpLaunchArgs(port, userDataDir, { showBrowser }), {
      stdio: 'ignore',
      detached: false
    });
    this.spawnedBrowser = child;
    this.lastSpawnedPid = child.pid;
    child.on('error', (err) => console.error('[apply-agent] browser spawn error:', err.message));
    const up = await waitForCdpEndpoint(endpoint);
    if (!up) {
      try { child.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
      throw new Error(`the ${label} debug endpoint did not open at ${endpoint}`);
    }
    try {
      // connectOverCDP hands back a Browser; the default context (the one
      // backed by --user-data-dir) is its only pre-existing context.
      const browser = await chromium.connectOverCDP(endpoint);
      const context =
        browser.contexts()[0] ?? (await browser.newContext({ viewport: null }));
      return context;
    } catch (err) {
      try { child.kill(); } catch { /* already dead */ }
      this.spawnedBrowser = null;
      throw err;
    }
  }
}

/** Convenience factory for the shell/agent default path. */
export function createCdpDriver(opts: CdpDriverOptions = {}): CdpDriver {
  return new CdpDriver(opts);
}

// ─── launchForProfile + session persistence (extracted verbatim) ────────────
// These are the shared spawn mechanics both the default single-profile path
// and named profiles use (issue #153 Phase 2). apply-agent re-exports them.

/** Ask the endpoint's /json/list for live page target ids (reattach probe). */
export async function listLiveTargets(endpoint: string): Promise<string[]> {
  try {
    const res = await fetch(`${endpoint.replace(/\/+$/, '')}/json/list`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return [];
    const list = (await res.json()) as Array<{ type?: string; id?: string }>;
    return list.filter((t) => t.type === 'page' && t.id).map((t) => t.id as string);
  } catch {
    return [];
  }
}

export interface LaunchForProfileResult {
  endpoint: string;
  context: BrowserContext;
  child: { kill: () => void };
  /** OS pid of the spawned browser (undefined on a reattach — not ours). */
  childPid?: number;
  /** True when the session was reattached instead of a cold spawn. */
  reattached: boolean;
}

export async function launchForProfile(opts: {
  registry: ProfileRegistry;
  profileId: string;
  showBrowser: boolean;
  /** chrome-profile root — session.json lives here. */
  sessionRoot: string;
  findExe?: typeof findBrowserExecutable;
  pickPort?: typeof pickFreePort;
  waitEndpoint?: typeof waitForCdpEndpoint;
  connect?: (endpoint: string) => Promise<BrowserContext>;
  /** Test seam: enumerate live page targets on an endpoint (reattach probe). */
  listTargets?: (endpoint: string) => Promise<string[]>;
  /** Test seam: spawn the browser; returns a killable handle (pid optional —
   * the production ChildProcess carries one, #366 teardown tree-kill uses it). */
  spawnBrowser?: (
    exe: string,
    args: string[]
  ) => { kill: () => void; on: (ev: string, cb: (err?: Error) => void) => void; pid?: number };
  now?: number;
}): Promise<LaunchForProfileResult> {
  const findExe = opts.findExe ?? findBrowserExecutable;
  const pickPort = opts.pickPort ?? pickFreePort;
  const waitEndpoint = opts.waitEndpoint ?? waitForCdpEndpoint;
  const listTargets = opts.listTargets ?? listLiveTargets;
  const spawnBrowser =
    opts.spawnBrowser ??
    ((exe: string, args: string[]) => {
      const child = spawn(exe, args, { stdio: 'ignore', detached: false });
      return child;
    });
  const connect =
    opts.connect ?? (async (endpoint: string) => {
      const browser = await chromium.connectOverCDP(endpoint);
      return browser.contexts()[0] ?? (await browser.newContext({ viewport: null }));
    });

  const exe = findExe();
  if (!exe) {
    throw new Error(
      'no browser available — install Chrome or Edge so the apply agent can attach to it'
    );
  }

  // ── Phase 3: reattach when the SAME profile has a fresh, live session ──
  const session = readSession(opts.sessionRoot);
  if (
    session &&
    isSessionFresh(session, opts.profileId, opts.now ?? Date.now()) &&
    opts.profileId !== DEFAULT_PROFILE_ID
  ) {
    const endpoint = `http://127.0.0.1:${session.port}`;
    const live = await listTargets(endpoint);
    if (live.length > 0) {
      const context = await connect(endpoint);
      return {
        endpoint,
        context,
        child: { kill: () => {} }, // we did not spawn it — never kill it here
        reattached: true
      };
    }
    // Dead socket → fall through to spawn; drop the stale record first.
    clearSession(opts.sessionRoot);
  }

  // ── Resolve the profile to a user-data-dir ──
  let userDataDir: string;
  let record: ProfileRecord | null = null;
  if (opts.profileId === DEFAULT_PROFILE_ID) {
    userDataDir = opts.registry.profileDir(DEFAULT_PROFILE_ID);
  } else {
    const resolved = opts.registry.resolveProfile(opts.profileId);
    if (!resolved) userDataDir = opts.registry.profileDir(DEFAULT_PROFILE_ID);
    else {
      userDataDir = resolved.userDataDir;
      record = resolved.record;
    }
  }

  const spawnOnce = async (dir: string) => {
    const port = await pickPort();
    const endpoint = `http://127.0.0.1:${port}`;
    const child = spawnBrowser(exe, buildCdpLaunchArgs(port, dir, { showBrowser: opts.showBrowser }));
    const up = await waitEndpoint(endpoint);
    if (!up) {
      try { child.kill(); } catch { /* already dead */ }
      const probeMsg = `the browser debug endpoint did not open at ${endpoint}`;
      throw new Error(probeMsg);
    }
    return { endpoint, child };
  };

  let spawned: { endpoint: string; child: import('node:child_process').ChildProcess };
  try {
    spawned = await spawnOnce(userDataDir);
  } catch (err) {
    const message = String((err as Error).message ?? err);
    if (isExistingSessionFailure(message) && record) {
      // Named profile locked by another window: surface to the UI, never
      // silently swap profiles mid-apply.
      throw new ProfileInUseError(record.name);
    }
    // Default profile keeps the legacy fallback behavior: one retry in a
    // fresh jobly-dedicated dir.
    if (isExistingSessionFailure(message)) {
      spawned = await spawnOnce(cdpLaunchFallbackDir(userDataDir));
    } else {
      throw err;
    }
  }

  // Issue #366: a connect failure used to leave the freshly-spawned browser
  // running with NO tracked handle — an orphan the stop path could never
  // reach. Every spawn is killed when its connect fails, on every path.
  let context: BrowserContext;
  try {
    context = await connect(spawned.endpoint);
  } catch (err) {
    try { spawned.child.kill(); } catch { /* already dead */ }
    throw err;
  }
  return {
    endpoint: spawned.endpoint,
    context,
    child: { kill: () => { try { spawned.child.kill(); } catch { /* dead */ } } },
    childPid: spawned.child.pid,
    reattached: false
  };
}

export class ProfileInUseError extends Error {
  constructor(profileName: string) {
    super(
      `profile "${profileName}" is in use — close the other browser window or pick another profile`
    );
    this.name = 'ProfileInUseError';
  }
}

/** Playwright types re-exported for callers that need them alongside the driver. */
export type { Page };
