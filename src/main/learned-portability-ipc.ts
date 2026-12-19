// Issue #156 — IPC surface for learned-answers export/import.
//
// Kept in its OWN module (not index.ts) so the two registration lines are
// additive-only: other sessions are actively editing index.ts (#169 merge
// batch). Handlers use the existing app dialog for the file pickers.

import { ipcMain, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import { exportLearnedAnswers, importLearnedAnswers } from './learned-portability';
import type { LearnedAnswerStore } from './learned-answers';

export function registerLearnedPortabilityHandlers(
  learned: LearnedAnswerStore
): void {
  ipcMain.handle('learned:export', async () => {
    const win = BrowserWindow.getAllWindows()[0];
    const res = await dialog.showSaveDialog(win, {
      title: 'Export learned answers',
      defaultPath: 'jobly-learned-answers.json',
      filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    const doc = exportLearnedAnswers(learned);
    fs.writeFileSync(res.filePath, JSON.stringify(doc, null, 2), 'utf8');
    return { ok: true, path: res.filePath, count: doc.answers.length };
  });

  ipcMain.handle('learned:import', async () => {
    const win = BrowserWindow.getAllWindows()[0];
    const res = await dialog.showOpenDialog(win, {
      title: 'Import learned answers',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile']
    });
    if (res.canceled || res.filePaths.length === 0) return { ok: false, canceled: true };
    try {
      const raw = fs.readFileSync(res.filePaths[0], 'utf8');
      const doc = JSON.parse(raw);
      const result = importLearnedAnswers(learned, doc);
      return result;
    } catch (err) {
      // malformed JSON / unreadable file — rejected cleanly, store untouched
      return { ok: false, imported: 0, skippedExisting: 0, error: String((err as Error).message) };
    }
  });
}
