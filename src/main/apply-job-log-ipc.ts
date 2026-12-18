// Issue #231 — per-job log export IPC. Own module (same additive-only
// pattern as learned-portability-ipc.ts): save dialog + .txt write.
// Read-only evidence — export never mutates the buffer.

import { ipcMain, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import { formatJobLogText, type JobLogEntry } from './apply-job-logs';

export function registerApplyJobLogHandlers(
  getEntries: (jobId: string) => JobLogEntry[]
): void {
  ipcMain.handle('apply:export-job-log', async (_e, jobId: string, title: string) => {
    const id = String(jobId ?? '');
    const entries = getEntries(id);
    const win = BrowserWindow.getAllWindows()[0];
    const res = await dialog.showSaveDialog(win, {
      title: 'Export job log',
      defaultPath: `jobly-job-log-${id}.txt`,
      filters: [{ name: 'Text', extensions: ['txt'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, formatJobLogText(id, String(title ?? ''), entries), 'utf8');
    return { ok: true, path: res.filePath, count: entries.length };
  });
}
