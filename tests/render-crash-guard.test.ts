import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const mainSrc = readFileSync(
  join(__dirname, '..', 'src', 'main', 'index.ts'),
  'utf8'
);

/**
 * Issue #419 — the renderer/CDP page target dropped 3× in one QA session
 * (real ATS round) and the app was left as a dead window: main process
 * Responding, renderer gone, user had to kill + relaunch.
 *
 * Contract:
 * 1. LOGGING: full render-process-gone / child-process-gone details
 *    (reason, exitCode, process type) are logged, so the next occurrence
 *    tells us exactly why (incl. whether the GPU process is involved).
 * 2. AUTO-RECOVERY: on render-process-gone the renderer is auto-reloaded
 *    instead of staying dead — state is persisted by the stores, so the
 *    user keeps everything.
 * 3. RUN SURVIVAL: a renderer drop during an active apply run must not
 *    kill the run — broadcasts to a crashed renderer must not throw out
 *    of the run's event path.
 */
import {
  installRenderCrashGuards,
  safeSend,
  type RenderCrashDeps
} from '../src/main/render-crash-guard';

type Listener = (...args: unknown[]) => void;

function makeWebContents() {
  const listeners = new Map<string, Listener[]>();
  const reload = vi.fn();
  return {
    reload,
    isCrashed: vi.fn(() => false),
    send: vi.fn(),
    _emit(event: string, ...args: unknown[]) {
      for (const l of listeners.get(event) ?? []) l(...args);
    },
    on: vi.fn((event: string, listener: Listener) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    })
  };
}

function makeWindow() {
  const wc = makeWebContents();
  return {
    webContents: wc,
    isDestroyed: vi.fn(() => false)
  };
}

function makeDeps(): RenderCrashDeps & { lines: string[] } {
  const lines: string[] = [];
  return { lines, log: (msg: string) => lines.push(msg) };
}

describe('#419 render crash guard — event wiring', () => {
  it('registers render-process-gone and child-process-gone listeners', () => {
    const win = makeWindow();
    installRenderCrashGuards(win as never);
    expect(win.webContents.on).toHaveBeenCalledWith(
      'render-process-gone',
      expect.any(Function)
    );
    expect(win.webContents.on).toHaveBeenCalledWith(
      'child-process-gone',
      expect.any(Function)
    );
  });
});

describe('#419 render crash guard — logging', () => {
  it('logs full render-process-gone details (reason + exitCode)', () => {
    const win = makeWindow();
    const deps = makeDeps();
    installRenderCrashGuards(win as never, deps);
    win.webContents._emit(
      'render-process-gone',
      { /* event */ },
      { reason: 'crashed', exitCode: -1073741819 }
    );
    const logged = deps.lines.join('\n');
    expect(logged).toContain('render-process-gone');
    expect(logged).toContain('crashed');
    expect(logged).toContain('-1073741819');
  });

  it('logs child-process-gone details (process type + reason + exitCode)', () => {
    const win = makeWindow();
    const deps = makeDeps();
    installRenderCrashGuards(win as never, deps);
    win.webContents._emit(
      'child-process-gone',
      { /* event */ },
      { type: 'GPU', reason: 'oom', exitCode: 1 }
    );
    const logged = deps.lines.join('\n');
    expect(logged).toContain('child-process-gone');
    expect(logged).toContain('GPU');
    expect(logged).toContain('oom');
    expect(logged).toContain('1');
  });
});

describe('#419 render crash guard — auto-recovery', () => {
  it('reloads the renderer on render-process-gone (crashed)', () => {
    const win = makeWindow();
    installRenderCrashGuards(win as never, makeDeps());
    win.webContents._emit(
      'render-process-gone',
      {},
      { reason: 'crashed', exitCode: -1 }
    );
    expect(win.webContents.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads on oom/abnormal-exit too, but not on clean-exit', () => {
    const win = makeWindow();
    installRenderCrashGuards(win as never, makeDeps());
    win.webContents._emit('render-process-gone', {}, { reason: 'oom', exitCode: 0 });
    win.webContents._emit('render-process-gone', {}, { reason: 'abnormal-exit', exitCode: 2 });
    expect(win.webContents.reload).toHaveBeenCalledTimes(2);
  });

  it('does not reload on clean-exit (window closed normally)', () => {
    const win = makeWindow();
    installRenderCrashGuards(win as never, makeDeps());
    win.webContents._emit('render-process-gone', {}, { reason: 'clean-exit', exitCode: 0 });
    expect(win.webContents.reload).not.toHaveBeenCalled();
  });

  it('a reload failure never propagates out of the crash handler', () => {
    const win = makeWindow();
    win.webContents.reload = vi.fn(() => {
      throw new Error('Object has been destroyed');
    });
    installRenderCrashGuards(win as never, makeDeps());
    expect(() =>
      win.webContents._emit('render-process-gone', {}, { reason: 'crashed', exitCode: -1 })
    ).not.toThrow();
  });
});

describe('#419 run survival — safeSend', () => {
  it('delivers to a healthy renderer', () => {
    const win = makeWindow();
    safeSend(win as never, 'apply:queue', { ok: true });
    expect(win.webContents.send).toHaveBeenCalledWith('apply:queue', { ok: true });
  });

  it('no-ops (does not throw) when the renderer is crashed mid-run', () => {
    const win = makeWindow();
    (win.webContents.isCrashed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    expect(() => safeSend(win as never, 'apply:queue', { ok: true })).not.toThrow();
    expect(win.webContents.send).not.toHaveBeenCalled();
  });

  it('swallows a send() throw from a destroyed/dying window', () => {
    const win = makeWindow();
    win.webContents.send = vi.fn(() => {
      throw new Error('Object has been destroyed');
    });
    expect(() => safeSend(win as never, 'apply:queue', { ok: true })).not.toThrow();
  });

  it('no-ops on a destroyed window', () => {
    const win = makeWindow();
    (win.isDestroyed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    safeSend(win as never, 'apply:queue', { ok: true });
    expect(win.webContents.send).not.toHaveBeenCalled();
  });
});

describe('#419 main process wiring', () => {
  it('createWindow installs the render crash guards', () => {
    // createWindow casts the BrowserWindow to the structural WindowLike.
    expect(mainSrc).toMatch(/installRenderCrashGuards\(win\b/);
  });

  it('apply run broadcasts go through safeSend, not raw webContents.send', () => {
    // A renderer drop during an ACTIVE run must not throw out of the run's
    // event path (index.ts apply callbacks) and kill the run.
    expect(mainSrc).not.toMatch(/win\.webContents\.send\(/);
    expect(mainSrc).toMatch(/safeSend\(BrowserWindow\.getAllWindows\(\), 'apply:queue'/);
  });
});
