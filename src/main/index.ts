import { app, BrowserWindow, ipcMain, dialog, screen as electronScreen } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';
import { ResumeStore } from './resume-store';
import { parseResumeFile } from './resume-file';
import { ApprovalStore, validateApprovalJob } from './approvals';
import { ApplyStore, ReviewPayload } from './apply-queue';
import { LearnedAnswerStore } from './learned-answers';
import { ApplyAgent } from './apply-agent';
import { ProfileData, deriveFirstLastName } from './field-mapping';
import { deriveProfile } from './resume-parse';
import { isJobIntent, deriveSearchKeywords, ParsedResumeLite } from './job-search';
import { installMainWindowNavGuards } from './window-guards';
import { startMockJobPond, shouldUseMockJobPond, MockJobPond } from './mock-jobpond';
import { registerJobPondHandlers } from '../jobpond/ipc.js';
import {
  UpdateService,
  buildReleasesFeedUrl,
  shouldRunUpdater,
  type UpdateState
} from './updater';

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
let updateService: UpdateService | null = null;
let updateState: UpdateState = { status: 'idle' };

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
  // Issue #23 (bugs-8): rows left 'filling'/'awaiting-review' by a previous
  // run are swept to 'failed' so they become retryable instead of stuck.
  const recovered = applyStore.recoverInterrupted();
  if (recovered.length > 0) {
    console.log(`apply queue: recovered ${recovered.length} interrupted application(s)`);
  }
  // Loopback URLs are session-scoped (the mock server's port dies with the
  // app, and NSIS upgrades preserve userData) — drop stale rows from a
  // previous session instead of surfacing dead queue entries.
  const swept = applyStore.sweepStaleLoopbackRows();
  if (swept.length > 0) {
    console.log(`apply queue: swept ${swept.length} stale loopback application(s)`);
  }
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
      // Issue #23 (bugs-8): chain to the next queued job once the current one
      // reaches a stop state (awaiting-review / failed / submitted) — a batch
      // of approvals no longer stalls after the first job.
      agent!.processNextQueued();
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

/**
 * security-3 (issue #25): the renderer never loads remote content by design;
 * these guards keep one future bug (target=_blank, stray loadURL) from
 * breaking that. See src/main/window-guards.ts.
 */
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
  // Defect QA-3 (-21334 y-offset): when launched from a locked session or a
  // weird display state, the OS can hand back an off-screen frame and the
  // window is never visible. Re-anchor to the primary display's work area and
  // show explicitly — a no-op when the position is already sane.
  {
    const { workArea } = electronScreen.getPrimaryDisplay();
    const x = workArea.x + Math.max(0, Math.floor((workArea.width - 1100) / 2));
    const y = workArea.y + Math.max(0, Math.floor((workArea.height - 750) / 2));
    win.setPosition(x, y);
    win.show();
  }
  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  installMainWindowNavGuards(win.webContents as unknown as Parameters<typeof installMainWindowNavGuards>[0]);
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
    // security-2 (issue #25): the renderer is the less-trusted boundary —
    // validate the payload before persisting; only known fields survive.
    approvals!.approve(validateApprovalJob(job));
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
    if (next) void agent!.processJob(next.job_id).catch(() => {});
    return { ok: true, started: !!next };
  });

  ipcMain.handle('apply:queue', () => applyStore!.list());

  ipcMain.handle('apply:submit', async (_e, jobId: string) => {
    // Issue #23 (bugs-7): a second submit while one is in flight is rejected
    // by the single-flight guard without clicking the form again.
    try {
      await agent!.submit(jobId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Retry a failed application: failed -> queued, then immediately process it.
  ipcMain.handle('apply:retry', async (_e, jobId: string) => {
    try {
      const row = applyStore!.setState(jobId, 'queued');
      await agent!.processJob(jobId);
      return { ok: true, row };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  ipcMain.handle('apply:learn', (_e, question: string, answer: string) => {
    learned!.save(question, answer);
    return { ok: true };
  });

  ipcMain.handle('apply:answers', () => learned!.list());

  // ── Auto-update (BUG-4 port) ────────────────────────────────────────────
  ipcMain.handle('update:get-state', () => updateState);
  ipcMain.handle('update:check', async () => {
    if (!updateService) return { ok: false, error: 'updater unavailable (dev mode)' };
    return { ok: true, state: await updateService.checkForUpdates() };
  });
  // User choice: installing requires consent. "Restart to update" is the
  // explicit-consent install path; "Not now" only hides the banner — the
  // session stays on the old version and nothing is ever forced.
  ipcMain.handle('update:install', () => {
    if (!updateService) return { ok: false, error: 'no update ready' };
    updateService.restartToUpdate();
    return { ok: true };
  });
  ipcMain.handle('update:dismiss', () => {
    updateService?.dismissReady();
    return { ok: true };
  });
}

app.whenReady().then(async () => {
  await initStore();
  registerIpc();
  createWindow();
  initUpdater();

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

/**
 * Auto-update (BUG-4 port from the release line): check GitHub Releases on
 * startup + every 4 hours, download in the background, tell the renderer
 * ("Update ready — restart to apply"), install on quit via
 * autoInstallOnAppQuit (consent default ON). No-op in dev (shouldRunUpdater
 * gate) and fully disabled by JOBLY_DISABLE_UPDATER=1. Integrity is
 * electron-updater's job: it verifies sha512 on the feed + installer before
 * executing.
 */
function initUpdater(): void {
  if (
    !shouldRunUpdater({
      isPackaged: app.isPackaged,
      devServerUrl: process.env.VITE_DEV_SERVER_URL,
      disableFlag: process.env.JOBLY_DISABLE_UPDATER
    })
  ) {
    console.log('[updater] disabled (dev/test or JOBLY_DISABLE_UPDATER)');
    return;
  }
  console.log(`[updater] feed: ${buildReleasesFeedUrl()}`);
  void import('electron-updater').then((mod) => {
    // electron-updater is CJS and defines `autoUpdater` via
    // Object.defineProperty(exports, 'autoUpdater', {get}) — a shape Node's
    // CJS→ESM named-export detection cannot see. The ESM namespace therefore
    // lacks the named export and a `{ autoUpdater }` destructure yields
    // undefined (packaged builds crashed silently here). Read it off the
    // default (module.exports) interop view instead.
    const autoUpdater = (mod as { default?: { autoUpdater?: unknown } }).default?.autoUpdater;
    if (!autoUpdater) throw new Error('electron-updater did not expose autoUpdater');
    const updater = autoUpdater as import('electron-updater').AppUpdater;
    updater.autoDownload = false; // the service triggers the download explicitly
    updater.setFeedURL({ provider: 'generic', url: buildReleasesFeedUrl() });
    updateService = new UpdateService(updater, {
      currentVersion: app.getVersion(),
      broadcast: (channel, payload) => {
        if (channel === 'update:state') updateState = payload as UpdateState;
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) win.webContents.send(channel, payload);
        }
      }
    });
    void updateService.checkForUpdates();
    // Periodic re-check every 4 hours.
    setInterval(() => void updateService?.checkForUpdates(), 4 * 60 * 60 * 1000);
  });
}
