/**
 * Issue #419 — renderer process drops leave a dead window.
 *
 * QA round 13 (real ATS) saw the renderer/CDP page target vanish 3× in one
 * session: right after Proceed (real Chrome launch), during a ledger
 * interaction with a stopped run, and right after an apply intent. The main
 * process kept responding; the renderer was gone and the app had to be
 * killed and relaunched (state persisted correctly each time).
 *
 * This module adds two things:
 * 1. LOGGING — full `render-process-gone` / `child-process-gone` details
 *    (reason, exitCode, process type) so the next occurrence tells us
 *    exactly why. In particular it will show whether the GPU process is
 *    dying (possible renderer↔real-Chrome GPU contention) — if evidence
 *    points there, `app.disableHardwareAcceleration()` becomes the fix;
 *    we do not preempt that without a logged reason.
 * 2. AUTO-RECOVERY — on render-process-gone (except a clean exit) the
 *    renderer is reloaded instead of staying dead. Apply store / chat
 *    state is persisted, so the user keeps everything.
 *
 * `safeSend` guards run-time broadcasts so a renderer drop during an
 * ACTIVE apply run cannot throw out of the run's event path and kill it
 * (the CDP run itself lives in a separate real-Chrome process and is
 * structurally independent of the renderer — see src/main/drivers/cdp-driver.ts).
 */

export interface RenderCrashDetails {
  reason?: string;
  exitCode?: number;
  type?: string;
}

export interface RenderCrashDeps {
  /** Log sink (defaults to console.error so it lands in main-process logs). */
  log?: (message: string) => void;
}

interface WebContentsLike {
  reload: () => void;
}

interface WindowLike {
  webContents: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts
    // both the Electron event emitter signature and the test stub's.
    on: (event: string, listener: (...args: any[]) => void) => void;
    reload: () => void;
  };
}

/**
 * Attach the #419 crash guards to a window:
 * - `render-process-gone` → log full details + auto-reload the renderer.
 * - `child-process-gone` → log full details (GPU/utility/renderer deaths).
 */
export function installRenderCrashGuards(win: WindowLike, deps?: RenderCrashDeps): void {
  const log = deps?.log ?? ((message: string) => console.error(message));

  win.webContents.on('render-process-gone', (_event, details: RenderCrashDetails) => {
    log(
      `[render-crash-guard] render-process-gone reason=${details?.reason} exitCode=${details?.exitCode}`
    );
    // Clean exit = the window/render frame closed on purpose; a reload
    // there would fight normal teardown. Every other reason is a drop
    // the user experienced as a dead window — recover it.
    if (details?.reason && details.reason !== 'clean-exit') {
      try {
        win.webContents.reload();
      } catch (err) {
        log(`[render-crash-guard] auto-reload failed: ${String(err)}`);
      }
    }
  });

  win.webContents.on('child-process-gone', (_event, details: RenderCrashDetails) => {
    log(
      `[render-crash-guard] child-process-gone type=${details?.type} reason=${details?.reason} exitCode=${details?.exitCode}`
    );
  });
}

interface SendTargetLike {
  isDestroyed: () => boolean;
  webContents: {
    isCrashed?: () => boolean;
    send: (channel: string, payload: unknown) => void;
  };
}

/**
 * Broadcast one IPC message to every live window, never throwing: a
 * crashed or dying renderer (issue #419) must not take an active apply
 * run down with it. Skips destroyed windows and crashed renderers
 * outright, and swallows any throw from a dying window's send().
 */
export function safeSend(
  wins: ArrayLike<SendTargetLike> | SendTargetLike | undefined | null,
  channel: string,
  payload: unknown
): void {
  const list: SendTargetLike[] =
    wins == null
      ? []
      : Array.isArray(wins)
        ? (wins as unknown as SendTargetLike[])
        : [wins as SendTargetLike];
  for (const win of list) {
    try {
      if (win.isDestroyed()) continue;
      if (win.webContents.isCrashed?.()) continue;
      win.webContents.send(channel, payload);
    } catch {
      // dying window (issue #419) — never let a broadcast kill the run
    }
  }
}
