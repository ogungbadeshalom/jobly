import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHROME_EXE_CANDIDATES,
  EDGE_EXE_CANDIDATES,
  findBrowserExecutable,
  buildCdpLaunchArgs,
  browserLabelFor,
  pickFreePort,
  copyProfileSnapshot,
  waitForCdpEndpoint
} from '../src/main/apply-agent';

/**
 * B1 — the apply agent must attach to the user's REAL browser over CDP:
 * we spawn chrome.exe (or msedge fallback) ourselves with a minimal flag set
 * (random loopback --remote-debugging-port, --user-data-dir profile snapshot,
 * --no-first-run), then chromium.connectOverCDP to it. No
 * --enable-automation, no viewport emulation, no Playwright-owned launch.
 */

const src = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');

describe('B1 — apply agent attaches to a real browser over CDP', () => {
  // C-Hybrid Phase 1: the CDP-attach launcher was extracted into the driver
  // module — these invariants follow the code there; behavior is unchanged.
  const driverSrc = readFileSync(
    join(__dirname, '..', 'src', 'main', 'drivers', 'cdp-driver.ts'),
    'utf8'
  );

  it('uses chromium.connectOverCDP instead of launchPersistentContext', () => {
    expect(driverSrc).toContain('connectOverCDP');
    expect(driverSrc).not.toContain('launchPersistentContext');
    expect(src).toContain('connectOverCDP'); // doc header keeps naming the mechanism
    expect(src).not.toContain('launchPersistentContext');
  });

  it('spawns the browser executable itself (node child_process)', () => {
    expect(driverSrc).toMatch(/from\s+['"]node:child_process['"]/);
    expect(driverSrc).toContain('spawn(');
  });

  it('candidate paths cover both Chrome install dirs plus the Edge fallback', () => {
    expect(CHROME_EXE_CANDIDATES).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
    expect(CHROME_EXE_CANDIDATES).toContain('C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe');
    expect(EDGE_EXE_CANDIDATES.some((p) => p.includes('msedge.exe'))).toBe(true);
  });

  it('finds the first existing candidate and reports null when none exist', () => {
    const exists = (p: string) => p.includes('(x86)');
    expect(findBrowserExecutable(exists)).toContain('(x86)');
    expect(findBrowserExecutable(() => false)).toBeNull();
  });

  it('launch flags are minimal: no --enable-automation, no window/viewport emulation', () => {
    const args = buildCdpLaunchArgs(9223, 'C:\\ud');
    expect(args).toContain('--remote-debugging-port=9223');
    expect(args).toContain('--user-data-dir=C:\\ud');
    expect(args).toContain('--no-first-run');
    expect(args.some((a) => a.includes('enable-automation'))).toBe(false);
    expect(args.some((a) => a.includes('window-size') || a.includes('viewport'))).toBe(false);
  });

  it('PR-G: the single approved automation-flag mitigation is present, no --enable-automation, no headless', () => {
    for (const showBrowser of [true, false]) {
      const args = buildCdpLaunchArgs(9223, 'C:\\ud', { showBrowser });
      expect(args).toContain('--disable-blink-features=AutomationControlled');
      expect(args.some((a) => a === '--enable-automation' || a.includes('enable-automation'))).toBe(false);
      expect(args.some((a) => a.includes('headless'))).toBe(false);
    }
  });

  it('issue (user directive v0.3.8): spawned Chrome opens DIRECTLY to the apply-profile window', () => {
    // --profile-directory pins the snapshot's own Default profile inside the
    // dedicated --user-data-dir, so the spawned process never activates or
    // restores the user's default-profile window (their Chrome runs under a
    // different user-data-dir — no process-singleton handoff).
    const args = buildCdpLaunchArgs(9223, 'C:\\ud');
    expect(args).toContain('--profile-directory=Default');
  });

  it('issue #150: visible-mode launch adds --start-maximized and no background flags', () => {
    const args = buildCdpLaunchArgs(9223, 'C:\\ud', { showBrowser: true });
    expect(args).toContain('--start-maximized');
    // Visible mode must not include window-automation flags.
    expect(args.some((a) => a.includes('headless'))).toBe(false);
    expect(args.some((a) => a.includes('enable-automation'))).toBe(false);
  });

  it('issue #150: default (setting unset) is VISIBLE per the original design', () => {
    const args = buildCdpLaunchArgs(9223, 'C:\\ud');
    expect(args).toContain('--start-maximized');
  });

  it('issue #150: buildCdpLaunchArgs stays minimal in both modes', () => {
    for (const showBrowser of [true, false]) {
      const args = buildCdpLaunchArgs(9223, 'C:\\ud', { showBrowser });
      expect(args).toContain(`--remote-debugging-port=9223`);
      expect(args).toContain('--user-data-dir=C:\\ud');
      expect(args).toContain('--no-first-run');
      expect(args.some((a) => a.includes('enable-automation'))).toBe(false);
    }
  });

  it('labels the browser for the chat status line', () => {
    expect(browserLabelFor('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')).toBe('Chrome');
    expect(browserLabelFor('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe')).toBe('Edge');
  });

  it('pickFreePort hands back a boundable loopback port', async () => {
    const port = await pickFreePort();
    expect(port).toBeGreaterThan(0);
    expect(port).toBeLessThan(65536);
  });

  it('copies Local State + Default as a profile snapshot; tolerates a missing source', () => {
    const srcDir = mkdtempSync(join(tmpdir(), 'jobly-cdp-src-'));
    const destDir = join(srcDir, 'dest');
    writeFileSync(join(srcDir, 'Local State'), '{}');
    expect(copyProfileSnapshot(srcDir, destDir)).toBe(true);
    expect(existsSync(join(destDir, 'Local State'))).toBe(true);
    expect(copyProfileSnapshot(join(srcDir, 'missing'), destDir)).toBe(false);
  });

  it('issue #340 (defect A): profile snapshot strips window_placement so Chrome never spawns minimized', () => {
    // Chrome restores its saved window placement from Local State — if the
    // user's own Chrome was minimized when snapshotted, the spawned window
    // comes up IsIconic=True ("no Chrome pops up"). The snapshot must drop
    // window_placement so --start-maximized wins.
    const srcDir = mkdtempSync(join(tmpdir(), 'jobly-340-src-'));
    const destDir = join(srcDir, 'dest');
    writeFileSync(
      join(srcDir, 'Local State'),
      JSON.stringify({ window_placement: { maximized: false, is_iconic: true }, other: 1 })
    );
    expect(copyProfileSnapshot(srcDir, destDir)).toBe(true);
    const state = JSON.parse(readFileSync(join(destDir, 'Local State'), 'utf8')) as Record<string, unknown>;
    expect(state.window_placement).toBeUndefined();
    expect(state.other).toBe(1);
  });

  it('waitForCdpEndpoint returns false for a dead endpoint instead of hanging', async () => {
    expect(await waitForCdpEndpoint('http://127.0.0.1:1', 400)).toBe(false);
  });
});

describe('#149/#150 — visibility preference flows to launch args (issue #169 bug 3)', () => {
  it('default (no dep) is VISIBLE — the agent never runs a silent invisible browser', () => {
    // spawnAndConnect reads showBrowserPref() per launch; absent → true.
    const args = buildCdpLaunchArgs(9223, 'C:\\ud', {});
    expect(args).toContain('--start-maximized');
  });

  it('pref=false → no --start-maximized (the OFF toggle is honored per-run)', () => {
    const args = buildCdpLaunchArgs(9223, 'C:\\ud', { showBrowser: false });
    expect(args.some((a) => a.includes('start-maximized'))).toBe(false);
    // CDP args still present either way — the automation contract is untouched.
    expect(args).toContain('--remote-debugging-port=9223');
    expect(args).toContain('--user-data-dir=C:\\ud');
  });
});
