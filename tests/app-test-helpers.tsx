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
  deleteConversation: () => Promise.resolve({ ok: true }),
  renameConversation: () => Promise.resolve({ ok: true }),
  getAppVersion: () => Promise.resolve('0.0.0-test'),
  sendMessage: () => Promise.resolve({ assistant: { role: 'assistant', content: 'ok' }, user: { role: 'user', content: '' } }),
  proceedPlan: () => Promise.resolve({ ok: true, started: true, queued: 0, message: 'Started' }),
  cancelPlan: () => Promise.resolve({ ok: true, message: 'Cancelled — nothing was started.' }),
  getResume: () => Promise.resolve(null),
  uploadResume: () => Promise.resolve({ ok: true }),
  clearResume: () => Promise.resolve({ ok: true }),
  onJobResults: () => () => {},
  // Phase-1 batch 2: run-card timeline subscription
  onRunChat: () => () => {},
  // Issue #367: main broadcasts the stop epoch transaction; App finalizes
  // still-running chat activity rows on it.
  onRunStopped: () => () => {},
  onApplyQueue: () => () => {},
  onApplyReview: () => () => {},
  onDelta: () => () => {},
  onChatStatus: () => () => {},
  // Round 3: agent activity
  getAgentActivitySnapshot: () => Promise.resolve([]),
  onAgentActivity: () => () => {},
  getApplyQueue: () => Promise.resolve([]),
  // Issue #340 (defect B): main's control-table run-live gate.
  getRunLive: () => Promise.resolve({ live: true }),
  // Actify replication §1.4-1: durable run-outcomes ledger — App recovers
  // the last run's counts from the ledger on launch.
  getRunOutcomes: () => Promise.resolve(null),
  approveJob: () => Promise.resolve({ ok: true }),
  startApply: () => Promise.resolve({ ok: true, started: false }),
  // Issue #153: named Chrome profile registry
  listProfiles: () => Promise.resolve([]),
  createProfile: () => Promise.resolve({ ok: true, profile: null }),
  deleteProfile: () => Promise.resolve({ ok: true }),
  getLastUsedProfile: () => Promise.resolve({ profileId: null, session: null }),
  submitApplication: () => Promise.resolve({ ok: true }),
  cancelApplication: () => Promise.resolve({ ok: true }),
  // Issue #172: global stop
  cancelAllApplications: () => Promise.resolve({ ok: true, cancelled: 0 }),
  retryApplication: () => Promise.resolve({ ok: true }),
  learnAnswer: () => Promise.resolve({ ok: true }),
  listLearnedAnswers: () => Promise.resolve([]),
  // Issue #154: interview scan
  interviewScan: () => Promise.resolve({ ok: true, classified: [], reviewList: [], flipped: [] }),
  deleteLearnedAnswer: () => Promise.resolve({ ok: true }),
  onLearnedSaved: () => () => {},
  getSettings: () =>
    Promise.resolve({
      profile: { name: '', email: '', phone: '', location: '' },
      answers: [],
      emailConfigured: false,
      email: null,
      onboardingStatus: 'completed',
      prefs: { showApplyBrowser: null, chromeProfile: null }
    }),
  setProfile: () => Promise.resolve({ ok: true }),
  saveSettingsAnswer: () => Promise.resolve({ ok: true }),
  deleteSettingsAnswer: () => Promise.resolve({ ok: true }),
  setEmailConfig: () => Promise.resolve({ ok: true }),
  clearEmailConfig: () => Promise.resolve({ ok: true }),
  // Issue #114: inbox watch
  emailAccounts: () => Promise.resolve([]),
  emailAddAccount: () => Promise.resolve({ ok: true }),
  emailRemoveAccount: () => Promise.resolve({ ok: true }),
  emailTestConnection: () => Promise.resolve({ ok: true }),
  emailFeed: () => Promise.resolve([]),
  emailMarkSeen: () => Promise.resolve({ ok: true }),
  emailPollNow: () => Promise.resolve([]),
  onEmailFeedUpdated: () => () => {},
  // Issue #123: blocker modal (CAPTCHA / OTP timeout)
  onApplyBlocker: () => () => {},
  continueAfterBlocker: () => Promise.resolve({ ok: true }),
  // Phase-1 final batch: detach pill + notification gate
  setRunAttached: () => undefined,
  onReattach: () => () => {},
  // Actify replication §1.4-2: persisted outstanding-blocker registry —
  // App re-shows unresolved blockers on launch.
  getOutstandingBlockers: () => Promise.resolve([]),
  // Feature 5 (Actify replication): per-job log
  getJobLog: () => Promise.resolve([]),
  onJobLog: () => () => {},
  setOnboardingStatus: () => Promise.resolve({ ok: true }),
  seedOnboardingAnswers: () => Promise.resolve({ ok: true }),
  setPreference: () => Promise.resolve({ ok: true }),
  getPreference: () => Promise.resolve(null),
  // Issue #157: memory gateway status
  getMemoryStatus: () =>
    Promise.resolve({ enabled: false, url: '', lastSyncOk: null, lastSyncAt: null, localCount: 0 }),
  resetSettings: () => Promise.resolve({ ok: true }),
  // Issue #264: single-click complete reset
  wipeAllData: () => Promise.resolve({ ok: true, cancelled: 0 }),
  checkApplyGate: () => Promise.resolve({ ok: true }),
  // Auto-update (v0.3.3)
  getUpdateState: () => Promise.resolve({ status: 'idle' }),
  checkForUpdates: () => Promise.resolve({ ok: true, state: { status: 'idle' } }),
  onUpdateState: () => () => {},
  // User choice (v0.3.3): banner actions + dismissal broadcast
  installUpdate: () => Promise.resolve({ ok: true }),
  dismissUpdate: () => Promise.resolve({ ok: true }),
  onDismissUpdate: () => () => {},
  // Issue #523: the key-activation gate. Default: gate NOT enforcing, no
  // activation — the app "unlocked" so existing App tests keep rendering.
  licenseStatus: () =>
    Promise.resolve({
      gateEnabled: false,
      activated: false,
      license: null,
      trial: null,
      publicKeyConfigured: false
    }),
  activateLicense: () => Promise.resolve({ ok: true }),
  deactivateLicense: () => Promise.resolve({ ok: true }),
  // Analytics layer (axis 4, PR 2): the default fake returns the EMPTY
  // payload — the modal's new sections hide entirely (the no-data design),
  // so existing App tests need no override for it.
  applyAnalytics: () =>
    Promise.resolve({ byPlatform: {}, totalAttempts: 0, failureReasons: [] })
};

let overrides: Api = {};
let callLog: string[] = [];

function logged(name: string, fn: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  return (...args: unknown[]) => {
    callLog.push([name, ...args.map((a) => String(a))].join(':'));
    return fn(...args);
  };
}

/** Issue #172 tests: last call to a fake API method, "name:arg1:arg2". */
export function __lastApiCall(pattern: string): string | undefined {
  return callLog.filter((c) => c.startsWith(pattern)).pop();
}

export function __setApiOverride(patch: Api): void {
  overrides = {
    ...overrides,
    ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, logged(k, v)]))
  };
}

export function resetApiOverrides(): void {
  overrides = {};
  callLog = [];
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
      callLog.push([prop, ...args.map((a) => String(a))].join(':'));
      return fn(...args);
    }
  });
}
installFakeApi();

export function renderApp(): React.ReactElement {
  return React.createElement(App);
}

export { App };
