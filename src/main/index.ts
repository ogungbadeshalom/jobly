import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';
import { ResumeStore } from './resume-store';
import { parseResumeFile } from './resume-file';
import { registerJobPondHandlers } from '../jobpond/ipc.js';

let store: ChatStore | null = null;
let resumeStore: ResumeStore | null = null;

async function initStore(): Promise<void> {
  const userData = app.getPath('userData');
  store = await ChatStore.create(path.join(userData, 'jobly.db'));
  resumeStore = await ResumeStore.create(path.join(userData, 'resume.db'));
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1100,
    height: 750,
    title: 'Jobly',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  return win;
}

function registerIpc(): void {
  if (!store) throw new Error('store not initialized');

  ipcMain.handle('conversations:list', () => store!.listConversations());
  ipcMain.handle('conversations:create', (_e, title?: string) => store!.createConversation(title));
  ipcMain.handle('conversations:load', (_e, id: number) => ({
    conversation: store!.getConversation(id),
    messages: store!.loadMessages(id)
  }));

  ipcMain.handle('resume:upload', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Upload resume',
      filters: [
        { name: 'Resume', extensions: ['pdf', 'docx', 'txt'] },
        { name: 'All files', extensions: ['*'] }
      ],
      properties: ['openFile']
    });
    if (result.canceled || result.filePaths.length === 0) return { ok: false };
    const filePath = result.filePaths[0];
    const profile = await parseResumeFile(filePath);
    const saved = resumeStore!.save(profile, path.basename(filePath));
    return { ok: true, profile: saved };
  });

  ipcMain.handle('resume:get', () => resumeStore!.get());

  ipcMain.handle('resume:clear', () => {
    resumeStore!.clear();
    return { ok: true };
  });

  registerJobPondHandlers(ipcMain, {
    jobPondBaseUrl: process.env.JOBLY_JOBPOND_URL || 'http://127.0.0.1:8787',
    getParsedResume: () => {
      const p = resumeStore!.get();
      return p ? { title: p.title, skills: p.skills, summary: p.summary, text: p.text } : null;
    }
  });

  ipcMain.handle('chat:send', (e, conversationId: number, text: string) => {
    return handleChatSend(store!, conversationId, text, {
      onDelta: (convId, delta) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send('chat:delta', convId, delta);
        }
      }
    });
  });
}

app.whenReady().then(async () => {
  await initStore();
  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  store?.close();
  resumeStore?.close();
  if (process.platform !== 'darwin') app.quit();
});
