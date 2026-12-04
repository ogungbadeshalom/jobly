import { app, BrowserWindow, ipcMain, dialog } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';
import { ResumeStore } from './resume-store';
import { parseResumeFile } from './resume-file';
import { ApprovalStore } from './approvals';
import { ApplyStore, ReviewPayload } from './apply-queue';
import { LearnedAnswerStore } from './learned-answers';
import { ApplyAgent } from './apply-agent';
import { ProfileData, deriveFirstLastName } from './field-mapping';
import { deriveProfile } from './resume-parse';
import { isJobIntent, deriveSearchKeywords, ParsedResumeLite } from './job-search';
import { startMockJobPond, shouldUseMockJobPond, MockJobPond } from './mock-jobpond';
import { registerJobPondHandlers } from '../jobpond/ipc.js';

let store: ChatStore | null = null;
let resumeStore: ResumeStore | null = null;
let approvals: ApprovalStore | null = null;
let applyStore: ApplyStore | null = null;
let learned: LearnedAnswerStore | null = null;
let agent: ApplyAgent | null = null;
let mockPond: MockJobPond | null = null;
let lastJobs: { jobs: unknown[] } | null = null;
let lastReview: ReviewPayload | null = null;
let lastSearchKeywords: string[] | null = null;

/** The locally parsed resume feeds both slice #3 IPC and slice #4 ranking. */
function getParsedResumeLite(): ParsedResumeLite | null {
  const p = resumeStore!.get();
  return p ? { title: p.title, skills: p.skills, summary: p.summary, text: p.text } : null;
}

/**
 * Slice #4 search pipeline: same contract as src/jobpond/ipc.js — search with
 * keywords only, then rank against the locally parsed resume.
 */
async function searchJobPond(params: { keywords: string[] }): Promise<{ jobs: unknown[] }> {
  const { searchJobs } = await import('../jobpond/client.js');
  const { rankJobs } = await import('../jobpond/fit-score.js');
  const base = process.env.JOBLY_JOBPOND_URL || 'http://127.0.0.1:8787';
  const jobs = await searchJobs(base, params);
  const parsedResume = getParsedResumeLite();
  if (!parsedResume) {
    return { jobs: jobs.map((job) => ({ ...job, fit: null })) };
  }
  return { jobs: rankJobs(parsedResume, jobs) };
}

/** Local resume + parsed profile → what the field mapper consumes. */
function getProfileData(): ProfileData | null {
  const p = resumeStore!.get();
  if (!p) return null;
  // Contact details come from re-running extraction over the stored text so
  // resumes saved before contact extraction still populate name/email/phone.
  const contact = deriveProfile(p.text);
  const { firstName, lastName } = deriveFirstLastName({ name: contact.name });
  return {
    title: p.title,
    skills: p.skills,
    summary: p.summary,
    name: contact.name || undefined,
    firstName,
    lastName,
    email: contact.email || undefined,
    phone: contact.phone || undefined,
    // slice #3 stores the original upload next to the db so the agent can
    // attach it to file inputs
    resumePath: p.fileName ? path.join(app.getPath('userData'), p.fileName) : undefined
  };
}

async function initStore(): Promise<void> {
  const userData = app.getPath('userData');
  store = await ChatStore.create(path.join(userData, 'jobly.db'));
  resumeStore = await ResumeStore.create(path.join(userData, 'resume.db'));
  approvals = await ApprovalStore.create(path.join(userData, 'approvals.db'));
  applyStore = await ApplyStore.create(path.join(userData, 'apply.db'));
  learned = await LearnedAnswerStore.create(path.join(userData, 'learned.db'));
  agent = new ApplyAgent({
    applyStore,
    getProfile: getProfileData,
    learnedLookup: (q) => learned!.lookup(q),
    onReview: (payload) => {
      lastReview = payload;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('apply:review', payload);
      }
    },
    onStateChange: () => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('apply:queue', applyStore!.list());
      }
    }
  });
  // QA blocker #4: mock mode is the default when no JobPond URL is configured,
  // so a fresh install works offline. Explicit JOBLY_JOBPOND_MOCK=0 opts out
  // (e.g. when JOBLY_JOBPOND_URL will be injected later at runtime).
  if (shouldUseMockJobPond(process.env)) {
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
      // electron-vite emits the preload as ESM (.mjs); a .js path here makes
      // Electron reject it under "type": "module" → blank window (QA bug 1)
      preload: path.join(__dirname, '../preload/index.mjs'),      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  // QA blocker #2: register the main window so the apply agent can never
  // navigate it — the agent only ever touches its own hidden BrowserWindow.
  agent?.setForbiddenWindowIds([win.id]);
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
    const base = path.basename(filePath);
    // Copy the resume into userData so the review payload's resume path
    // always points at a file the app owns (the original may move/disappear,
    // and the apply agent needs a stable local path).
    const destPath = path.join(app.getPath('userData'), base);
    await fs.promises.copyFile(filePath, destPath);
    const profile = await parseResumeFile(filePath);
    const saved = resumeStore!.save(profile, base);
    return { ok: true, profile: saved };
  });

  ipcMain.handle('resume:get', () => resumeStore!.get());

  ipcMain.handle('resume:clear', () => {
    resumeStore!.clear();
    return { ok: true };
  });

  registerJobPondHandlers(ipcMain, {
    jobPondBaseUrl: process.env.JOBLY_JOBPOND_URL || 'http://127.0.0.1:8787',
    getParsedResume: () => getParsedResumeLite()
  });

  ipcMain.handle('chat:send', (e, conversationId: number, text: string) => {
    // Slice #4: when the user asks for jobs, derive keywords and search
    // JobPond; the renderer shows the results in the review modal via the
    // 'jobs:results' event.
    if (isJobIntent(text)) {
      const keywords = deriveSearchKeywords(text, getParsedResumeLite());
      lastSearchKeywords = keywords;
      // The jobpond:search handler was registered on ipcMain below; invoke it
      // directly through its stored handler so no renderer round-trip is needed.
      // Errors must not look like zero results: pass the reason through so the
      // renderer can show an error + retry instead of an empty modal.
      const result = searchJobPond({ keywords })
        .catch((err: unknown) => ({
          error: err instanceof Error ? err.message : String(err)
        }))
        .then((r) => {
          if ('jobs' in (r as { jobs?: unknown[] })) lastJobs = r as { jobs: unknown[] };
          else lastJobs = null;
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

  // Retry a failed JobPond search with the same keywords; re-sends
  // 'jobs:results' (success or a fresh error) to the requesting window.
  ipcMain.handle('jobs:retry', (e) => {
    if (!lastSearchKeywords) return { ok: false };
    const keywords = lastSearchKeywords;
    const result = searchJobPond({ keywords })
      .then((r) => {
        lastJobs = r;
        return r;
      })
      .catch((err: unknown) => ({
        error: err instanceof Error ? err.message : String(err)
      }))
      .then((r) => {
        lastJobs = 'jobs' in (r as { jobs?: unknown[] })
          ? (r as { jobs: unknown[] })
          : null;
        if (!e.sender.isDestroyed()) e.sender.send('jobs:results', r);
        return r;
      });
    void result;
    return { ok: true };
  });


  ipcMain.handle('jobs:approve', (_e, job) => {
    approvals!.approve(job);
    return { ok: true };
  });

  ipcMain.handle('jobs:approvals', () => approvals!.list());

  ipcMain.handle('jobs:unapprove', (_e, jobId: string) => {
    approvals!.remove(jobId);
    return { ok: true };
  });

  // ── Slice #5: apply-er ────────────────────────────────────────────────
  ipcMain.handle('apply:start', async () => {
    // Move slice #4 approvals into the apply queue (one job at a time).
    for (const a of approvals!.list()) {
      applyStore!.enqueue({
        id: a.job_id,
        title: a.title,
        company: a.company,
        url: a.url,
        source: a.source
      });
    }
    const next = applyStore!.queued()[0];
    if (next) void agent!.processJob(next.job_id);
    return { ok: true, started: !!next };
  });

  ipcMain.handle('apply:queue', () => applyStore!.list());

  ipcMain.handle('apply:submit', (_e, jobId: string) => {
    return agent!.submit(jobId);
  });

  // Retry a failed application: failed -> queued, then immediately process it.
  ipcMain.handle('apply:retry', (_e, jobId: string) => {
    const row = applyStore!.setState(jobId, 'queued');
    void agent!.processJob(jobId);
    return { ok: true, row };
  });

  ipcMain.handle('apply:learn', (_e, question: string, answer: string) => {
    learned!.save(question, answer);
    return { ok: true };
  });

  ipcMain.handle('apply:answers', () => learned!.list());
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
  approvals?.close();
  applyStore?.close();
  learned?.close();
  void agent?.close();
  if (mockPond) void mockPond.close();
  if (process.platform !== 'darwin') app.quit();
});
