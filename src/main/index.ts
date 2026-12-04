import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';

let store: ChatStore | null = null;

async function initStore(): Promise<void> {
  store = await ChatStore.create(path.join(app.getPath('userData'), 'jobly.db'));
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
  if (process.platform !== 'darwin') app.quit();
});
