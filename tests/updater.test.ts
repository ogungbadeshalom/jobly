import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Auto-update (v0.3.3): electron-updater wiring in the main process.
 * The updater is a no-op in dev; in packaged builds it checks the GitHub
 * releases feed, downloads in the background, notifies the renderer and
 * installs on quit. All updater-facing behavior goes through the pure /
 * seam-heavy surface below so the logic is testable without Electron.
 */

import {
  GITHUB_REPO,
  buildReleasesFeedUrl,
  compareVersions,
  shouldRunUpdater,
  type UpdateState
} from '../src/main/updater';

describe('updater feed URL', () => {
  it('the GitHub repo constant is engraved (feed URL pattern, like the gateway URL)', () => {
    expect(GITHUB_REPO).toBe('ogungbadeshalom/jobly');
  });

  it('builds the latest-release feed URL from the repo constant', () => {
    expect(buildReleasesFeedUrl()).toBe('https://github.com/ogungbadeshalom/jobly/releases/latest/download/');
  });

  it('never points at any host other than github.com', () => {
    expect(buildReleasesFeedUrl().startsWith('https://github.com/')).toBe(true);
  });
});

describe('compareVersions (semver-ish compare of app versions)', () => {
  it('newer patch wins', () => {
    expect(compareVersions('0.3.3', '0.3.2')).toBe(1);
  });
  it('older loses', () => {
    expect(compareVersions('0.3.1', '0.3.2')).toBe(-1);
  });
  it('equal returns 0', () => {
    expect(compareVersions('0.3.2', '0.3.2')).toBe(0);
  });
  it('compares numerically, not lexically', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1);
  });
  it('tolerates a v prefix', () => {
    expect(compareVersions('v0.3.3', '0.3.2')).toBe(1);
  });
});

describe('shouldRunUpdater (dev/test no-op gate)', () => {
  it('runs when packaged', () => {
    expect(shouldRunUpdater({ isPackaged: true, devServerUrl: undefined })).toBe(true);
  });
  it('is a no-op when a dev server URL is present', () => {
    expect(shouldRunUpdater({ isPackaged: true, devServerUrl: 'http://localhost:5173' })).toBe(false);
  });
  it('is a no-op when not packaged', () => {
    expect(shouldRunUpdater({ isPackaged: false, devServerUrl: undefined })).toBe(false);
  });
  it('explicit env override JOBLY_DISABLE_UPDATER=1 disables even packaged builds', () => {
    expect(shouldRunUpdater({ isPackaged: true, devServerUrl: undefined, disableFlag: '1' })).toBe(false);
  });
});

describe('UpdateService (mocked electron-updater)', () => {
  // Minimal shape of the electron-updater AppUpdater the service consumes.
  type FakeUpdater = {
    autoDownload: boolean;
    autoInstallOnAppQuit: boolean;
    on: (event: string, cb: (arg?: unknown) => void) => void;
    checkForUpdates: () => Promise<unknown>;
    downloadUpdate: () => Promise<unknown>;
    quitAndInstall: () => void;
  };

  let listeners: Record<string, Array<(arg?: unknown) => void>>;
  let updater: FakeUpdater;

  beforeEach(() => {
    listeners = {};
    updater = {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      on: (event, cb) => {
        (listeners[event] ??= []).push(cb);
      },
      checkForUpdates: () => {
        // real electron-updater fires update-not-available/available after the
        // check resolves; the fake mirrors that synchronously.
        fire('update-not-available');
        return Promise.resolve({ updateInfo: { version: '0.3.3' } });
      },
      downloadUpdate: () => Promise.resolve(undefined),
      quitAndInstall: () => {}
    };
  });

  const fire = (event: string, arg?: unknown) => {
    for (const cb of listeners[event] ?? []) cb(arg);
  };

  const makeService = async () => {
    const { UpdateService } = await import('../src/main/updater');
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const service = new UpdateService(updater as never, {
      currentVersion: '0.3.2',
      broadcast: (channel, payload) => sent.push({ channel, payload })
    });
    return { service, sent, updater };
  };

  it('subscribes to updater events and reports up-to-date state', async () => {
    const { service } = await makeService();
    expect(service.getState().status).toBe('idle');
    fire('update-not-available');
    expect(service.getState().status).toBe('up-to-date');
  });

  it('maps downloading-progress events to a downloading state with percent', async () => {
    const { service } = await makeService();
    fire('download-progress', { percent: 42.4 });
    const state = service.getState();
    expect(state.status).toBe('downloading');
    expect(state.percent).toBe(42);
  });

  it('maps update-available → downloading begins (autoDownload enabled, download kicked off)', async () => {
    const { service, updater } = await makeService();
    const dl = vi.spyOn(updater, 'downloadUpdate').mockResolvedValue(undefined);
    fire('update-available', { version: '0.3.3' });
    expect(updater.autoDownload).toBe(false); // we control the download explicitly
    expect(service.getState().status).toBe('downloading');
    expect(dl).toHaveBeenCalled();
  });

  it('ignores update-available for the same version (re-release of current build)', async () => {
    const { service, updater } = await makeService();
    const dl = vi.spyOn(updater, 'downloadUpdate').mockResolvedValue(undefined);
    fire('update-available', { version: '0.3.2' });
    expect(dl).not.toHaveBeenCalled();
    expect(service.getState().status).toBe('up-to-date');
  });

  it('maps update-downloaded to ready state and emits a notification payload', async () => {
    const { service, sent } = await makeService();
    fire('update-downloaded', { version: '0.3.3' });
    expect(service.getState().status).toBe('ready');
    expect(service.getState().version).toBe('0.3.3');
    // renderer IPC: a 'update:state' broadcast must have gone out
    expect(sent.some((s) => s.channel === 'update:state' && (s.payload as UpdateState).status === 'ready')).toBe(true);
  });

  it('maps error events to an error state carrying the message', async () => {
    const { service } = await makeService();
    fire('error', new Error('network down'));
    expect(service.getState().status).toBe('error');
    expect(service.getState().error).toBe('network down');
  });

  it('checkForUpdates returns the state and updates it to checking→result', async () => {
    const { service } = await makeService();
    const state = await service.checkForUpdates();
    expect(state.status).toBe('up-to-date');
  });

  it('installOnQuit calls quitAndInstall on the updater', async () => {
    const { service, updater } = await makeService();
    const q = vi.spyOn(updater, 'quitAndInstall');
    service.installOnQuit();
    expect(q).toHaveBeenCalled();
  });

  // User choice (v0.3.3): installing requires consent. autoInstallOnAppQuit
  // mirrors the settings preference "Install updates automatically on quit"
  // (default ON) and is flipped live — the service exposes the knob so the
  // main process can wire it to the settings store.
  it('defaults autoInstallOnAppQuit to true and reflects it on the updater', async () => {
    const { service, updater } = await makeService();
    expect(service.isAutoInstallOnQuit()).toBe(true);
    service.setAutoInstallOnQuit(true);
    expect(updater.autoInstallOnAppQuit).toBe(true);
  });

  it('setAutoInstallOnQuit(false) turns off install-on-quit on the updater', async () => {
    const { service, updater } = await makeService();
    service.setAutoInstallOnQuit(false);
    expect(service.isAutoInstallOnQuit()).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
  });

  it('restartToUpdate installs immediately via quitAndInstall (explicit consent)', async () => {
    const { service, updater } = await makeService();
    fire('update-downloaded', { version: '0.3.3' });
    const q = vi.spyOn(updater, 'quitAndInstall').mockImplementation(() => {});
    service.restartToUpdate();
    expect(q).toHaveBeenCalled();
  });

  it('restartToUpdate refuses to install when no update is ready', async () => {
    const { service, updater } = await makeService();
    const q = vi.spyOn(updater, 'quitAndInstall').mockImplementation(() => {});
    // no update-downloaded event fired → state is not 'ready'
    service.restartToUpdate();
    expect(q).not.toHaveBeenCalled();
  });

  it('dismissReady broadcasts update:dismissed so the renderer hides the banner', async () => {
    const { service, sent } = await makeService();
    fire('update-downloaded', { version: '0.3.3' });
    service.dismissReady();
    const dismiss = sent.find((s) => s.channel === 'update:dismissed');
    expect(dismiss).toBeTruthy();
  });
});

// Preference persistence (user choice, v0.3.3): "Install updates
// automatically on quit" lives in the settings store as a plain preference —
// default ON when unset, and it round-trips like every other preference.
describe('autoInstallOnQuit preference persistence (settings store)', () => {
  it('defaults to ON when the preference is unset', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { SettingsStore } = await import('../src/main/settings-store');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-updpref-'));
    try {
      const settings = await SettingsStore.create(join(dir, 'settings.db'));
      const pref = settings.getPreference('autoInstallOnQuit');
      expect(pref === null || pref === undefined).toBe(true);
      // Default ON is applied at read site: null → true.
      expect(pref ?? true).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists OFF across a store reopen', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { SettingsStore } = await import('../src/main/settings-store');
    const dir = mkdtempSync(join(tmpdir(), 'jobly-updpref-'));
    try {
      const p = join(dir, 'settings.db');
      const s1 = await SettingsStore.create(p);
      s1.setPreference('autoInstallOnQuit', false);
      s1.close();
      const s2 = await SettingsStore.create(p);
      expect(s2.getPreference('autoInstallOnQuit')).toBe(false);
      s2.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Main-process IPC surface (registered in src/main/index.ts registerIpc):
// the renderer's banner actions and the preference sync go through these
// channels. Asserted against the source so the wiring cannot silently drift.
describe('update IPC channels (main index wiring)', () => {
  const src = (): string => readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8');

  it('registers update:install handler wired to service.restartToUpdate', () => {
    const s = src();
    expect(s.includes("'update:install'")).toBe(true);
    expect(s.includes('restartToUpdate')).toBe(true);
  });

  it('registers update:dismiss handler wired to service.dismissReady', () => {
    const s = src();
    expect(s.includes("'update:dismiss'")).toBe(true);
    expect(s.includes('dismissReady')).toBe(true);
  });

  it('autoInstallOnAppQuit follows the settings preference live (no hardcoded true)', () => {
    const s = src();
    expect(s.includes('setAutoInstallOnQuit')).toBe(true);
    expect(/autoInstallOnAppQuit\s*=\s*true/.test(s)).toBe(false);
  });
});
