import { contextBridge, ipcRenderer } from 'electron';

const api = {
  listConversations: () => ipcRenderer.invoke('conversations:list'),
  createConversation: (title?: string) => ipcRenderer.invoke('conversations:create', title),
  loadConversation: (id: number) => ipcRenderer.invoke('conversations:load', id),
  deleteConversation: (id: number) => ipcRenderer.invoke('conversations:delete', id),
  renameConversation: (id: number, title: string) =>
    ipcRenderer.invoke('conversations:rename', id, title),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  sendMessage: (conversationId: number, text: string) =>
    ipcRenderer.invoke('chat:send', conversationId, text),
  // v0.4.0 plan card: Proceed starts the run; Cancel is a no-op with a message.
  proceedPlan: (planId?: string, opts?: { profileId?: string; conversationId?: number }) =>
    ipcRenderer.invoke('chat:plan', { action: 'proceed', planId, ...(opts ?? {}) }),
  cancelPlan: (planId?: string, opts?: { profileId?: string; conversationId?: number }) =>
    ipcRenderer.invoke('chat:plan', { action: 'cancel', planId, ...(opts ?? {}) }),
  onDelta: (cb: (conversationId: number, delta: string) => void) => {
    const listener = (_e: unknown, convId: number, delta: string) => cb(convId, delta);
    ipcRenderer.on('chat:delta', listener);
    return () => ipcRenderer.removeListener('chat:delta', listener);
  },
  onChatStatus: (cb: (text: string) => void) => {
    const listener = (_e: unknown, text: string) => cb(text);
    ipcRenderer.on('chat:status', listener);
    return () => ipcRenderer.removeListener('chat:status', listener);
  },
  uploadResume: () => ipcRenderer.invoke('resume:upload'),
  getResume: () => ipcRenderer.invoke('resume:get'),
  clearResume: () => ipcRenderer.invoke('resume:clear'),
  onJobResults: (cb: (results: unknown) => void) => {
    const listener = (_e: unknown, results: unknown) => cb(results);
    ipcRenderer.on('jobs:results', listener);
    return () => ipcRenderer.removeListener('jobs:results', listener);
  },
  getLatestJobs: () => ipcRenderer.invoke('jobs:latest'),
  retryJobSearch: () => ipcRenderer.invoke('jobs:retry'),
  approveJob: (job: unknown) => ipcRenderer.invoke('jobs:approve', job),
  listApprovals: () => ipcRenderer.invoke('jobs:approvals'),
  unapproveJob: (jobId: string) => ipcRenderer.invoke('jobs:unapprove', jobId),
  // slice #5: apply-er
  startApply: (opts?: { profileId?: string }) => ipcRenderer.invoke('apply:start', opts),
  // Issue #153: named Chrome profile registry
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (name: string, seedFromUserProfile: boolean) =>
    ipcRenderer.invoke('profiles:create', name, seedFromUserProfile),
  deleteProfile: (id: string) => ipcRenderer.invoke('profiles:delete', id),
  getLastUsedProfile: () => ipcRenderer.invoke('profiles:last-used'),
  getApplyQueue: () => ipcRenderer.invoke('apply:queue'),
  getAnalytics: () => ipcRenderer.invoke('analytics:get'),
  // Issue #340 (defect B): is an apply run actually live (control table
  // autopilot on)? The renderer seeds runLive from this at startup so stale
  // overlays from a previous session can never reappear after a relaunch.
  getRunLive: () => ipcRenderer.invoke('apply:run-live'),
  // Actify replication §1.4-1: last run's counts recovered from the JSONL
  // ledger in userData — survives a renderer reload.
  getRunOutcomes: () => ipcRenderer.invoke('apply:get-run-outcomes'),
  // Approve-inverted queue: toggle the "don't apply" exclusion flag.
  toggleExcluded: (jobId: string, excluded: boolean) =>
    ipcRenderer.invoke('apply:toggle-excluded', jobId, excluded),
  submitApplication: (jobId: string, answers?: Record<string, string>) =>
    ipcRenderer.invoke('apply:submit', jobId, answers ?? {}),
  cancelApplication: (jobId: string) => ipcRenderer.invoke('apply:cancel', jobId),
  // PR-C: resolve an UNKNOWN_SUBMIT row — auto-verify (page + inbox) or an
  // explicit user outcome.
  verifyUnknownSubmit: (jobId: string) => ipcRenderer.invoke('apply:verify', jobId),
  resolveUnknownSubmit: (jobId: string, outcome: 'submitted' | 'not-applied') =>
    ipcRenderer.invoke('apply:resolve-unknown', jobId, outcome),
  // Issue #172: global stop — cancel the current job and all queued jobs.
  cancelAllApplications: () => ipcRenderer.invoke('apply:cancel-all'),
  retryApplication: (jobId: string) => ipcRenderer.invoke('apply:retry', jobId),
  // Issue #188: remove a failed/cancelled row from the queue entirely.
  removeApplication: (jobId: string) => ipcRenderer.invoke('apply:remove-row', jobId),
  // Issue #457: correct a submitted row — owner-confirmed by reason, the
  // audit trail records the claim + the correction, and the listing becomes
  // re-queueable.
  correctApplication: (jobId: string, reason: string) =>
    ipcRenderer.invoke('apply:correct-row', jobId, reason),
  learnAnswer: (question: string, answer: string) =>
    ipcRenderer.invoke('apply:learn', question, answer),
  listLearnedAnswers: () => ipcRenderer.invoke('apply:answers'),
  deleteLearnedAnswer: (id: number) => ipcRenderer.invoke('apply:learned-delete', id),
  // Issue #156: learned-answers export/import (portability).
  exportLearnedAnswers: () => ipcRenderer.invoke('learned:export'),
  importLearnedAnswers: () => ipcRenderer.invoke('learned:import'),
  // v8 QA D3: fired after every successful learned-answer save/delete so the
  // remembered-answers panel can re-fetch (chat-driven saves leave it stale).
  onLearnedSaved: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('apply:learned', listener);
    return () => ipcRenderer.removeListener('apply:learned', listener);
  },
  onApplyQueue: (cb: (rows: unknown) => void) => {
    const listener = (_e: unknown, rows: unknown) => cb(rows);
    ipcRenderer.on('apply:queue', listener);
    return () => ipcRenderer.removeListener('apply:queue', listener);
  },
  // Batch 2: {runId, chatId} of the chat-bound run (null when no run live).
  onRunChat: (cb: (run: unknown) => void) => {
    const listener = (_e: unknown, run: unknown) => cb(run);
    ipcRenderer.on('apply:run-chat', listener);
    return () => ipcRenderer.removeListener('apply:run-chat', listener);
  },
  // Issue #367: fired when the control-plane stop transaction commits — the
  // renderer finalizes still-"running" chat activity rows on it.
  onRunStopped: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('apply:run-stopped', listener);
    return () => ipcRenderer.removeListener('apply:run-stopped', listener);
  },
  // Issue #560: a main-process-initiated assistant message (the plain-words
  // run report) lands in the conversation it belongs to.
  onAssistantMessage: (
    cb: (payload: { conversationId: number; message: { role: string; content: string } }) => void
  ) => {
    const listener = (
      _e: unknown,
      payload: { conversationId: number; message: { role: string; content: string } }
    ) => cb(payload);
    ipcRenderer.on('chat:assistant-message', listener);
    return () => ipcRenderer.removeListener('chat:assistant-message', listener);
  },
  onApplyReview: (cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('apply:review', listener);
    return () => ipcRenderer.removeListener('apply:review', listener);
  },
  // Issue #123: human-in-the-loop blocker modal (CAPTCHA / OTP timeout).
  onApplyBlocker: (cb: (blocker: unknown) => void) => {
    const listener = (_e: unknown, blocker: unknown) => cb(blocker);
    ipcRenderer.on('apply:blocker', listener);
    return () => ipcRenderer.removeListener('apply:blocker', listener);
  },
  continueAfterBlocker: (jobId: string) =>
    ipcRenderer.invoke('apply:blocker-continue', jobId),
  // Final batch: run-card visibility gate for needs-you notifications, and
  // the notification-click → focus + re-attach broadcast.
  setRunAttached: (attached: boolean) => ipcRenderer.send('apply:run-attached', attached),
  onReattach: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('apply:reattach', listener);
    return () => ipcRenderer.removeListener('apply:reattach', listener);
  },
  // Actify replication §1.4-2: re-show unresolved blocker modals after a
  // reload — the registry lives in main and persists to userData.
  getOutstandingBlockers: () => ipcRenderer.invoke('apply:get-outstanding-blockers'),
  // Feature 5 (Actify replication): per-job log — backfill + live stream.
  getJobLog: (jobId: string) => ipcRenderer.invoke('apply:get-job-log', jobId),
  onJobLog: (cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('apply:job-log', listener);
    return () => ipcRenderer.removeListener('apply:job-log', listener);
  },
  // ── v2: Settings page + onboarding ───────────────────────────────────
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setProfile: (fields: Record<string, string>) =>
    ipcRenderer.invoke('settings:setProfile', fields),
  saveSettingsAnswer: (question: string, answer: string) =>
    ipcRenderer.invoke('settings:saveAnswer', question, answer),
  // C.Q ("Commonly Asked Questions") pairs — 8th settings tab.
  saveCqPair: (question: string, answer: string) =>
    ipcRenderer.invoke('settings:saveCqPair', question, answer),
  deleteCqPair: (id: number) => ipcRenderer.invoke('settings:deleteCqPair', id),
  deleteSettingsAnswer: (id: number) => ipcRenderer.invoke('settings:deleteAnswer', id),
  setEmailConfig: (config: Record<string, unknown>) =>
    ipcRenderer.invoke('settings:setEmail', config),
  clearEmailConfig: () => ipcRenderer.invoke('settings:clearEmail'),
  // ── Issue #114: email inbox watching ─────────────────────────────────
  emailAccounts: () => ipcRenderer.invoke('email:accounts'),
  emailAddAccount: (account: Record<string, unknown>) =>
    ipcRenderer.invoke('email:add-account', account),
  emailRemoveAccount: (id: string) => ipcRenderer.invoke('email:remove-account', id),
  emailTestConnection: (config: Record<string, unknown>) =>
    ipcRenderer.invoke('email:test-connection', config),
  emailFeed: (accountId: string) => ipcRenderer.invoke('email:feed', accountId),
  emailMarkSeen: (id: number) => ipcRenderer.invoke('email:mark-seen', id),
  emailPollNow: () => ipcRenderer.invoke('email:poll-now'),
  // Issue #154: interview scan (read-only IMAP → queue 'interview' flips).
  interviewScan: () => ipcRenderer.invoke('interview:scan'),
  onEmailFeedUpdated: (cb: (accountId: string) => void) => {
    const listener = (_e: unknown, accountId: string) => cb(accountId);
    ipcRenderer.on('email:feed-updated', listener);
    return () => ipcRenderer.removeListener('email:feed-updated', listener);
  },
  setOnboardingStatus: (status: string) =>
    ipcRenderer.invoke('settings:setOnboardingStatus', status),
  // ── v1.0 licensing (docs/DESIGN-auth-and-licensing.md) ─────────────────
  licenseStatus: () => ipcRenderer.invoke('license:status'),
  activateLicense: (token: string) => ipcRenderer.invoke('license:activate', token),
  deactivateLicense: () => ipcRenderer.invoke('license:deactivate'),
  seedOnboardingAnswers: (answers: Array<{ question: string; answer: string }>) =>
    ipcRenderer.invoke('settings:seedAnswers', answers),
  setPreference: (key: string, value: unknown) =>
    ipcRenderer.invoke('settings:setPreference', key, value),
  getPreference: (key: string) => ipcRenderer.invoke('settings:getPreference', key),
  // Issue #157: memory gateway status line (Settings → Preferences).
  getMemoryStatus: () => ipcRenderer.invoke('memory:status'),
  // Issue #264: single-click complete reset — wipes ALL chat + user/application
  // data (chats, apply queue + history, resume, profile, learned answers,
  // email accounts + access, preferences, local run logs). The renderer shows
  // exactly this list in the confirm before calling it.
  wipeAllData: () => ipcRenderer.invoke('settings:wipeAll'),
  // Legacy channel — now delegates to the same full wipe.
  resetSettings: () => ipcRenderer.invoke('settings:resetAll'),
  checkApplyGate: () => ipcRenderer.invoke('apply:gate'),
  // Round 3: agent activity — subscribe returns the current snapshot, then
  // 'agent-activity:event' streams sanitized events in real time.
  getAgentActivitySnapshot: () => ipcRenderer.invoke('agent-activity:subscribe'),
  onAgentActivity: (cb: (event: unknown) => void) => {
    const listener = (_e: unknown, event: unknown) => cb(event);
    ipcRenderer.on('agent-activity:event', listener);
    return () => ipcRenderer.removeListener('agent-activity:event', listener);
  },
  // Open an ATS link in the user's default browser (Chrome) via the OS shell
  openExternal: (url: string) => ipcRenderer.invoke('open-external', url),
  // ── Auto-update (v0.3.3) ───────────────────────────────────────────────
  getUpdateState: () => ipcRenderer.invoke('update:get-state'),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  onUpdateState: (cb: (state: unknown) => void) => {
    const listener = (_e: unknown, state: unknown) => cb(state);
    ipcRenderer.on('update:state', listener);
    return () => ipcRenderer.removeListener('update:state', listener);
  },
  // User choice: explicit-consent install ("Restart to update") and banner
  // dismissal ("Not now" — never forces).
  installUpdate: () => ipcRenderer.invoke('update:install'),
  dismissUpdate: () => ipcRenderer.invoke('update:dismiss'),
  onDismissUpdate: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('update:dismissed', listener);
    return () => ipcRenderer.removeListener('update:dismissed', listener);
  }
};

export type JoblyApi = typeof api;

contextBridge.exposeInMainWorld('jobly', api);
