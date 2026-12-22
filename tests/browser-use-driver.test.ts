import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * browser-use sidecar driver (C-Hybrid Phase 2, owner-approved sidecar):
 * the TS driver spawns the Python sidecar (or, in tests, the Node mock at
 * tests/fixtures/mock-sidecar.js speaking the same JSON-lines protocol) and
 * multiplexes closed-vocabulary ops over stdio. NO LLM loop anywhere on the
 * path — asserted by the source-scan at the bottom.
 */

const MOCK = join(__dirname, 'fixtures', 'mock-sidecar.cjs');
const nodeBin = process.execPath;

let driverMod: typeof import('../src/main/drivers/browser-use-driver');
beforeAll(async () => {
  driverMod = await import('../src/main/drivers/browser-use-driver');
});

afterEach(() => {
  delete process.env.JOBBY_BROWSER_USE_SIDECAR;
  delete process.env.JOBBY_BROWSER_USE_SIDECAR_CMD;
});

async function mockDriver() {
  // Sidecar path points at a .js file → the driver must run it with the
  // current node (dev/test path; production uses the PyInstaller .exe).
  process.env.JOBBY_BROWSER_USE_SIDECAR = MOCK;
  const d = driverMod.createBrowserUseDriver();
  return d;
}

describe('browser-use sidecar driver', () => {
  it('reports its sidecar path (env override wins)', () => {
    process.env.JOBBY_BROWSER_USE_SIDECAR = 'C:/x/sidecar.exe';
    expect(driverMod.sidecarPath()).toBe('C:/x/sidecar.exe');
    delete process.env.JOBBY_BROWSER_USE_SIDECAR;
    expect(driverMod.sidecarPath()).toMatch(/browser-use-sidecar/);
  });

  it('health probe: available when the sidecar responds to ping', async () => {
    const r = await driverMod.probeSidecar({
      cmd: nodeBin,
      args: [MOCK],
      timeoutMs: 10_000
    });
    expect(r.available).toBe(true);
    expect(r.version).toBe('mock-1.0.0');
  });

  it('health probe: unavailable when the binary does not exist', async () => {
    const r = await driverMod.probeSidecar({ cmd: 'Z:/nope/missing.exe' });
    expect(r.available).toBe(false);
    expect(r.reason).toMatch(/missing|not found/i);
  });

  it('health probe: unavailable when the process never answers', async () => {
    const r = await driverMod.probeSidecar({
      cmd: nodeBin,
      args: ['-e', 'process.stdin.resume()'],
      timeoutMs: 500
    });
    expect(r.available).toBe(false);
    expect(r.reason).toMatch(/health|timed out|no response/i);
  });

  it('newPage → goto → url round-trips through the sidecar', async () => {
    const d = await mockDriver();
    const page = await d.newPage();
    await page.goto('https://example.com/jobs');
    expect(page.url()).toBe('https://example.com/jobs');
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1);
    const shot = await page.screenshot();
    expect(shot.length).toBeGreaterThan(0);
    expect(shot.toString('utf8')).toBe('mock-png');
    await d.close();
  });

  it('evaluate passes script + arg and returns the sidecar result', async () => {
    const d = await mockDriver();
    const page = await d.newPage();
    const r = await page.evaluate('(doc) => document.title', 'arg-value');
    expect(r).toEqual({ script: '(doc) => document.title', arg: 'arg-value', url: 'about:blank' });
    await d.close();
  });

  it('locator ops: count, first, nth, nested locator, click, fill, attribute, texts, evaluateAll', async () => {
    const d = await mockDriver();
    const page = await d.newPage();
    const loc = page.locator('#email');
    expect(await loc.count()).toBe(1);
    const first = loc.first();
    const nth = loc.nth(2);
    const nested = loc.locator('input');
    expect(await nested.count()).toBe(1);
    await first.click({ timeout: 1000 });
    await nth.fill('me@example.com');
    expect(await loc.getAttribute('name')).toBe('mock-attr');
    expect(await loc.allTextContents()).toEqual(['mock-text']);
    expect(await loc.evaluate('(el) => el.id', 7)).toEqual({ selector: '#email', arg: 7 });
    expect(await loc.evaluateAll('(els) => els', null)).toEqual([{ selector: '#email' }]);
    await d.close();
  });

  it('locator errors surface as rejections with the sidecar message', async () => {
    const d = await mockDriver();
    const page = await d.newPage();
    const loc = page.locator('[data-x="unclickable"]');
    await expect(loc.click()).rejects.toThrow(/unclickable/);
    const none = page.locator('.none-matching');
    expect(await none.count()).toBe(0);
    await d.close();
  });

  it('sidecar crash rejects in-flight requests; the driver restarts on the next op', async () => {
    const d = await mockDriver();
    const page = await d.newPage();
    // Ask the mock to exit(1) mid-session.
    const crashed = (page as unknown as { crash?: () => Promise<unknown> });
    // crash is issued through the internal request channel:
    await expect(
      (d as unknown as { requestForTest: (op: string) => Promise<unknown> }).requestForTest('crash')
    ).rejects.toThrow(/crashed|exited/i);
    // A subsequent page op must transparently respawn the sidecar.
    const page2 = await d.newPage();
    await page2.goto('https://example.com/after-crash');
    expect(page2.url()).toBe('https://example.com/after-crash');
    await d.close();
  });

  it('close() shuts the sidecar down (shutdown op, then process exit)', async () => {
    const d = await mockDriver();
    await d.newPage();
    await d.close();
    // Second close is a no-op, not a throw.
    await d.close();
  });

  it('source scan: TS driver + sidecar never open an LLM loop (closed vocabulary)', () => {
    const ts = readFileSync(
      join(__dirname, '..', 'src', 'main', 'drivers', 'browser-use-driver.ts'),
      'utf8'
    );
    const py = readFileSync(
      join(__dirname, '..', 'browser-use-sidecar', 'sidecar', 'main.py'),
      'utf8'
    );
    // No agent-loop / LLM client imports or open-ended "decide next action"
    // prompts may exist on either side of the bridge.
    for (const [name, src] of [['ts driver', ts], ['sidecar', py]] as const) {
      expect(src, name).not.toMatch(/\bAgent\s*\(/);
      expect(src, name).not.toMatch(/from\s+['"]browser-use['"]/);
      expect(src, name).not.toMatch(/import\s+browser_use/);
      // NOTE: no bare /\bllm\b/ term here — the driver's own "NO LLM" safety
      // comments (required below) would trip it. The real targets are the
      // LLM client names.
      expect(src, name).not.toMatch(/openai|anthropic|gemini|ChatOpenAI/i);
      expect(src, name).toMatch(/NO LLM|no LLM|closed[- ]vocabulary/i);
    }
  });

  it('the shipped protocol docs match the implemented ops', () => {
    const readme = readFileSync(
      join(__dirname, '..', 'browser-use-sidecar', 'README.md'),
      'utf8'
    );
    // Every op the TS driver can send is documented.
    const ops = [
      'health', 'open', 'navigate', 'evaluate', 'waitForLoadState',
      'waitForTimeout', 'screenshot', 'closePage', 'locator',
      'locatorCount', 'locatorFirst', 'locatorNth', 'locatorLocator',
      'locatorClick', 'locatorFill', 'locatorPress', 'locatorSelectOption',
      'locatorSetInputFiles', 'locatorGetAttribute', 'locatorAllTextContents',
      'locatorEvaluate', 'locatorEvaluateAll', 'shutdown'
    ];
    for (const op of ops) expect(readme, `op ${op} documented`).toContain(`\`${op}\``);
  });
});
