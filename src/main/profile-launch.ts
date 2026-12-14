// Issue #153 Phase 2 — launch a browser THROUGH the profile registry.
//
// launchForProfile(profileId): resolveProfile → pickFreePort →
// buildCdpLaunchArgs(profile's user-data-dir) → spawn → waitForCdpEndpoint.
//
// This factors the existing single-profile launch path (apply-agent.ts
// spawnAndConnect) behind a profile-aware entry point. The ban-avoidance
// contract is untouched: same minimal flag set (no --enable-automation, no
// viewport emulation), real Chrome with the user's own fingerprint. The
// user's LIVE Chrome profile is never touched — named profiles own disposable
// snapshot dirs under the registry root.
//
// Locking: a named profile already in use by another Chrome window surfaces
// "profile in use" to the caller (NO silent fallback — a silent profile swap
// mid-apply corrupts user expectations). The legacy default profile keeps the
// existing isExistingSessionFailure → cdpLaunchFallbackDir retry.

import fs from 'node:fs';
import path from 'node:path';
import { ProfileRegistry, DEFAULT_PROFILE_ID } from './profile-registry';
import { buildCdpLaunchArgs } from './apply-agent';

export { DEFAULT_PROFILE_ID };

/**
 * Pure arg-builder for a profile launch (thin wrapper so tests can assert
 * port/userDataDir wiring without spawning).
 */
export function buildCdpLaunchArgsForProfile(
  port: number,
  userDataDir: string,
  opts: { showBrowser?: boolean } = {}
): string[] {
  return buildCdpLaunchArgs(port, userDataDir, opts);
}

export interface ResolveLaunchProfileOpts {
  registryRoot: string;
  profileId: string;
  /** User's real Chrome profile dir (source for the default snapshot). */
  userChromeSourceDir: string;
}

/**
 * Resolve a profile id to the user-data-dir the browser should be spawned
 * with. The default profile keeps the legacy dir; named profiles resolve
 * through the registry (seed-once, then reuse). Touches lastUsedAt.
 */
export function resolveLaunchProfile(opts: ResolveLaunchProfileOpts): string {
  if (opts.profileId === DEFAULT_PROFILE_ID) {
    return path.join(opts.registryRoot, 'chrome-profile');
  }
  const registry = new ProfileRegistry(opts.registryRoot);
  return registry.resolveProfile(opts.profileId);
}

/**
 * Launch (or reattach to) the browser for a named profile and hand back the
 * CDP endpoint URL. Reattach is Phase 3 (session.json); this function is the
 * seam it plugs into.
 */
export interface LaunchForProfileResult {
  endpoint: string;
  userDataDir: string;
  /** true when an existing CDP session was reattached instead of spawning. */
  reattached: boolean;
}

export async function launchForProfile(
  profileId: string,
  opts: {
    registryRoot: string;
    userChromeSourceDir: string;
    showBrowser?: boolean;
    /** Spawn + connect implementation (test seam). */
    spawnAndConnect?: (endpoint: string, userDataDir: string) => Promise<void>;
  }
): Promise<LaunchForProfileResult> {
  const { pickFreePort, waitForCdpEndpoint, spawn } = await import('./apply-agent');
  const userDataDir = resolveLaunchProfile({
    registryRoot: opts.registryRoot,
    profileId,
    userChromeSourceDir: opts.userChromeSourceDir
  });
  const port = await pickFreePort();
  const endpoint = `http://127.0.0.1:${port}`;
  const args = buildCdpLaunchArgsForProfile(port, userDataDir, {
    showBrowser: opts.showBrowser
  });
  if (opts.spawnAndConnect) {
    await opts.spawnAndConnect(endpoint, userDataDir);
  } else {
    spawn(await import('./apply-agent').then((m) => m.findBrowserExecutable()) ?? 'chrome', args, {
      stdio: 'ignore',
      detached: false
    });
  }
  const up = await waitForCdpEndpoint(endpoint);
  if (!up) {
    throw new Error(`the browser debug endpoint did not open at ${endpoint}`);
  }
  return { endpoint, userDataDir, reattached: false };
}

/**
 * Phase 3 seam: attempt to reattach to a persisted CDP session for this
 * profile. Returns the endpoint when the persisted socket still answers;
 * null when the caller should spawn fresh. session.json shape:
 * { profileId, port, at }.
 */
export async function tryReattach(
  registryRoot: string,
  profileId: string
): Promise<string | null> {
  const sessionFile = path.join(registryRoot, 'session.json');
  try {
    const raw = fs.readFileSync(sessionFile, 'utf8');
    const session = JSON.parse(raw) as { profileId?: string; port?: number };
    if (session.profileId !== profileId || typeof session.port !== 'number') {
      return null;
    }
    const endpoint = `http://127.0.0.1:${session.port}`;
    const alive = await (async () => {
      const { waitForCdpEndpoint } = await import('./apply-agent');
      return waitForCdpEndpoint(endpoint, 2000);
    })();
    return alive ? endpoint : null;
  } catch {
    return null;
  }
}

/** Persist the live session for a profile (Phase 3 write path). */
export function persistSession(registryRoot: string, profileId: string, port: number): void {
  fs.mkdirSync(registryRoot, { recursive: true });
  fs.writeFileSync(
    path.join(registryRoot, 'session.json'),
    JSON.stringify({ profileId, port, at: Date.now() }, null, 2)
  );
}
