import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * B2 / B3 / B5 / B6 / F1 regressions. B2's runtime behavior (broadcast →
 * preload listener → renderer refetch) is already covered by
 * tests/v8-qa-remembered-refresh.test.tsx; these pin the wiring contract so
 * a refactor cannot silently disconnect it.
 */

const mainSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
const preloadSrc = readFileSync(join(__dirname, '..', 'src', 'preload', 'index.ts'), 'utf8');
const appSrc = readFileSync(join(__dirname, '..', 'src', 'renderer', 'App.tsx'), 'utf8');
const htmlSrc = readFileSync(join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');

describe('B2 — apply:learned reaches the renderer', () => {
  it('main broadcasts apply:learned after saves', () => {
    expect(mainSrc).toContain("send('apply:learned'");
  });
  it('preload exposes onLearnedSaved on the window.jobly bridge', () => {
    expect(preloadSrc).toContain("ipcRenderer.on('apply:learned'");
    expect(preloadSrc).toContain('onLearnedSaved');
  });
  it('App bumps learnedRefreshKey when the event fires', () => {
    expect(appSrc).toMatch(/onLearnedSaved\?\.\(\(\) =>/);
    expect(appSrc).toMatch(/setLearnedRefreshKey\(\(k\) => k \+ 1\)/);
  });
});

describe('B3 — only ONE apply:learned-delete registration', () => {
  it('the duplicate registration is gone', () => {
    const count = (mainSrc.match(/ipcMain\.handle\('apply:learned-delete'/g) ?? []).length;
    expect(count).toBe(1);
    // the surviving one still broadcasts so the panel refetches after delete
    expect(mainSrc).toMatch(
      /ipcMain\.handle\('apply:learned-delete'[\s\S]{0,600}?send\('apply:learned'/
    );
  });
});

describe('B5 — CSP allows review screenshots without loosening default-src', () => {
  it('img-src includes blob: and data:; default-src stays self-only', () => {
    const csp = htmlSrc.match(/Content-Security-Policy[^>]*content="([^"]+)"/)?.[1] ?? '';
    expect(csp).toMatch(/default-src\s+'self'/);
    expect(csp).toMatch(/img-src[^;]*blob:/);
    expect(csp).toMatch(/img-src[^;]*data:/);
    expect(csp).toMatch(/img-src[^;]*'self'/);
    expect(csp).not.toMatch(/default-src[^;]*(http|blob:|data:)/);
  });
});

describe('B6 — App refreshes resume state after resume:upload resolves', () => {
  it('re-reads the store via getResume after the upload IPC resolves', () => {
    // the success path must call getResume() — not trust only the returned payload
    expect(appSrc).toMatch(
      /if \(result\?\.ok\) \{[\s\S]{0,400}?window\.jobly\.getResume\(\)/
    );
  });
});

describe('F1 — chat status line when the JobPond fetch fails and mock fallback activates', () => {
  it('the search pipeline narrates the fallback into chat:status', () => {
    expect(mainSrc).toContain('⚠️ Job feed unreachable — showing sample data');
    // it must be emitted through the onStatus channel (which the chat:send
    // handler wires to chat:status) — i.e. inside the `pipeline` callback
    expect(mainSrc).toMatch(
      /const pipeline = async[\s\S]{0,2200}Job feed unreachable/
    );
  });
});
