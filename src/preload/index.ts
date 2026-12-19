import { contextBridge, ipcRenderer } from 'electron';

const api = {
  listConversations: () => ipcRenderer.invoke('conversations:list'),
  createConversation: (title?: string) => ipcRenderer.invoke('conversations:create', title),
  loadConversation: (id: number) => ipcRenderer.invoke('conversations:load', id),
  sendMessage: (conversationId: number, text: string) =>
    ipcRenderer.invoke('chat:send', conversationId, text),
  onDelta: (cb: (conversationId: number, delta: string) => void) => {
    const listener = (_e: unknown, convId: number, delta: string) => cb(convId, delta);
    ipcRenderer.on('chat:delta', listener);
    return () => ipcRenderer.removeListener('chat:delta', listener);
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
  startApply: () => ipcRenderer.invoke('apply:start'),
  getApplyQueue: () => ipcRenderer.invoke('apply:queue'),
  submitApplication: (jobId: string) => ipcRenderer.invoke('apply:submit', jobId),
  retryApplication: (jobId: string) => ipcRenderer.invoke('apply:retry', jobId),
  learnAnswer: (question: string, answer: string) =>
    ipcRenderer.invoke('apply:learn', question, answer),
  listLearnedAnswers: () => ipcRenderer.invoke('apply:answers'),
  onApplyQueue: (cb: (rows: unknown) => void) => {
    const listener = (_e: unknown, rows: unknown) => cb(rows);
    ipcRenderer.on('apply:queue', listener);
    return () => ipcRenderer.removeListener('apply:queue', listener);
  },
  onApplyReview: (cb: (payload: unknown) => void) => {
    const listener = (_e: unknown, payload: unknown) => cb(payload);
    ipcRenderer.on('apply:review', listener);
    return () => ipcRenderer.removeListener('apply:review', listener);
  },
  // ── Auto-update (BUG-4 port) ───────────────────────────────────────────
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
