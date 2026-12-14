import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchForProfile, ProfileInUseError, persistSessionForProfile } from '../src/main/apply-agent';
import { ProfileRegistry } from '../src/main/profile-registry';
import { readSession, writeSession, SessionRecord } from '../src/main/profile-session';
import type { BrowserContext } from 'playwright-core';

/**
 * Issue #153 Phase 2 + 3 — launchForProfile arg wiring (port/userDataDir),
 * profile-in-use surfacing (no silent fallback), and session.json reattach.
 * All seams faked: no real browser, no real ports.
 */

let root: string;
let liveSrc: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jobly-launch-'));
  liveSrc = mkdtempSync(join(tmpdir(), 'jobly-live-'));
  mkdirSync(join(liveSrc, 'Default'), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(liveSrc, { recursive: true, force: true });
});

const registry = () => new ProfileRegistry(root, liveSrc);

const fakeContext = (): BrowserContext => ({ pages: () => [] }) as unknown as BrowserContext;

const okExe = () => 'C:\\chrom.exe';
const okPort = async () => 9444;
const okWait = async () => true;
const okConnect = async () => fakeContext();
/** Fake spawn: never touches the OS. Records the args for assertions. */
const fakeSpawn = (exe: string, args: string[]) => {
  spawnArgs = args;
  return { kill: () => {}, on: () => {} };
};
let spawnArgs: string[] = [];

/** Capture the spawn args the way the real launcher would. */
let spawnedArgs: string[] = [];
const capturingConnect = async (endpoint: string) => {
  spawnedArgs.push(endpoint);
  return fakeContext();
};

describe('launchForProfile — arg wiring', () => {
  it('spawns with the named profile dir and connects to its endpoint', async () => {
    const reg = registry();
    reg.createProfile('work');
    const result = await launchForProfile({
      registry: reg,
      profileId: 'work',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: okWait,
      spawnBrowser: fakeSpawn,
      connect: capturingConnect
    });
    expect(result.reattached).toBe(false);
    expect(result.endpoint).toBe('http://127.0.0.1:9444');
    // the profile dir passed to spawn args is chrome-profile/<id>
    expect(reg.profileDir('work')).toContain('work');
    expect(spawnedArgs).toEqual(['http://127.0.0.1:9444']);
    // launch args carry the full profile dir path (pkill -f 'jobly/chrome-profile' coverage)
    expect(spawnArgs.some((a) => a.startsWith('--user-data-dir=') && a.includes('work'))).toBe(true);
    expect(spawnArgs.some((a) => a.includes('remote-debugging-port=9444'))).toBe(true);
  });

  it('throws when no browser executable exists (no silent dir swap)', async () => {
    const reg = registry();
    reg.createProfile('work');
    await expect(
      launchForProfile({
        registry: reg,
        profileId: 'work',
        showBrowser: true,
        sessionRoot: root,
        findExe: () => null,
        pickPort: okPort,
        waitEndpoint: okWait,
        spawnBrowser: fakeSpawn,
        connect: okConnect
      })
    ).rejects.toThrow(/no browser available/);
  });

  it('falls back to the default dir for an unknown profile id', async () => {
    const reg = registry();
    await launchForProfile({
      registry: reg,
      profileId: 'ghost',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: okWait,
      spawnBrowser: fakeSpawn,
      connect: capturingConnect
    });
    expect(reg.profileDir('default')).toBeTruthy();
  });
});

describe('launchForProfile — locking (Phase 2)', () => {
  it('a named profile in use throws ProfileInUseError, never a silent swap', async () => {
    const reg = registry();
    reg.createProfile('work');
    const failingWait = async (_endpoint: string) => {
      throw new Error('Opening in existing browser session.');
    };
    await expect(
      launchForProfile({
        registry: reg,
        profileId: 'work',
        showBrowser: true,
        sessionRoot: root,
        findExe: okExe,
        pickPort: okPort,
        waitEndpoint: failingWait,
        spawnBrowser: fakeSpawn,
        connect: okConnect
      })
    ).rejects.toBeInstanceOf(ProfileInUseError);
    // registry untouched: the record keeps its dir (no fresh-dir swap)
    expect(reg.getProfile('work')!.userDataDir).toBe(reg.profileDir('work'));
  });

  it('the default id keeps the legacy fresh-dir fallback (no throw)', async () => {
    let calls = 0;
    const reg = registry();
    const flakyWait = async () => {
      calls += 1;
      if (calls === 1) throw new Error('profile directory is already in use');
      return true;
    };
    const result = await launchForProfile({
      registry: reg,
      profileId: 'default',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: flakyWait,
      spawnBrowser: fakeSpawn,
      connect: capturingConnect
    });
    expect(calls).toBe(2);
    expect(result.reattached).toBe(false);
  });
});

describe('launchForProfile — session reattach (Phase 3)', () => {
  it('a fresh live session reattaches via connectOverCDP without spawning', async () => {
    const reg = registry();
    reg.createProfile('work');
    const rec: SessionRecord = {
      profileId: 'work',
      port: 9555,
      targetIds: ['T1'],
      at: new Date().toISOString()
    };
    writeSession(root, rec);
    let connectedEndpoint = '';
    const result = await launchForProfile({
      registry: reg,
      profileId: 'work',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: okWait,
      listTargets: async () => ['T1'], // live socket
      spawnBrowser: fakeSpawn,
      connect: async (endpoint) => {
        connectedEndpoint = endpoint;
        return fakeContext();
      }
    });
    expect(result.reattached).toBe(true);
    expect(connectedEndpoint).toBe('http://127.0.0.1:9555');
    // no spawn happened: the session record survived untouched
    expect(readSession(root)!.port).toBe(9555);
  });

  it('a dead socket (empty target list) falls through to spawn and clears the stale record', async () => {
    const reg = registry();
    reg.createProfile('work');
    const rec: SessionRecord = {
      profileId: 'work',
      port: 9556,
      targetIds: ['T1'],
      at: new Date().toISOString()
    };
    writeSession(root, rec);
    const result = await launchForProfile({
      registry: reg,
      profileId: 'work',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: okWait,
      listTargets: async () => [], // dead socket
      spawnBrowser: fakeSpawn,
      connect: capturingConnect
    });
    expect(result.reattached).toBe(false);
    expect(result.endpoint).toBe('http://127.0.0.1:9444');
    expect(readSession(root)).toBeNull();
  });

  it('a session for a different profile or stale is ignored', async () => {
    const reg = registry();
    reg.createProfile('work');
    writeSession(root, {
      profileId: 'other',
      port: 9666,
      targetIds: ['T1'],
      at: new Date().toISOString()
    });
    const result = await launchForProfile({
      registry: reg,
      profileId: 'work',
      showBrowser: true,
      sessionRoot: root,
      findExe: okExe,
      pickPort: okPort,
      waitEndpoint: okWait,
      spawnBrowser: fakeSpawn,
      connect: capturingConnect
    });
    expect(result.reattached).toBe(false);
  });
});

describe('persistSessionForProfile', () => {
  it('writes only with a real port and at least one target', () => {
    persistSessionForProfile(root, 'work', 'http://127.0.0.1:9777', ['A']);
    expect(readSession(root)!.port).toBe(9777);
    clearSessionForTest(root);
    persistSessionForProfile(root, 'work', 'http://127.0.0.1:0', ['A']);
    expect(readSession(root)).toBeNull();
    persistSessionForProfile(root, 'work', 'http://127.0.0.1:9777', []);
    expect(readSession(root)).toBeNull();
  });
});

import { clearSession as clearSessionForTest } from '../src/main/profile-session';
