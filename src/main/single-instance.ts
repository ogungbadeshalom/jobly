/**
 * Issue #173 — single-instance enforcement, in a testable shape.
 *
 * The Electron surface is injected (`SingleInstanceHost`) so the decision
 * logic is unit-testable without a value import of 'electron' (whose loading
 * under plain node/vitest is the packaged-bugs class of regression). The app
 * shell in src/main/index.ts wires the real Electron objects in.
 *
 * Contract:
 * - The lock is requested BEFORE any bootstrap. Denied → quit immediately
 *   (the second instance never creates windows or IPC handlers).
 * - Granted → subscribe to `second-instance`; the handler focuses the
 *   existing window so the user's double-click "opens" the app they have.
 *
 * No browser involvement here: the apply agent's spawned-browser stop-path
 * contract is a separate process tree and intentionally untouched by this
 * module (app-level instance lock only).
 */

export interface FocusableWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface SingleInstanceHost {
  /** Electron's app.requestSingleInstanceLock(). */
  requestSingleInstanceLock(): boolean;
  /** Subscribe to Electron's `second-instance` event. */
  onSecondInstance(cb: () => void): void;
  /** Electron's app.quit(). */
  quit(): void;
}

/** Bring the existing window to the front: restore if minimized, then show+focus. */
export function focusExistingWindow(windows: readonly FocusableWindow[]): void {
  for (const win of windows) {
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    } catch {
      // a window destroyed between getAllWindows() and here — skip it
    }
  }
}

/**
 * Request the single-instance lock. Returns true when THIS instance is the
 * primary and may bootstrap; false when a duplicate (the caller must return
 * from whenReady without bootstrapping).
 */
export function enforceSingleInstance(host: SingleInstanceHost, onSecondInstance: () => void): boolean {
  const gotLock = host.requestSingleInstanceLock();
  if (!gotLock) {
    host.quit();
    return false;
  }
  host.onSecondInstance(onSecondInstance);
  return true;
}
