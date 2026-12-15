import { describe, it, expect, vi } from 'vitest';
import {
  enforceSingleInstance,
  focusExistingWindow,
  type SingleInstanceHost,
  type FocusableWindow
} from '../src/main/single-instance';

/**
 * Issue #173 — enforce single instance: a second exe launch must NOT spawn a
 * duplicate app. The FIRST instance gets Electron's `second-instance` event
 * and brings its existing window to the front.
 *
 * The logic lives in src/main/single-instance.ts with Electron's surface
 * injected (host + window array) so it is unit-testable without loading the
 * electron module (whose value import breaks under plain node/vitest — the
 * packaged-bugs class of regression).
 *
 * Contract (acceptance criteria):
 * - requestSingleInstanceLock() === false → host.quit() called, no
 *   second-instance subscription (the second instance exits immediately).
 * - lock granted → second-instance handler registered; firing it calls the
 *   focus handler (restore + show + focus on the existing window).
 * - focusExistingWindow: minimized → restore+show+focus; normal → show+focus;
 *   no windows → no throw, no calls.
 * - No regression: apply-agent's Chrome spawning and the chrome-profile pkill
 *   contract are untouched (Chrome is a separate process, not app instances).
 */

function makeHost(lockResult: boolean) {
  const calls: string[] = [];
  let secondInstanceCb: (() => void) | null = null;
  const host: SingleInstanceHost = {
    requestSingleInstanceLock: () => {
      calls.push('lock');
      return lockResult;
    },
    onSecondInstance: (cb) => {
      calls.push('subscribe');
      secondInstanceCb = cb;
    },
    quit: () => {
      calls.push('quit');
    }
  };
  return {
    host,
    calls,
    fireSecondInstance: () => secondInstanceCb?.()
  };
}

function makeWindow(opts: { minimized: boolean }) {
  const calls: string[] = [];
  const win: FocusableWindow = {
    isMinimized: () => {
      calls.push('isMinimized');
      return opts.minimized;
    },
    restore: () => {
      calls.push('restore');
    },
    show: () => {
      calls.push('show');
    },
    focus: () => {
      calls.push('focus');
    }
  };
  return { win, calls };
}

describe('enforceSingleInstance (#173)', () => {
  it('lock granted → subscribes to second-instance, does NOT quit, returns true', () => {
    const { host, calls } = makeHost(true);
    const focus = vi.fn();
    const got = enforceSingleInstance(host, focus);
    expect(got).toBe(true);
    expect(calls).toEqual(['lock', 'subscribe']);
    expect(calls).not.toContain('quit');
  });

  it('lock denied → quits immediately, does NOT subscribe, returns false', () => {
    const { host, calls, fireSecondInstance } = makeHost(false);
    const focus = vi.fn();
    const got = enforceSingleInstance(host, focus);
    expect(got).toBe(false);
    expect(calls).toEqual(['lock', 'quit']);
    // no subscription happened — firing is a no-op
    expect(() => fireSecondInstance()).not.toThrow();
    expect(focus).not.toHaveBeenCalled();
  });

  it('second-instance event fires → focus handler called (first instance focuses its window)', () => {
    const { host, fireSecondInstance } = makeHost(true);
    const focus = vi.fn();
    enforceSingleInstance(host, focus);
    fireSecondInstance();
    expect(focus).toHaveBeenCalledTimes(1);
  });
});

describe('focusExistingWindow (#173)', () => {
  it('minimized window → restore, show, focus', () => {
    const { win, calls } = makeWindow({ minimized: true });
    focusExistingWindow([win]);
    expect(calls).toEqual(['isMinimized', 'restore', 'show', 'focus']);
  });

  it('normal window → show + focus, no restore', () => {
    const { win, calls } = makeWindow({ minimized: false });
    focusExistingWindow([win]);
    expect(calls).toEqual(['isMinimized', 'show', 'focus']);
  });

  it('no windows (all closed) → no throw, no interaction', () => {
    expect(() => focusExistingWindow([])).not.toThrow();
  });
});

describe('#173 wiring + no-regression (source-level, packaged-bugs pattern)', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { join } = require('node:path') as typeof import('node:path');
  const indexSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'index.ts'), 'utf8');
  const agentSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'apply-agent.ts'), 'utf8');
  const modSrc = readFileSync(join(__dirname, '..', 'src', 'main', 'single-instance.ts'), 'utf8');

  it('main index enforces the single-instance lock', () => {
    expect(indexSrc).toContain('enforceSingleInstance');
    expect(indexSrc).toMatch(/requestSingleInstanceLock/);
  });

  it('main index gates the app bootstrap on the lock (second instance never bootstraps)', () => {
    // whenReady must return early when the lock was denied
    expect(indexSrc).toMatch(/if \(!gotLock\) return;/);
  });

  it('single-instance module has NO electron value import (packaged-bugs class)', () => {
    expect(modSrc).not.toMatch(/from\s+['"]electron['"]/);
  });

  it('apply-agent untouched: chrome-profile pkill stop-path contract intact', () => {
    // the single-instance lock is app-level; Chrome spawning must be unaffected
    expect(agentSrc).toContain('chrome-profile');
    expect(modSrc).not.toMatch(/chrome|pkill|child_process/);
  });
});
