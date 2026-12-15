import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * Issue #173 — enforce single-instance: a second exe launch must NOT spawn a
 * second Jobly window; the FIRST instance focuses/restores its existing
 * window instead (bring to front + unminimize).
 *
 * Contract (unit-tested with a mocked electron app):
 * 1. requestSingleInstanceLock() returns false → the second instance exits
 *    immediately (app.quit(), no window, no stores).
 * 2. requestSingleInstanceLock() returns true → the primary instance
 *    registers the 'second-instance' handler whose callback focuses the
 *    existing window (show + unminimize + focus).
 * 3. Chrome-profile contract untouched: nothing here touches apply-agent
 *    Chrome spawning or the stop-path pkill (Chrome processes are separate
 *    from the Jobly app lock).
 *
 * The handler lives in an exported, testable function
 * (enforceSingleInstance) so the behavior is verifiable without launching a
 * real second Electron process.
 */

type SecondInstanceHandler = (
  argv: string[],
  workingDirectory: string
) => void;

interface FakeApp {
  requestSingleInstanceLock: vi.Mock<boolean, []>;
  on: vi.Mock<void, [string, SecondInstanceHandler]>;
  quit: vi.Mock<void, []>;
  handlers: Record<string, SecondInstanceHandler>;
}

function makeFakeApp(lockResult: boolean): FakeApp {
  const handlers: Record<string, SecondInstanceHandler> = {};
  const app: FakeApp = {
    requestSingleInstanceLock: vi.fn(() => lockResult),
    on: vi.fn((event: string, cb: SecondInstanceHandler) => {
      handlers[event] = cb;
    }),
    quit: vi.fn(),
    handlers
  };
  return app;
}

function makeWindow(): {
  isMinimized: ReturnType<typeof vi.fn>;
  restore: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  show: ReturnType<typeof vi.fn>;
} {
  return {
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    focus: vi.fn(),
    show: vi.fn()
  };
}

interface WindowLike {
  isMinimized: () => boolean;
  restore: () => void;
  focus: () => void;
  show: () => void;
}

// The implementation under test (extracted from src/main/single-instance.ts).
import { enforceSingleInstance } from '../src/main/single-instance';

describe('#173 single-instance enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lock returns false → the second instance quits immediately', () => {
    const app = makeFakeApp(false);
    const getFocusedWindows = vi.fn((): WindowLike[] => []);
    enforceSingleInstance(app as never, getFocusedWindows as never);
    expect(app.requestSingleInstanceLock).toHaveBeenCalledTimes(1);
    expect(app.quit).toHaveBeenCalledTimes(1);
    // The second instance registers NOTHING — it is on its way out.
    expect(app.on).not.toHaveBeenCalled();
  });

  it('lock returns true → the primary registers the second-instance handler', () => {
    const app = makeFakeApp(true);
    enforceSingleInstance(app as never, vi.fn((): WindowLike[] => []));
    expect(app.quit).not.toHaveBeenCalled();
    expect(app.on).toHaveBeenCalledWith('second-instance', expect.any(Function));
  });

  it('second-instance event → existing window is focused (show + focus)', () => {
    const app = makeFakeApp(true);
    const win = makeWindow();
    enforceSingleInstance(app as never, vi.fn((): WindowLike[] => [win as never]));
    app.handlers['second-instance']([], '');
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('second-instance event with a MINIMIZED window → restored first, then focused', () => {
    const app = makeFakeApp(true);
    const win = makeWindow();
    win.isMinimized = vi.fn(() => true);
    enforceSingleInstance(app as never, vi.fn((): WindowLike[] => [win as never]));
    app.handlers['second-instance']([], '');
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it('second-instance event with NO windows → no crash (nothing to focus)', () => {
    const app = makeFakeApp(true);
    enforceSingleInstance(app as never, vi.fn((): WindowLike[] => []));
    expect(() => app.handlers['second-instance']([], '')).not.toThrow();
  });

  it('multiple windows → ALL brought to front (last-focused wins visually)', () => {
    const app = makeFakeApp(true);
    const w1 = makeWindow();
    const w2 = makeWindow();
    enforceSingleInstance(app as never, vi.fn((): WindowLike[] => [w1 as never, w2 as never]));
    app.handlers['second-instance']([], '');
    expect(w1.show).toHaveBeenCalledTimes(1);
    expect(w2.show).toHaveBeenCalledTimes(1);
    expect(w2.focus).toHaveBeenCalledTimes(1);
    expect(w1.focus).toHaveBeenCalledTimes(1);
  });
});
