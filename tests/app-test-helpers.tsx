import React from 'react';
import { beforeEach } from 'vitest';
import type { JoblyApi } from '../src/preload/index';
import App from '../src/renderer/App';

/**
 * Shared test harness for rendering App without Electron: installs a fake
 * window.jobly API. Tests can override individual methods via
 * __setApiOverride.
 */

type Api = Record<string, (...args: unknown[]) => unknown>;

const baseApi: Api = {
  listConversations: () => Promise.resolve([]),
  createConversation: () => Promise.resolve({ id: 1, title: '' }),
  loadConversation: () => Promise.resolve({ conversation: { id: 1, title: '' }, messages: [] }),
  sendMessage: () => Promise.resolve({ assistant: { role: 'assistant', content: 'ok' }, user: { role: 'user', content: '' } }),
  getResume: () => Promise.resolve(null),
  uploadResume: () => Promise.resolve({ ok: true }),
  clearResume: () => Promise.resolve({ ok: true }),
  onJobResults: () => () => {},
  onApplyQueue: () => () => {},
  onApplyReview: () => () => {},
  onDelta: () => () => {},
  getApplyQueue: () => Promise.resolve([]),
  approveJob: () => Promise.resolve({ ok: true }),
  startApply: () => Promise.resolve({ ok: true, started: false }),
  submitApplication: () => Promise.resolve({ ok: true }),
  retryApplication: () => Promise.resolve({ ok: true }),
  learnAnswer: () => Promise.resolve({ ok: true }),
  // auto-update (BUG-4 port): banner hidden by default in tests
  getUpdateState: () => Promise.resolve({ status: 'idle' }),
  onUpdateState: () => () => {},
  onDismissUpdate: () => () => {},
  installUpdate: () => Promise.resolve({ ok: true }),
  dismissUpdate: () => Promise.resolve({ ok: true })
};

let overrides: Api = {};

export function __setApiOverride(patch: Api): void {
  overrides = { ...overrides, ...patch };
}

export function resetApiOverrides(): void {
  overrides = {};
}

// Installed at module load (jsdom window is per-file here); tests add
// overrides via __setApiOverride before rendering.
function installFakeApi(): void {
  const w = globalThis as unknown as { window?: Record<string, unknown>; Element?: { prototype: Record<string, unknown> } };
  if (!w.window) w.window = {};
  // jsdom does not implement Element.scrollTo
  if (w.Element && !w.Element.prototype.scrollTo) {
    w.Element.prototype.scrollTo = () => {};
  }
  (w.window as { jobly: unknown }).jobly = new Proxy({} as JoblyApi, {
    get: (_t, prop: string) => (...args: unknown[]) => {
      const fn = overrides[prop] ?? baseApi[prop];
      if (!fn) throw new Error(`no fake jobly impl for ${prop}`);
      return fn(...args);
    }
  });
}
installFakeApi();

export function renderApp(): React.ReactElement {
  return React.createElement(App);
}

export { App };
