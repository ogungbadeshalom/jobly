/**
 * security-3 (issue #25): main-window navigation guards.
 *
 * The renderer never loads remote content by design; these guards keep one
 * future bug (a target=_blank link, a stray loadURL) from breaking that.
 * Pure over minimal structural types so they are testable without Electron.
 */

/** True when the URL is the app's own page (dev server or packaged file). */
export function isAppOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'file:') return true;
    const dev = process.env.VITE_DEV_SERVER_URL;
    if (dev) return u.origin === new URL(dev).origin;
    // packaged: no dev server — any http(s) navigation is remote content
    return false;
  } catch {
    return false;
  }
}

/**
 * Attach the guards to a window's webContents:
 * - window.open / target=_blank → denied (nothing remote should pop a window)
 * - will-navigate away from the app's own origin → blocked
 */
export function installMainWindowNavGuards(webContents: {
  on: (event: string, listener: (e: { preventDefault(): void }, url: string) => void) => void;
  setWindowOpenHandler: (
    handler: (details: { url: string }) => { action: 'deny' | 'allow' }
  ) => void;
}): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (e, url) => {
    if (!isAppOrigin(url)) e.preventDefault();
  });
}
