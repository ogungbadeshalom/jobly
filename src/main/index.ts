import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';
import { ApprovalStore } from './approvals';
import { isJobIntent, deriveSearchKeywords, ParsedResumeLite } from './job-search';
import { startMockJobPond, MockJobPond } from './mock-jobpond';

let store: ChatStore | null = null;
let approvals: ApprovalStore | null = null;
let mockPond: MockJobPond | null = null;
let parsedResume: ParsedResumeLite | null = null;
let lastJobs: { jobs: unknown[] } | null = null;

/**
 * Slice #4 search pipeline: same contract as src/jobpond/ipc.js — search with
 * keywords only, then rank against the locally parsed resume.
 */
async function searchJobPond(params: { keywords: string[] }): Promise<{ jobs: unknown[] }> {
  const { searchJobs } = await import('../jobpond/client.js');
  const { rankJobs } = await import('../jobpond/fit-score.js');
  const base = process.env.JOBLY_JOBPOND_URL || 'http://127.0.0.1:8787';
  const jobs = await searchJobs(base, params);
  if (!parsedResume) {
    return { jobs: jobs.map((job) => ({ ...job, fit: null })) };
  }
  return { jobs: rankJobs(parsedResume, jobs) };
}

async function initStore(): Promise<void> {
  const userData = app.getPath('userData');
  store = await ChatStore.create(path.join(userData, 'jobly.db'));
  approvals = await ApprovalStore.create(path.join(userData, 'approvals.db'));
  if (process.env.JOBLY_JOBPOND_MOCK === '1') {
    mockPond = await startMockJobPond();
    process.env.JOBLY_JOBPOND_URL = mockPond.url;
  }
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

  ipcMain.handle('chat:send', (e, conversationId: number, text: string) => {
    // Slice #4: when the user asks for jobs, derive keywords and search
    // JobPond; the renderer shows the results in the review modal via the
    // 'jobs:results' event.
    if (isJobIntent(text)) {
      const keywords = deriveSearchKeywords(text, parsedResume);
      // The jobpond:search handler was registered on ipcMain below; invoke it
      // directly through its stored handler so no renderer round-trip is needed.
      const result = searchJobPond({ keywords })
        .catch(() => null)
        .then((r) => {
          lastJobs = r;
          if (!e.sender.isDestroyed()) e.sender.send('jobs:results', r);
          return r;
        });
      void result;
    }
    return handleChatSend(store!, conversationId, text, {
      onDelta: (convId, delta) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send('chat:delta', convId, delta);
        }
      }
    });
  });

  ipcMain.handle('jobs:latest', () => lastJobs);

  ipcMain.handle('jobs:approve', (_e, job) => {
    approvals!.approve(job);
    return { ok: true };
  });

  ipcMain.handle('jobs:approvals', () => approvals!.list());

  ipcMain.handle('jobs:unapprove', (_e, jobId: string) => {
    approvals!.remove(jobId);
    return { ok: true };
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
  approvals?.close();
  if (mockPond) void mockPond.close();
  if (process.platform !== 'darwin') app.quit();
});
