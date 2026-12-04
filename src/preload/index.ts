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
  approveJob: (job: unknown) => ipcRenderer.invoke('jobs:approve', job),
  listApprovals: () => ipcRenderer.invoke('jobs:approvals'),
  unapproveJob: (jobId: string) => ipcRenderer.invoke('jobs:unapprove', jobId)
};

export type JoblyApi = typeof api;

contextBridge.exposeInMainWorld('jobly', api);
