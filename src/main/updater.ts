/**
 * Auto-update (v0.3.3) — electron-updater wiring for the main process.
 *
 * Ported from the release line (v0.4.2 tag) by the BUG-4 audit: main never
 * received the updater — release branches carried it while main was tagged
 * ahead without merging back.
 *
 * Design constraints from the brief:
 * - Feed: GitHub Releases via electron-updater's generic GitHub provider; the
 *   repo constant is engraved here (same pattern as JOBPOND_VPS_DEFAULT).
 * - Dev/test: no-op — `shouldRunUpdater` gates on app.isPackaged and the
 *   dev-server URL so dev runs and the test harness never hit the network.
 * - UX: download in the background, notify the renderer ("Update ready —
 *   restart to apply"), install on quit (autoInstallOnAppQuit). No forced
 *   restarts.
 * - Security: integrity is electron-updater's job (sha512 / signature checks
 *   on the downloaded installer before it is ever executed); this module only
 *   feeds it the fixed GitHub URL and never evaluates anything from the feed.
 */

export const GITHUB_REPO = 'ogungbadeshalom/jobly';

/** Feed root electron-updater's GitHub provider resolves latest.yml against. */
export function buildReleasesFeedUrl(): string {
  return `https://github.com/${GITHUB_REPO}/releases/latest/download/`;
}

/** -1 / 0 / 1 — numeric semver-ish comparison, tolerant of a leading "v". */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    v
      .replace(/^v/i, '')
      .split(/[.-]/)
      .map((part) => (/^\d+$/.test(part) ? Number(part) : NaN))
      .map((n) => (Number.isNaN(n) ? -1 : n));
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

export interface UpdaterGate {
  isPackaged: boolean;
  devServerUrl?: string;
  disableFlag?: string;
}

/** The single dev/test no-op gate. JOBLY_DISABLE_UPDATER=1 wins everywhere. */
export function shouldRunUpdater(gate: UpdaterGate): boolean {
  if (gate.disableFlag === '1') return false;
  return gate.isPackaged && !gate.devServerUrl;
}

/** Renderer-facing snapshot of where the update lifecycle is. */
export interface UpdateState {
  status: 'idle' | 'checking' | 'up-to-date' | 'downloading' | 'ready' | 'error';
  /** 0-100 while downloading, otherwise undefined. */
  percent?: number;
  /** Version of the downloaded (ready) update. */
  version?: string;
  error?: string;
}

export interface UpdateServiceOptions {
  currentVersion: string;
  /** Broadcast a renderer-facing event ('update:state'). */
  broadcast: (channel: string, payload: unknown) => void;
}

type UpdaterEvents = {
  on(event: string, cb: (arg?: unknown) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(): void;
};

/**
 * Owns the update lifecycle state machine and translates raw electron-updater
 * events into the renderer-facing UpdateState. Pure w.r.t. Electron — the
 * updater instance is injected, so tests drive it with a fake.
 */
export class UpdateService {
  private state: UpdateState = { status: 'idle' };
  private readonly broadcast: UpdateServiceOptions['broadcast'];
  private readonly currentVersion: string;
  /** Mirrors the user preference "Install updates automatically on quit". */
  private autoInstallOnQuit = true;

  constructor(
    private readonly updater: UpdaterEvents,
    options: UpdateServiceOptions
  ) {
    this.broadcast = options.broadcast;
    this.currentVersion = options.currentVersion;
    // Consent gate: install-on-quit defaults ON but follows the user's
    // preference live; explicit restartToUpdate is always allowed.
    const withInstall = updater as UpdaterEvents & { autoInstallOnAppQuit?: boolean };
    withInstall.autoInstallOnAppQuit = true;
    this.wire();
  }

  /** Live preference toggle (Settings → Updates). */
  setAutoInstallOnQuit(enabled: boolean): void {
    this.autoInstallOnQuit = enabled;
    (this.updater as UpdaterEvents & { autoInstallOnAppQuit?: boolean }).autoInstallOnAppQuit = enabled;
  }

  isAutoInstallOnQuit(): boolean {
    return this.autoInstallOnQuit;
  }

  /** "Restart to update" — the only install path that requires consent. */
  restartToUpdate(): void {
    if (this.state.status !== 'ready') return;
    this.updater.quitAndInstall();
  }

  /** "Not now" — hide the banner for this session; never forces. */
  dismissReady(): void {
    this.broadcast('update:dismissed', true);
  }

  private wire(): void {
    this.updater.on('update-not-available', () => {
      this.setState({ status: 'up-to-date' });
    });

    this.updater.on('update-available', (info) => {
      const version = (info as { version?: string } | undefined)?.version ?? '';
      // electron-updater fires update-available even for re-releases of the
      // same version; don't churn the user with a pointless download.
      if (compareVersions(version, this.currentVersion) <= 0) {
        this.setState({ status: 'up-to-date' });
        return;
      }
      this.setState({ status: 'downloading' });
      void this.updater.downloadUpdate().catch(() => {
        this.setState({ status: 'error', error: 'download failed' });
      });
    });

    this.updater.on('download-progress', (progress) => {
      const percent = (progress as { percent?: number } | undefined)?.percent;
      this.setState({
        status: 'downloading',
        percent: typeof percent === 'number' ? Math.round(percent) : undefined
      });
    });

    this.updater.on('update-downloaded', (info) => {
      const version = (info as { version?: string } | undefined)?.version;
      this.setState({ status: 'ready', version });
    });

    this.updater.on('error', (err) => {
      this.setState({ status: 'error', error: String((err as Error)?.message ?? err) });
    });
  }

  private setState(next: UpdateState): void {
    this.state = next;
    this.broadcast('update:state', next);
  }

  getState(): UpdateState {
    return this.state;
  }

  /** Manual "Check for updates" (Settings) or the startup check. */
  async checkForUpdates(): Promise<UpdateState> {
    this.setState({ status: 'checking' });
    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      this.setState({ status: 'error', error: String((err as Error)?.message ?? err) });
    }
    return this.getState();
  }

  /** Install on quit when the preference allows (legacy path). */
  installOnQuit(): void {
    if (!this.autoInstallOnQuit) return;
    this.updater.quitAndInstall();
  }
}
