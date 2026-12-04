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
  clearResume: () => ipcRenderer.invoke('resume:clear')
};

export type JoblyApi = typeof api;

contextBridge.exposeInMainWorld('jobly', api);
