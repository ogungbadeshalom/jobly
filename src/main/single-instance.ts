// Issue #173 — enforce single-instance for the Jobly app.
//
// A second exe double-click must never spawn a second Jobly window.
// Electron's app.requestSingleInstanceLock() provides the lock: the second
// instance fails to acquire it and exits immediately; the FIRST instance
// receives the 'second-instance' event and brings its existing window(s) to
// front (restore if minimized, show, focus) so the user's double-click
// "opens" the app they already have.
//
// Chrome-profile contract untouched: the apply-agent's Chrome processes are
// separate from the Jobly app single-instance lock (they are spawned children
// with their own user-data-dirs, and the stop-path pkill targets Chrome, not
// Jobly). Nothing here touches agent spawning.
//
// Extracted into an exported function so the lock/quit/focus behavior is
// unit-testable with a mocked app (TDD, issue #173 acceptance 2).

interface ElectronAppLike {
  requestSingleInstanceLock(): boolean;
  on(event: 'second-instance', cb: (argv: string[], workingDirectory: string) => void): unknown;
  quit(): void;
}

interface WindowLike {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

/**
 * Acquire the single-instance lock. Returns true when THIS process is the
 * primary instance (lock acquired); false when another Jobly is already
 * running (this process should quit immediately — no window, no stores).
 */
export function enforceSingleInstance(
  app: ElectronAppLike,
  getAllWindows: () => WindowLike[]
): boolean {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    // Another instance holds the lock — this one exits before doing ANY
    // work (no stores, no windows, no agent).
    app.quit();
    return false;
  }

  // Primary instance: a second launch happened — surface the existing
  // window(s) instead of letting the user think the app didn't open.
  app.on('second-instance', () => {
    const windows = getAllWindows();
    for (const win of windows) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  return true;
}
