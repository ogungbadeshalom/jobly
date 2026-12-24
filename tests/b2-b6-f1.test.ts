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
    // #419: broadcasts go through safeSend (crash-safe) — pin the channel,
    // not the raw webContents.send transport.
    expect(mainSrc).toMatch(/safeSend\([\s\S]{0,80}'apply:learned'/);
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
      /ipcMain\.handle\('apply:learned-delete'[\s\S]{0,600}?safeSend\([\s\S]{0,80}'apply:learned'/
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

describe('B6 — resume UI lives in Settings, not the chat sidebar', () => {
  // The chat-side resume section was removed; App.tsx no longer uploads or
  // displays resume state. SettingsModal owns the upload + re-read flow.
  it('App.tsx no longer renders the resume card or upload flow', () => {
    expect(appSrc).not.toMatch(/resume-card|uploadResume|resume-btn/);
  });
  it('SettingsModal re-reads the store via getResume after the upload IPC resolves', () => {
    const settingsSrc = readFileSync(
      join(__dirname, '..', 'src', 'renderer', 'SettingsModal.tsx'),
      'utf8'
    );
    expect(settingsSrc).toMatch(/uploadResume/);
    expect(settingsSrc).toMatch(/window\.jobly\.getResume\(\)/);
  });
});

describe('F1 — search failure narration (REVOKED mock fallback, user directive v0.3.8)', () => {
  it('the search pipeline surfaces feed failure via onStatus — NO mock jobs injected', () => {
    // User directive (v0.3.8): the F1 mock fallback is GONE. A failed fetch
    // must surface an error (never silently replace with loopback fixture
    // jobs the agent would then target). The narration is the unreachable
    // line inside the `pipeline` callback. (Window widened for issue #273:
    // the fresh-match sweep block now precedes the search path in pipeline.)
    expect(mainSrc).not.toContain('buildMockJobs');
    expect(mainSrc).toContain('Job feed unreachable');
    expect(mainSrc).toMatch(
      /const pipeline = async[\s\S]{0,6000}Job feed unreachable/
    );
  });
});
