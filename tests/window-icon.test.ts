import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Issue #184 — no Jobly icon on the Windows taskbar.
 *
 * The packaged exe carried an icon (electron-builder win.icon) but the
 * BrowserWindow was created WITHOUT an `icon` option, so the running
 * window/taskbar entry fell back to the generic Electron icon.
 *
 * Contract: the main-process window creation passes the app icon
 * (resources/icon.png) to the BrowserWindow constructor, and the icon file
 * actually exists in the packaged resources.
 */

const mainSrc = readFileSync(
  join(__dirname, '..', 'src', 'main', 'index.ts'),
  'utf8'
);

describe('#184 taskbar icon', () => {
  it('BrowserWindow is created with an explicit icon', () => {
    expect(mainSrc).toMatch(/icon:\s*[\w.]+/);
  });

  it('the icon path points at the bundled resources icon', () => {
    const m = mainSrc.match(/icon:\s*([\w.()'"\/\\-]+)/);
    expect(m).not.toBeNull();
    const expr = m![1];
    // The icon must reference the resources dir (packaged via extraResources)
    expect(/resources/.test(expr) || /__dirname/.test(expr)).toBe(true);
  });

  it('the icon file exists in the repo resources', () => {
    const png = readFileSync(
      join(__dirname, '..', 'resources', 'icon.png')
    );
    // PNG signature
    expect(png[0]).toBe(0x89);
    expect(png.toString('ascii', 1, 4)).toBe('PNG');
  });
});
