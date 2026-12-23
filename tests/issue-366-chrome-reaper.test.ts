import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchForProfile } from '../src/main/drivers/cdp-driver';
import {
  joblyUserDataDir,
  reapOrphanChrome,
  type ChromeProc
} from '../src/main/chrome-reaper';

/**
 * Issue #366 — Jobly-spawned Chrome left running after chat stop (11 orphan
 * chrome.exe in one QA run). Two defenses:
 *  1. EVERY spawn is killed on EVERY teardown path (the launchForProfile
 *     connect-failure path leaked its spawned child — untracked spawn).
 *  2. A periodic reaper kills ONLY Jobly-spawned chrome.exe — identified by
 *     --user-data-dir pointing inside Jobly's chrome-profile root — when no
 *     run is live. The user's own Chrome (different or no --user-data-dir) is
 *     NEVER touched. Hard rule.
 */

const ROOT = 'C:\\Users\\u\\AppData\\Roaming\\jobly\\chrome-profile';

describe('issue #366 — Jobly-spawned chrome identification', () => {
  it('recognizes the default-profile dir (quoted, spaces)', () => {
    const cmd = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9223 --user-data-dir="${ROOT}\\default" --no-first-run`;
    expect(joblyUserDataDir(cmd, ROOT)).toBe(join(ROOT, 'default').toLowerCase());
  });

  it('recognizes unquoted dir values and fallback session dirs', () => {
    const cmd = `chrome.exe --user-data-dir=${ROOT}\\default\\session-abc --x=y`;
    expect(joblyUserDataDir(cmd, ROOT)).toBe(join(ROOT, 'default', 'session-abc').toLowerCase());
  });

  it('returns null for the USER\'s own Chrome profile (never Jobly-spawned)', () => {
    const cmd = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --user-data-dir="C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data"`;
    expect(joblyUserDataDir(cmd, ROOT)).toBeNull();
  });

  it('returns null when there is no --user-data-dir at all', () => {
    expect(joblyUserDataDir('chrome.exe --flag', ROOT)).toBeNull();
  });

  it('a dir merely PREFIX-named like the root is not Jobly\'s (path-boundary check)', () => {
    const cmd = `chrome.exe --user-data-dir=${ROOT}-evil\\x`;
    expect(joblyUserDataDir(cmd, ROOT)).toBeNull();
  });
});

describe('issue #366 — reaper kills only Jobly-spawned chrome when no run is live', () => {
  const mk = (pid: number, cmd: string): ChromeProc => ({ pid, cmd });

  it('kills the Jobly-spawned browser process, leaves everything else', async () => {
    const jobly = mk(101, `chrome.exe --user-data-dir="${ROOT}\\default" --remote-debugging-port=9223`);
    const joblyRenderer = mk(102, `chrome.exe --type=renderer --user-data-dir="${ROOT}\\default"`);
    const userChrome = mk(200, `chrome.exe --user-data-dir="C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data"`);
    const noFlag = mk(300, 'chrome.exe');
    const killed: number[] = [];
    const n = await reapOrphanChrome(ROOT, {
      listChrome: () => [jobly, joblyRenderer, userChrome, noFlag],
      killTree: (pid) => killed.push(pid),
      runLive: () => false
    });
    expect(killed).toEqual([101]); // browser process only; tree-kill covers renderers
    expect(n).toBe(1);
  });

  it('kills nothing while a run is live (control-table gate)', async () => {
    const killed: number[] = [];
    const n = await reapOrphanChrome(ROOT, {
      listChrome: () => [mk(101, `chrome.exe --user-data-dir=${ROOT}\\default`)],
      killTree: (pid) => killed.push(pid),
      runLive: () => true
    });
    expect(killed).toEqual([]);
    expect(n).toBe(0);
  });

  it('never kills chrome whose dir is outside the Jobly root even if run gate is off', async () => {
    const killed: number[] = [];
    await reapOrphanChrome(ROOT, {
      listChrome: () => [
        mk(201, `chrome.exe --user-data-dir="C:\\Other\\Profile"`)
      ],
      killTree: (pid) => killed.push(pid),
      runLive: () => false
    });
    expect(killed).toEqual([]);
  });

  it('skips a profile dir with a fresh reattach session (intentional Phase-3 keep-alive)', async () => {
    // A fresh session.json (< 10 min) means the browser is being kept for a
    // reattach — the reaper must leave it alone.
    const sessionRoot = mkdtempSync(join(tmpdir(), 'reaper- sess-'));
    const profileDir = join(sessionRoot, 'default');
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(join(profileDir, 'session.json'), JSON.stringify({
      profileId: 'default',
      port: 9223,
      targetIds: ['t1'],
      at: new Date().toISOString()
    }));
    const killed: number[] = [];
    await reapOrphanChrome(sessionRoot, {
      listChrome: () => [mk(101, `chrome.exe --user-data-dir="${profileDir}"`)],
      killTree: (pid) => killed.push(pid),
      runLive: () => false,
      protectedDirs: () => [profileDir.toLowerCase()]
    });
    expect(killed).toEqual([]);
  });
});

describe('issue #366 — every spawn is tracked and killed on the connect-failure path', () => {
  it('launchForProfile kills the spawned child when connectOverCDP throws', async () => {
    let killed = 0;
    const child = {
      kill: () => { killed++; },
      on: () => {}
    };
    await expect(
      launchForProfile({
        registry: {
          profileDir: () => 'C:\\ud\\default',
          resolveProfile: () => null
        } as never,
        profileId: 'default',
        showBrowser: true,
        sessionRoot: mkdtempSync(join(tmpdir(), 'reaper-launch-')),
        findExe: () => 'C:\\chrome.exe',
        pickPort: async () => 9333,
        waitEndpoint: async () => true,
        listTargets: async () => [],
        spawnBrowser: () => child,
        connect: async () => { throw new Error('CDP connect failed'); }
      })
    ).rejects.toThrow('CDP connect failed');
    expect(killed).toBe(1); // RED: the child is currently left running (orphan)
  });
});
