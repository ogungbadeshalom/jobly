import { app, BrowserWindow, ipcMain, dialog, screen as electronScreen, shell, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { ChatStore } from './db';
import { handleChatSend } from './chat';
import { ResumeStore } from './resume-store';
import { parseResumeFile, resumesDir, storedResumePath } from './resume-file';
import { ApprovalStore, validateApprovalJob } from './approvals';
import {
  matchDisplayedReference,
  matchQueueReference,
  matchLedgerReference,
  scopePlanToJobIds,
  selectDisplayedJobsForApply
} from './apply-bridge';
import { retryFailedJob } from './apply-retry';
import { ApplyStore, ReviewPayload, ApplicationRow } from './apply-queue';
import { ownerEditedDrafts } from './answer-draft';
import { OutstandingBlockerRegistry } from './apply-blockers';
import {
  appendRunOutcome,
  countRunOutcomeRecords,
  outcomeForState,
  readRunOutcomesSince,
  recoverLastRunCounts,
  runOutcomesFilePath
} from './apply-run-outcomes';
// Issue #560: the conversational intent layer + the plain-words run report.
import { isBareApplyCommand, planSentence, resolveChatIntent, BARE_APPLY_BATCH, type ChatFilter } from './chat-intent';
import { jobMatchesChatFilters, mergeChatFilters, describeChatFilter } from './chat-job-filters';
import { saveChatPreference, chatPreferenceFilters } from './chat-preferences';
import { runVerdictSummary, runStatusReply } from './run-plain-words';
import { runControlNarration } from './run-control';
import {
  licenseQuotaProvider,
  quotaExhaustedMessage,
  unlimitedQuota,
  type ApplicationQuotaProvider
} from './apply-quota';
import { ApplyJournal, correctionJournalEntry } from './apply-journal';
import { ApplyScheduler } from './apply-scheduler';
import { classifyTaxonomy } from './failure-taxonomy';
import { summarizeAppState, LastJobsSnapshot } from './app-state';
import { LearnedAnswerStore } from './learned-answers';
import { SettingsStore } from './settings-store';
import { EmailWatcher } from './email-watcher';
import { EmailCredentialStore, resolveEmailSavePassword } from './email-credentials';
import { CaptchaCredentialStore } from './captcha-credentials';
// v1.0 licensing (docs/DESIGN-auth-and-licensing.md): offline Ed25519 keys.
import { LicenseStore } from './license-store';
// Issue #560 Feature 2: the applications-usage counter (#564's quota core).
import { LicenseUsageStore } from './license-usage';
import { getOrCreateMachineId, machineIdHash } from './machine-id';
import {
  verifyLicense,
  LICENSE_REQUIRED_MESSAGE,
  TRIAL_DAYS,
  type LicensePayload
} from './license';
// Issue #523: gate ON for releases, bypassed for dev/QA.
import {
  shouldEnforceLicenseGate,
  licenseGateInputFromEnv
} from './license-gate';
import { JOBLY_LICENSE_PUBLIC_KEY } from './license-public-key';
import { resolveCaptchaApiKey } from './config';
import { EmailStore } from './email-store';
import { fetchRecentMessages, testConnection } from './email-imap';
import { classifyEmail } from './email-classify';
import { scanInboxForInterviews } from './interview-scan';
import { streamChat } from './llm';
import { ApplyAgent, ProfileInUseError, isBusyInFlightError, killApplyBrowser } from './apply-agent';
import { resolveUnknownSubmit } from './verify-unknown';
import { registerLearnedPortabilityHandlers } from './learned-portability-ipc';
import { ProfileRegistry, DEFAULT_PROFILE_ID } from './profile-registry';
import { readSession } from './profile-session';
import {
  reapOrphanChrome,
  protectedProfileDirs,
  listChromeProcesses,
  killTreePid
} from './chrome-reaper';
import { anyProfileDirLocked, PROFILE_IN_USE_BLOCK, profileInUseMessage } from './profile-lock';
import { ProfileData, deriveFirstLastName } from './field-mapping';
import { deriveProfile } from './resume-parse';
import { isJobIntent, deriveSearchKeywords, resumeStudyNarration, ParsedResumeLite } from './job-search';
import { runNeedsYouBody } from './notify';
import { readRunHint } from './run-orphan';
import {
  detectJobIntent,
  parseJobCount,
  parseJobScope,
  matchesQueueConfirm,
  exclusionClarificationNeeded,
  type JobIntent
} from './intent-router';
import { runFreshMatchSweep, FRESH_SWEEP_DAYS } from './fresh-sweep-pipeline';
import { loadSeenState, saveSeenState, type SeenState } from './seen-store';
import { addToSeen } from './fresh-matches';
import { QueueManager, partitionQueueForStop, stopRunNarration, type QueueRowLike } from './queue-manage';
import type { ControlToolName } from './control-tools';
import { buildPlanCard, applyPlanAction, supersedePendingPlans, type PlanCard } from './apply-plan';
import { selectRunQueue } from './apply-run';
import { enqueueNewApprovals } from './apply-queue';
import { shouldAutoSubmit, waitsForProceed, submitGateVerdict } from './autonomy';
import { progressNarration } from './search-progress';
import {
  failedSearchSnapshot,
  clearSearchError,
  persistSearchError,
  clearPersistedSearchError,
  loadPersistedSearchError
} from './search-error-state';
import { sourcingStatusLine } from './sourcing-status';
import { assembleFromStore } from './apply-analytics';
import { installMainWindowNavGuards } from './window-guards';
import { installRenderCrashGuards, safeSend } from './render-crash-guard';
import {
  AgentActivityTracker,
  humanizeOperation,
  sanitizeDetail,
  type ActivityEvent
} from './agent-activity';
import { ApplyJobLogBuffer, jobLogsFilePath } from './apply-job-logs';
import { startMockJobPond, shouldUseMockJobPond, MockJobPond } from './mock-jobpond';
import {
  MemoryClient,
  memoryGroupId,
  reflectionEpisode,
  learnedAnswerFact,
  profileCorrectionFacts
} from './memory';
import { wipeAllUserData } from './wipe-all';
import { registerJobPondHandlers } from '../jobpond/ipc.js';
import { resolveJobPondUrl } from './jobpond-url';
import { enforceSingleInstance } from './single-instance';
import { installJobPondFetchDispatcher } from './fetch-dispatcher';
import {
  UpdateService,
  buildReleasesFeedUrl,
  shouldRunUpdater,
  type UpdateState
} from './updater';

// Issue #172 QA: opt-in throwaway userData for screenshot/QA runs so the
// lifecycle of a live apply run can be exercised without touching the real
// install's data. Must be set before whenReady reads userData.
if (process.env.JOBLY_QA_USER_DATA) {
  app.setPath('userData', process.env.JOBLY_QA_USER_DATA);
}

let store: ChatStore | null = null;
let resumeStore: ResumeStore | null = null;
let approvals: ApprovalStore | null = null;
let applyStore: ApplyStore | null = null;
let learned: LearnedAnswerStore | null = null;
let settings: SettingsStore | null = null;
let agent: ApplyAgent | null = null;
let mockPond: MockJobPond | null = null;
let lastJobs: { jobs: unknown[]; stale?: boolean; cachedAgeS?: number | null } | null = null;
let lastReview: ReviewPayload | null = null;
const plans = new Map<string, PlanCard>();
let lastSearchKeywords: string[] | null = null;
let updateService: UpdateService | null = null;
/** Issue #157: graphiti gateway memory client (null = memory disabled). */
let memoryClient: MemoryClient | null = null;
let updateState: UpdateState = { status: 'idle' };
let emailWatcher: EmailWatcher | null = null;
/** Issue #264: kept at module scope so the complete-reset wipe can reach them. */
let emailStore: EmailStore | null = null;
let emailCreds: EmailCredentialStore | null = null;
/** Issue #297: encrypted 2Captcha key store (same treatment as email creds). */
let captchaCreds: CaptchaCredentialStore | null = null;
/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md): the encrypted license
 * token store + the per-install machine binding hash. Issue #523 flips the
 * GATE ON for released builds: `licenseGateEnabled()` now derives from
 * dev-mode / the JOBLY_BYPASS_LICENSE_GATE escape instead of the inert
 * preference flag (whose default was OFF). Dev and QA sessions stay unlocked.
 */
let licenseCreds: LicenseStore | null = null;
let machineIdHashHex = '';

// ── v1.0 licensing helpers (docs/DESIGN-auth-and-licensing.md §4) ─────────
// Issue #523: the gate is ON except in dev mode or with the env escape — so a
// tester release enforces entry unless the owner explicitly bypasses.
const licenseGateEnabled = (): boolean =>
  shouldEnforceLicenseGate(licenseGateInputFromEnv(process.env));

/**
 * The trial state (§4.3 — the owner's flag decision). null when the trial is
 * disabled or exhausted. The first-run timestamp anchors at the FIRST apply
 * attempt (not app install) so browse-only users never burn trial days.
 * Setting `trialStartedAt` on this first read is the documented first-run
 * semantics; every later read is a pure computation.
 */
function trialState(now: Date = new Date()): { startedAt: string; daysRemaining: number } | null {
  if (settings!.getPreference<boolean>('trialEnabled') !== true) return null;
  let startedAt = settings!.getPreference<string>('trialStartedAt');
  if (!startedAt) {
    startedAt = now.toISOString();
    settings!.setPreference('trialStartedAt', startedAt);
  }
  const elapsedDays = Math.floor((now.getTime() - Date.parse(startedAt)) / 86_400_000);
  const daysRemaining = TRIAL_DAYS - elapsedDays;
  return daysRemaining > 0 ? { startedAt, daysRemaining } : null;
}

/** The stored license verified against THIS machine — null when none/invalid. */
function currentLicense(): LicensePayload | null {
  const token = licenseCreds!.getToken();
  if (!token) return null;
  const res = verifyLicense(JOBLY_LICENSE_PUBLIC_KEY, token, { machineIdHash: machineIdHashHex });
  return res.ok ? res.license : null;
}

/**
 * The gate verdict for the apply automation. Flag OFF → always true (the
 * merge lands inert; §4.5 step 6 is the owner's flip). Flag ON → a valid
 * license or an active trial.
 */
function applyAutomationAllowed(): boolean {
  if (!licenseGateEnabled()) return true;
  if (currentLicense()) return true;
  return trialState() !== null;
}
/** Issue #153: named Chrome profile registry + the profile the last apply
 * run used (session.json readout for Settings). */
let profileRegistry: ProfileRegistry | null = null;
let lastRunProfile: string | null = null;
/**
 * C-Hybrid step 9 (batch 2): binding of the CURRENT run to the chat that
 * started it. Activity executionIds re-key off the runId; the run-blocker
 * broadcast carries chatId so run cards render in the owning conversation.
 * Cleared on stop (the epoch transaction) so later events stay global.
 */
let currentRun: { runId: string; chatId: number | null } | null = null;
// Issue #560: the chat-initiated scoped run reports in plain words when its
// planned rows drain. The capture point = the ledger's record count at run
// start; the report reads only the records appended after it.
let runReportStartRecord = 0;
let runReported = false;
// Issue #560 Feature 2: the application-quota source. Default = unlimited
// (this build has no quota data). INTEGRATION POINT: PR #564's
// LicenseUsageStore implements ApplicationQuotaProvider and wires in here —
// remaining()/allowance() read the license payload + usage sidecar,
// record(n) bumps the counter on fired applications.
let quotaProvider: ApplicationQuotaProvider = unlimitedQuota;
// Issue #560: the usage counter beside the license token (#564's store).
let licenseUsage: LicenseUsageStore | null = null;
// Final batch (C-Hybrid step 5): the renderer reports run-card visibility;
// needs-you notifications fire only while the user is NOT watching.
let runAttached = true;
function notifyRunNeedsYou(reason: string): void {
  if (runAttached) return;
  void (async () => {
    try {
      const { Notification } = await import('electron');
      if (!Notification.isSupported()) return;
      const n = new Notification({
        title: 'jobly',
        body: runNeedsYouBody(currentRun?.runId ?? '', reason)
      });
      n.on('click', () => {
        runAttached = true;
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.show();
            win.focus();
            safeSend([win], 'apply:reattach', undefined);
          }
        }
      });
      n.show();
    } catch { /* app quitting */ }
  })();
}
/**
 * Explicit-count plans ("apply to the 3 best-fit jobs"): the job ids the
 * current plan is scoped to. startApplyRun and the agent's auto-advance only
 * pick up these rows while set; null = whole queue (no explicit count).
 */
let plannedJobIds: Set<string> | null = null;
/** Issue #153: chrome-profile root (session.json home) — set at agent init. */
let chromeProfileRoot: string | null = null;
/** Actify replication §1.4-1: durable run-outcomes ledger path (apply-state/). */
let runOutcomesFile: string | null = null;
/** PR-J: append-only per-application journal (apply-state/apply-journal.jsonl). */
let applyJournal: ApplyJournal | null = null;
/** Actify replication §1.4-2: main-owned outstanding-blocker registry —
 * blockers survive a renderer reload and are re-shown on startup. */
let blockerRegistry: OutstandingBlockerRegistry | null = null;

/** Issue #153: safe session.json read for the Settings last-used readout. */
function readSessionSafe(): { profileId: string; at: string } | null {
  if (!chromeProfileRoot) return null;
  const s = readSession(chromeProfileRoot);
  return s ? { profileId: s.profileId, at: s.at } : null;
}

/**
 * Round 3: real-time agent activity. The tracker owns dedupe/pairing/
 * sanitize; the shell only routes sanitized events to windows. Sanitization
 * happens HERE in the main process (tracker), never in the renderer.
 */
const activityTracker = new AgentActivityTracker();
activityTracker.onEmit = broadcastActivity;

/**
 * Actify replication feature 5: per-job log ring buffer (200 entries/job).
 * Fed ONLY from the apply agent's real onActivity stream (executionId=jobId);
 * read-only over IPC for the "View job log" dialog. Issue #240: backed by a
 * JSONL file under userData/apply-state/ so logs survive a restart.
 */
const jobLogs = new ApplyJobLogBuffer(Date.now, jobLogsFilePath(app.getPath('userData')));

/** Route one sanitized activity event to every live window. */
function broadcastActivity(e: ActivityEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    safeSend(BrowserWindow.getAllWindows(), 'agent-activity:event', e);
  }
}

/**
 * Emit a pipeline activity event: fills in the timestamp + human-readable
 * wording at the emitter (main process), then hands it to the tracker.
 */
function emitActivity(event: {
  executionId: string;
  type: ActivityEvent['type'];
  operation: string;
  detail?: string;
  parentExecutionId?: string;
}): void {
  activityTracker.emit({
    ...event,
    timestamp: Date.now(),
    humanReadable: humanizeOperation(event.operation),
    status: 'running'
  });
}

/** Issue #157: build the memory client from current settings (null when off). */
function makeMemoryClient(): MemoryClient | null {
  const url = String(settings!.getPreference('memoryGatewayUrl') ?? '').trim();
  const enabled = settings!.getPreference('memoryEnabled') !== false;
  if (!url || !enabled) return null;
  return new MemoryClient({
    baseUrl: url,
    enabled,
    localDir: path.join(app.getPath('userData'), 'memory')
  });
}

/** Issue #157: fire-and-forget memory write — never blocks or fails a run. */
function rememberText(text: string, kind: 'episode' | 'fact' = 'episode'): void {
  const client = memoryClient ?? makeMemoryClient();
  memoryClient = client;
  if (!client) return;
  void (kind === 'episode'
    ? client.addEpisode(text, memoryGroupId('default'))
    : client.addFact(text, memoryGroupId('default'))
  ).catch(() => {});
}

/**
 * Issue #157: per-company memory facts cached at apply-start so the agent's
 * SYNC companyContextLookup can serve them without stalling the fill loop.
 * Refreshed when a run begins (apply:start) — one gateway round-trip max.
 */
const memoryCompanyCache = new Map<string, string[]>();

async function refreshMemoryCompanyCache(companies: string[]): Promise<void> {
  const client = memoryClient ?? makeMemoryClient();
  memoryClient = client;
  if (!client) return;
  for (const company of companies) {
    const c = String(company ?? '').trim();
    if (!c) continue;
    try {
      const facts = await client.searchFacts(c, memoryGroupId('default'));
      memoryCompanyCache.set(c.toLowerCase(), facts);
    } catch {
      // memory down — leave whatever cache exists; the run proceeds
    }
  }
}

/** The locally parsed resume feeds both slice #3 IPC and slice #4 ranking. */
function getParsedResumeLite(): ParsedResumeLite | null {
  const p = resumeStore!.get();
  return p ? { title: p.title, skills: p.skills, summary: p.summary, text: p.text } : null;
}

/**
 * Slice #4 search pipeline: same contract as src/jobpond/ipc.js — search with
 * keywords only, then rank against the locally parsed resume.
 *
 * Issue #243: routing lives in src/jobpond/search-route.js — keyword flows
 * (the query's terms) go to GET /pool/search; /pool/fresh accepts no query,
 * so it stays only for keyword-less ranked flows. The resume re-ranks locally
 * either way.
 */

async function searchJobPond(params: {
  keywords: string[];
  onProgress?: (source: string | null, countSoFar: number) => void;
}): Promise<{ jobs: unknown[]; fallback?: boolean }> {
  const { runJobPondSearch } = await import('../jobpond/search-route.js');
  const base = resolveJobPondUrl(process.env);
  const parsedResume = getParsedResumeLite();
  let r;
  try {
    r = await runJobPondSearch(
      base,
      { keywords: params.keywords },
      {
        getResume: () => parsedResume,
        onProgress: params.onProgress
      }
    );
  } catch (err) {
    // F1 → REVOKED by user directive (2026-12-15, v0.3.8): the real feed
    // being unreachable must NOT feed mock ATS URLs (127.0.0.1 loopback
    // fixtures) into the apply flow — the Chrome apply agent must only ever
    // target REAL job-posting links. Return an empty result; the caller
    // narrates the failure (the #160 timeout path covers this).
    const reason = String((err as Error).message ?? err);
    console.error(`[jobpond] search failed (${reason}) — no mock fallback (user directive)`);
    return { jobs: [], fallback: false, error: `Job service unreachable (${reason})` };
  }
  return r;
}

/**
 * Issue #273: fresh-match sweep — fetch recent jobs, score vs the resume,
 * diff against the seen-store, and broadcast a PRESENTATION-ONLY result.
 * Presentation contract (act-or-ask, UX-brief §2.2): a sweep never enqueues
 * and never starts a run — the Jobs panel opens with scored results and the
 * same Don't-apply toggles; queueing stays the user's explicit act. The chat
 * narration (freshMatchNarration) asks before anything is queued.
 *
 * `silent` = launch sweep (no chat turn to narrate into): broadcasts the
 * panel result only when there IS something new; a quiet feed stays quiet.
 */
async function runFreshSweepForChat(opts?: { silent?: boolean }): Promise<{
  result: Awaited<ReturnType<typeof runFreshMatchSweep>>;
  freshCount: number;
}> {
  const base = resolveJobPondUrl(process.env);
  const seenState: SeenState = loadSeenState(app.getPath('userData'));
  const result = await runFreshMatchSweep({
    baseUrl: base,
    resume: getParsedResumeLite(),
    seenIds: seenState.seenIds
  });
  // Remember everything fetched (fresh + seen) — a shown job never resurfaces
  // as "new" (JobPond's own mark semantics mirror this server-side).
  if (result.allIds.length > 0) {
    saveSeenState(app.getPath('userData'), {
      seenIds: addToSeen(seenState.seenIds, result.allIds),
      lastSweepAt: Date.now()
    });
  }
  const freshCount = result.jobs.length;
  if (!opts?.silent || freshCount > 0) {
    const payload = {
      jobs: result.jobs,
      freshSweep: true,
      seenSkipped: result.seenSkipped,
      // Issue #558: the stale-feed badge rides the sweep payload too.
      ...(result.stale ? { stale: true, cachedAgeS: result.cachedAgeS ?? null } : {}),
      // Issue #558 §2: so does the no-score ranking flag (false → the modal
      // says the rows are ranked locally / unranked).
      ...(typeof result.serverScored === 'boolean' ? { serverScored: result.serverScored } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.noResume ? { noResume: true } : {})
    };
    // Snapshot the sweep result so panel reopen (jobs:latest) shows it too.
    if (freshCount > 0 && !result.error) {
      lastJobs = clearSearchError(result.jobs, {
        stale: result.stale,
        cachedAgeS: result.cachedAgeS,
        serverScored: result.serverScored
      });
    }
    for (const win of BrowserWindow.getAllWindows()) {
      safeSend(BrowserWindow.getAllWindows(), 'jobs:results', payload);
    }
  }
  return { result, freshCount };
}

/** Local resume + parsed profile → what the field mapper consumes. */
function getProfileData(): ProfileData | null {
  const p = resumeStore!.get();
  if (!p) return null;
  // v2 QA defect 4: contacts were persisted at save time (updateContacts /
  // deriveProfile on save) — fall back to re-running extraction over the
  // stored text only for resumes saved before contact extraction, and write
  // what we derived back so the stored profile carries them too.
  let name = p.name ?? '';
  let email = p.email ?? '';
  let phone = p.phone ?? '';
  if (!name || !email || !phone) {
    const derived = deriveProfile(p.text);
    name = name || derived.name;
    email = email || derived.email;
    phone = phone || derived.phone;
    if (name || email || phone) {
      resumeStore!.updateContacts({ name, email, phone });
    }
  }
  const { firstName, lastName } = deriveFirstLastName({ name });
  return {
    title: p.title,
    skills: p.skills,
    summary: p.summary,
    name: name || undefined,
    firstName,
    lastName,
    email: email || undefined,
    phone: phone || undefined,
    // slice #3 stores the original upload next to the db so the agent can
    // attach it to file inputs
    resumePath: storedResumePath(app.getPath('userData'), p.fileName),
    // Issue #185: optional cover letter — a PDF/DOCX in userData named
    // cover-letter.* is picked up automatically when present.
    coverLetterPath: (() => {
      for (const ext of ['.pdf', '.docx', '.doc', '.txt']) {
        const p = path.join(app.getPath('userData'), `cover-letter${ext}`);
        if (fs.existsSync(p)) return p;
      }
      return undefined;
    })()
  };
}

async function initStore(): Promise<void> {
  const userData = app.getPath('userData');
  blockerRegistry = new OutstandingBlockerRegistry(userData);
  store = await ChatStore.create(path.join(userData, 'jobly.db'));
  resumeStore = await ResumeStore.create(path.join(userData, 'resume.db'));
  approvals = await ApprovalStore.create(path.join(userData, 'approvals.db'));
  applyStore = await ApplyStore.create(path.join(userData, 'apply.db'));
  runOutcomesFile = runOutcomesFilePath(userData);
  // PR-J: apply journal (append-only JSONL) + the scheduler the queue pickup
  // consults. Daily-cap count persists in apply_meta, resets by day key.
  applyJournal = new ApplyJournal(userData);
  {
    const today = new Date().toISOString().slice(0, 10);
    const raw = applyStore.getMeta('scheduler_day');
    const count = Number(applyStore.getMeta('scheduler_count') ?? '0');
    applyStore.scheduler = new ApplyScheduler(
      {
        now: Date.now,
        rng: Math.random,
        dayKeyOf: (t: number) => new Date(t).toISOString().slice(0, 10)
      },
      20,
      (c) => {
        applyStore!.setMeta('scheduler_day', today);
        applyStore!.setMeta('scheduler_count', String(c));
      },
      // v1.0 licensing gate at the scheduler entry (§4.1): inert until the
      // owner flips licenseGateEnabled — the closure reads the flag lazily.
      () => applyAutomationAllowed()
    );
    applyStore.scheduler.setDayCount(raw ?? today, Number.isFinite(count) ? count : 0);
  }
  // PR-B startup orphan sweep: run.json is a hint from a previous run. Kill
  // the leftover Chrome ONLY when its creation time matches AND the DB shows
  // no active run claiming that epoch; then clear the hint. DB is authority.
  {
    const runHintFile = path.join(userData, 'run.json');
    const { sweepOrphan } = await import('./run-orphan');
    const { execSync } = await import('node:child_process');
    await sweepOrphan(runHintFile, applyStore, {
      pidAlive: (pid) => {
        try {
          execSync(`tasklist /FI "PID eq ${pid}" /NH`, { stdio: 'pipe' });
          return true;
        } catch {
          return false;
        }
      },
      chromeCreateTime: (pid) => {
        try {
          const out = execSync(
            `powershell -NoProfile -Command "(Get-Process -Id ${pid}).StartTime.Ticks"`,
            { stdio: 'pipe' }
          ).toString().trim();
          const n = Number(out);
          return Number.isFinite(n) && n > 0 ? n : undefined;
        } catch {
          return undefined;
        }
      },
      killTree: (pid) => {
        try {
          execSync(`taskkill /PID ${pid} /T /F`, { stdio: 'ignore' });
        } catch { /* already gone */ }
      }
    });
  }
  // Issue #23 (bugs-8): rows left 'filling'/'awaiting-review' by a previous
  // run are swept to 'failed' so they become retryable instead of stuck.
  const recovered = applyStore.recoverInterrupted();
  if (recovered.length > 0) {
    console.log(`apply queue: recovered ${recovered.length} interrupted application(s)`);
    // Issue #551: the sweep never emits activity — without this the panel
    // shows "No activity recorded for this job yet." on the very rows the
    // sweep created (the r47 silent failures).
    for (const row of recovered) {
      jobLogs.ensureFailureRecorded(row.job_id, row);
    }
  }
  // Loopback URLs are session-scoped (the mock server's port dies with the
  // app, and NSIS upgrades preserve userData) — drop stale rows from a
  // previous session instead of surfacing dead queue entries.
  const swept = applyStore.sweepStaleLoopbackRows();
  if (swept.length > 0) {
    console.log(`apply queue: swept ${swept.length} stale loopback application(s)`);
  }
  // Issue #240: failed/cancelled rows from a previous session are kept — the
  // user retries or removes them in the Applications tab (guide §6/§8). No
  // startup sweep: it erased the rows the durable ledger still reported.
  learned = await LearnedAnswerStore.create(path.join(userData, 'learned.db'));
  settings = await SettingsStore.create(path.join(userData, 'settings.db'));

  // Issue #114: email inbox watching. safeStorage encrypts app passwords at
  // rest (DPAPI on Windows); feed lives in its own SQLite db; poll loop is
  // read-only IMAP every 5 minutes. Classification uses streamChat — the
  // same gateway path as chat — so email content never touches a
  // third-party API.
  emailStore = await EmailStore.create(path.join(userData, 'email.db'));
  emailCreds = new EmailCredentialStore(userData, (await import('electron')).safeStorage);
  // Issue #297: 2Captcha key — safeStorage-encrypted at rest, same sidecar
  // pattern as email accounts. Env var (dev) is the weaker, non-persistent path.
  captchaCreds = new CaptchaCredentialStore(userData, (await import('electron')).safeStorage);
  // v1.0 licensing: the encrypted license token store + the per-install
  // machine id (persisted in settings, hashed into license verification).
  licenseCreds = new LicenseStore(userData, (await import('electron')).safeStorage);
  // Issue #560 Feature 2: the REAL quota source — #564's LicenseUsageStore
  // (same dir as the license token) + the verified payload's applications
  // allowance. No valid license reads as unlimited here; the license gate
  // owns that refusal. record(n) forwards to the counter — its write point
  // (fired applications) lands with the enforcement slice.
  licenseUsage = new LicenseUsageStore(userData);
  quotaProvider = licenseQuotaProvider({
    getAllowance: () => currentLicense()?.applications ?? null,
    used: () => licenseUsage!.used(),
    record: (n) => {
      licenseUsage!.record(n);
    }
  });
  machineIdHashHex = machineIdHash(
    getOrCreateMachineId({
      get: (k) => settings!.getPreference<string>(k),
      set: (k, v) => settings!.setPreference(k, v)
    })
  );
  // Redaction hard rule: register the dev/env key (if any) so it is scrubbed
  // from every activity/log surface. The stored key registers on decrypt.
  {
    const envKey = resolveCaptchaApiKey();
    if (envKey) {
      const { registerCaptchaSecret } = await import('./captcha-secrets');
      registerCaptchaSecret(envKey);
    }
  }
  emailWatcher = new EmailWatcher({
    store: emailStore,
    creds: emailCreds,
    deps: {
      fetchRecent: (config, limit) => fetchRecentMessages(config, limit),
      classify: (email) => classifyEmail(email, (messages) => streamChat(messages as never, () => {})),
      complete: async (messages) => streamChat(messages as never, () => {})
    },
    onFeedChange: (accountId) => {
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'email:feed-updated', accountId);
      }
    }
  });
  emailWatcher.start();
  /** Issue #102: apply progress lives in the run progress modal, NOT chat.
   * State changes broadcast the queue (the modal's data source); no
   * chat:status narration for apply state changes. */

  // Issue #153: named-profile registry lives beside the agent's chrome-profile
  // root; snapshot source is the user's real Chrome profile (READ-only).
  chromeProfileRoot = path.join(userData, 'chrome-profile');
  profileRegistry = new ProfileRegistry(
    chromeProfileRoot,
    path.join(process.env.LOCALAPPDATA ?? '', 'Google\\Chrome\\User Data')
  );

  // Issue #366: orphan-Chrome reaper — defense in depth behind the driver's
  // own teardown. Runs ONCE here (a previous session's stop-during-OPENING or
  // untracked-spawn leak left chrome.exe running; run.json's chromePid hint
  // was always 0, so the #340 hint sweep could never fire on it) and then
  // every 30s. Kills ONLY chrome.exe whose --user-data-dir points inside the
  // chrome-profile root — the user's own Chrome is never touched — and only
  // while no run is live (the control-table gate). A fresh reattach session
  // (#153 Phase 3) is left alive for its staleness window.
  {
    const reapOrphans = () => {
      void reapOrphanChrome(chromeProfileRoot, {
        listChrome: listChromeProcesses,
        killTree: killTreePid,
        runLive: () => applyStore?.controlAutopilotOn() ?? false,
        protectedDirs: () => protectedProfileDirs(chromeProfileRoot)
      }).catch(() => { /* best-effort sweep */ });
    };
    reapOrphans();
    const orphanReaper = setInterval(reapOrphans, 30_000);
    orphanReaper.unref?.();
  }

  // Issue #560: the plain-words run report. When a chat-started scoped run
  // drains its planned rows, the chat gets the honest verdict: how many went
  // through, what didn't and why, and where the evidence lives. Reads ONLY
  // this run's ledger records (the capture point taken at startApplyRun) and
  // fires once per run. `stopped` reports the partial verdict (angle 4: the
  // user said "stop" mid-run).
  const reportChatRunSummary = (opts: { stopped?: boolean; chatId?: number | null } = {}): void => {
    try {
      const chatId = opts.chatId ?? currentRun?.chatId;
      if (chatId == null || !store || runReported) return;
      runReported = true;
      const file = runOutcomesFilePath(app.getPath('userData'));
      const records = readRunOutcomesSince(file, runReportStartRecord);
      const summary = runVerdictSummary(records, opts.stopped ? { stopped: true } : {});
      const message = store.appendMessage(chatId, 'assistant', summary);
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(win, 'chat:assistant-message', { conversationId: chatId, message });
      }
    } catch {
      // the report is best-effort — a store hiccup never fails the run
    }
  };

  /** An apply row in the intent layer's shape (null-safe). */
  const mapChatRow = (
    r: ApplicationRow | null | undefined
  ): { jobId: string; title: string; company: string; fitScore: number | null } | null =>
    r ? { jobId: r.job_id, title: r.title, company: r.company, fitScore: r.fitScore ?? null } : null;

  agent = new ApplyAgent({
    applyStore,
    // v2: persistent real-Chrome profile — site logins/cookies survive restarts.
    profileDir: chromeProfileRoot,
    // Issue #153: named-profile launch path (registry + per-run profile id).
    profileRegistry,
    joblyProfile: () => lastRunProfile ?? DEFAULT_PROFILE_ID,
    // Issue #150: per-run read — toggling "Show apply browser window while
    // applying" takes effect on the NEXT launch without a restart. Default
    // ON (visible) when the preference was never set.
    showBrowserPref: () => settings!.getPreference<boolean>('showApplyBrowser') !== false,
    getProfile: getProfileData,
    // r42 resume tailoring: the parsed base resume + the preference read
    // per-run (the same seam as captchaApiKey). The tailored document
    // attaches when the preference is on and a JD is available; ANY failure
    // falls back to the original resume (never blocks an application).
    getResumeProfile: async () => {
      const p = resumeStore!.get();
      if (!p) return null;
      return {
        title: p.title,
        skills: p.skills,
        summary: p.summary,
        text: p.text,
        contactLine: [p.name, p.email, p.phone].filter(Boolean).join(' · ')
      };
    },
    resumeTailoring: () => settings!.getPreference('resumeTailoring') === true,
    // Lens fix: fuzzy lookup — the agent's question phrasing rarely matches
    // the saved question verbatim; lookupBest falls back to token-overlap
    // matching instead of only exact normalized matches.
    learnedLookup: (q) => learned!.lookupBest(q),
    // Issue #361 (fail-closed): a job found excluded at execution time is
    // skipped before the browser ever opens. Journal it as excluded-skipped
    // so the run ledger tells the truth about what the run did NOT touch.
    onExcludedSkipped: (row) => {
      try {
        applyStore!.setNote(row.job_id, "Excluded — skipped without opening the site (you marked this job 'Don't apply').");
      } catch { /* row vanished */ }
      applyJournal?.append({
        jobId: row.job_id,
        title: row.title,
        company: row.company,
        step: 'EXCLUDED-SKIP',
        result: 'excluded-skipped',
        taxonomy: null,
        detail: 'excluded — never opened',
        url: row.url
      });
    },
    // Issue #157 hook 4: company-history lookup — memory facts about the
    // target company inform the fill/review. Sync wrapper over the async
    // search is NOT possible; the agent's lookup is served from the local
    // mirror + last gateway fetch (refreshMemoryCompanyCache below).
    companyContextLookup: (company) => {
      const facts = memoryCompanyCache.get(company.toLowerCase()) ?? [];
      if (facts.length === 0) return null;
      return facts.join('; ');
    },
    // v2 settings-wins: Settings answers beat learned answers on conflict.
    settingsLookup: (q) => settings!.lookupAnswer(q, () => null),
    // Locate-model split (PR #204): read per-call so a Settings change takes
    // effect on the next model-backed call without a restart. Unset → the
    // current single-model behavior.
    locateModelPrefs: () => ({ locateModel: settings!.getPreference('locateModel') as string | null }),
    // C.Q ("Commonly Asked Questions") pairs: user-entered answers for fields
    // the AI cannot infer — precedence profile > C.Q > learned (mapForm).
    cqLookup: (q) => settings!.lookupCqAnswer(q),
    // Playbook-coverage slice 2: the Greenhouse schema-first pre-pass rides
    // global fetch — the app-wide dispatcher (fetch-dispatcher.ts) is already
    // installed before any apply run, so the undici pin constraint holds
    // (no second HTTP stack). Failures degrade to the page tiers.
    schemaFetch: async (url) => {
      try {
        const res = await fetch(url, { headers: { accept: 'application/json' } });
        if (!res.ok) return { ok: false };
        return { ok: true, json: await res.json() };
      } catch {
        return { ok: false };
      }
    },
    // Issue #506: AI-drafted answers persist into the library after use —
    // the next form asking the same thing fills from the library with no AI
    // call and no gate. Same path as apply:learn (save + memory + broadcast).
    persistAnswer: (q, a) => {
      learned!.save(q, a);
      rememberText(learnedAnswerFact(q, a), 'fact');
      safeSend(BrowserWindow.getAllWindows(), 'apply:learned', undefined);
    },
    // Issue #506: the answer-source log — every non-profile answer's source
    // (store | library | ai-drafted, + the draft's evidence) lands in the
    // per-job log and the durable journal. The owner reads this.
    onAnswerSources: (jobId, entries) => {
      const row = applyStore?.getByJobId(jobId);
      for (const e of entries) {
        const detail =
          `answer (${e.source}): "${e.question}" -> ` +
          (e.answer === null
            ? 'NOT ANSWERED — left for your review'
            : `"${e.answer}"`) +
          (e.evidence.length > 0 ? ` — evidence: ${e.evidence.join('; ')}` : '');
        jobLogs.append(jobId, e.answer === null ? 'tool_failed' : 'tool_completed', detail);
        if (applyJournal && row) {
          applyJournal.append({
            jobId,
            title: row.title,
            company: row.company,
            step: 'ANSWER-SOURCE',
            result: e.source,
            taxonomy: null,
            detail,
            url: agent!.destinationUrl(jobId) ?? row.url
          });
        }
      }
    },
    onReview: (payload) => {
      lastReview = payload;
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:review', payload);
      }
      // C-Hybrid Q4 auto-submit wrapper: submissions happen automatically
      // (reviewBeforeSubmit default OFF), but the strengthened pre-submit
      // gate REFUSES — routing the row to NEEDS_USER (awaiting-review +
      // persisted blocker, resolved like CAPTCHA/OTP) — when unanswered
      // required questions or forbidden-field ASK_USER results exist. This
      // STRENGTHENS the gate; the closed-vocabulary hard rule (forbidden
      // fields ALWAYS ASK_USER) is enforced in the agent and unaffected here.
      const reviewBeforeSubmit = settings!.getReviewBeforeSubmit();
      const askUserLabels = (payload.unmapped ?? [])
        .map((u) => u.label)
        .filter((l): l is string => typeof l === 'string' && l.length > 0);
      // Issue #362: the verdict applies the autonomy dial — guided/ask-first
      // always review (the plan card promises "I'll pause for your review
      // before each submission"); only full-auto can auto-submit. Without
      // this, guided + review-before-submit OFF auto-submitted every clean
      // payload and the "Needs you ⏸" hold never surfaced on the card.
      const verdict = submitGateVerdict(
        settings!.getAutonomyMode(),
        reviewBeforeSubmit,
        payload.unansweredRequired,
        askUserLabels
      );
      if (verdict === 'review') {
        // shouldAutoSubmit (legacy full-auto path) keeps its old contract:
        // only full-auto auto-submits, and only with a clean gate.
        if (shouldAutoSubmit(settings!.getAutonomyMode(), payload)) {
          const jobId = payload.jobId;
          setImmediate(() => {
            void agent!.submit(jobId, {}).catch(() => {});
          });
        }
        return;
      }
      if (verdict === 'submit') {
        const jobId = payload.jobId;
        setImmediate(() => {
          void agent!.submit(jobId, {}).catch(() => {});
        });
        return;
      }
      // verdict === 'needs-user': persist the blocker (registry → re-shown
      // after reload) and surface the modal. The row STAYS awaiting-review —
      // the review path (Approve / answers) remains how the user resolves it.
      const detail = [
        ...(payload.unansweredRequired ?? []),
        ...askUserLabels
      ].join('; ');
      blockerRegistry?.register(payload.jobId, 'needs-user', detail || 'questions need your answer');
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          safeSend([win], 'apply:blocker', {
            jobId: payload.jobId,
            kind: 'needs-user',
            message: detail || 'questions need your answer'
          });
        }
      }
      notifyRunNeedsYou(detail || 'questions need your answer');
    },
    onStateChange: (jobId, state, row) => {
      safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      // Issue #551 (the two silent-failure rows): "No activity recorded for
      // this job yet." must be impossible on a terminal row. Paths that fail
      // a row without ever emitting activity (startup recovery sweeps, the
      // infra-death requeue, a run's stop scope) still record WHAT was
      // attempted and WHY it stopped — one choke point covers every path.
      if (row && (state === 'failed' || state === 'skipped' || state === 'cancelled')) {
        jobLogs.ensureFailureRecorded(jobId, row);
      }
      // Actify replication §1.4-1: append every terminal job outcome to the
      // durable JSONL ledger — evidence that survives a reload/kill.
      if (row && runOutcomesFile) {
        const outcome = outcomeForState(state, row.error, !!row.excluded);
        if (outcome) {
          appendRunOutcome(runOutcomesFile, {
            jobId,
            title: row.title,
            company: row.company,
            outcome,
            reason: row.error
          });
        }
      }
      // PR-J: per-application journal — one line per terminal step with the
      // honest taxonomy value alongside the free-form detail.
      if (row && applyJournal && (state === 'failed' || state === 'submitted' || state === 'unknown-submit' || state === 'awaiting-review' || state === 'skipped')) {
        applyJournal.append({
          jobId,
          title: row.title,
          company: row.company,
          step: state.toUpperCase(),
          result: state,
          // Issue #558 §2: skips carry their taxonomy too — the fit gate's
          // `fit_below_threshold` lands in the analytics reason breakdown.
          taxonomy: state === 'failed' || state === 'skipped' ? classifyTaxonomy(row.error) : null,
          detail: row.error || undefined,
          // Item 1 (ATS evidence baseline) + r21 (#463 canary-1): the per-ATS
          // report groups on this — attribute the DESTINATION (the post-
          // redirect ATS the run actually applied on) when known; the listing
          // url fingerprints as 'unknown'.
          url: agent!.destinationUrl(jobId) ?? row.url,
          // Fill-coverage capture (follow-up): record found/filled/missed for
          // this attempt when the fill reached the coverage point.
          ...(agent!.coverageFor(jobId)
            ? { coverage: agent!.coverageFor(jobId) }
            : {})
        });
      }
      // Issue #157 hook 1: post-run reflection — one episode per terminal
      // state (submitted/failed/cancelled/awaiting-review) summarizing what
      // happened. Fire-and-forget; memory down never fails the run.
      if (row && (state === 'submitted' || state === 'failed' || state === 'cancelled')) {
        const applied = state === 'submitted' ? [{ company: row.company, title: row.title }] : [];
        const skipped =
          state === 'submitted'
            ? []
            : [{ company: row.company, reasons: state === 'cancelled' ? 'user chose not to apply' : row.error }];
        rememberText(reflectionEpisode({ applied, skipped, corrections: [] }));
      }
      // Issue #23 (bugs-8): chain to the next queued job once the current one
      // reaches a stop state (awaiting-review / failed / submitted) — a batch
      // of approvals no longer stalls after the first job.
      agent!.processNextQueued();
      // Issue #239: the explicit-count plan scope (plannedJobIds) is NOT
      // cleared here. This handler runs while the agent's single-flight guard
      // is held, and singleFlight schedules a deferred processNextQueued
      // after the guard releases — a scope cleared here let that deferred
      // advance see null and start unplanned rows (the 3-job plan kept
      // processing the whole queue). The agent calls onScopeDrained instead
      // once no planned row is queued/filling/awaiting-review.
    },
    onStatus: (text) => {
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'chat:status', text);
      }
    },
    onActivity: (event) => {
      // Batch 2 (C-Hybrid step 9): apply executions re-key as
      // `apply-${runId}-${jobId}` so the chat prefix filter routes apply
      // events into the owning conversation's timeline. Bare jobId when no
      // run binding (panel runs stay global, unchanged).
      const execId =
        currentRun?.runId && event.executionId && !/^(chat|search)-/.test(event.executionId)
          ? `apply-${currentRun.runId}-${event.executionId}`
          : event.executionId;
      const stamped = {
        ...event,
        executionId: execId,
        timestamp: Date.now(),
        humanReadable: humanizeOperation(event.operation),
        status: 'running' as const
      };
      activityTracker.emit(stamped);
      // Feature 5: apply executions key by jobId — capture the per-job log.
      if (event.executionId && !/^(chat|search)-/.test(event.executionId)) {
        const message = sanitizeDetail(event.detail || humanizeOperation(event.operation));
        jobLogs.append(event.executionId, event.type, message);
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            safeSend([win], 'apply:job-log', {
              jobId: event.executionId,
              entry: { ts: stamped.timestamp, kind: event.type, message }
            });
          }
        }
        // Item 1 (ATS evidence baseline): journal every FAILED STEP with the
        // ATS fingerprint, so the per-ATS report can say "Workday fails at
        // waitForFormReady 80% of the time" instead of "success rate is low".
        // Only rows that exist in the queue journal (this filters out
        // chat/search executions and transient ids).
        if (applyJournal && event.type === 'tool_failed') {
          const stepRow = applyStore?.getByJobId(event.executionId);
          if (stepRow) {
            applyJournal.append({
              jobId: event.executionId,
              title: stepRow.title,
              company: stepRow.company,
              step: event.operation,
              result: 'failed',
              taxonomy: classifyTaxonomy(event.detail ?? ''),
              detail: event.detail,
              // r29 (#463): the FAILURE-path entries attribute the
              // post-redirect destination too — the step entries and the
              // terminal entry must agree, or the per-ATS report splits a
              // single run across 'unknown' and the real ATS.
              url: agent!.destinationUrl(event.executionId) ?? stepRow.url
            });
          }
        }
      }
    },
    // Issue #123: OTP via the user's connected IMAP account(s) — fetched
    // read-only via the #114 stack, code extracted locally. Only the code
    // leaves this path (into the form field), never the email content.
    fetchOtpMessages: async (): Promise<
      Array<{ uid: number; from: string; subject: string; date: string; body: string }>
    > => {
      const accounts = emailCreds.listAccounts();
      if (accounts.length === 0) return [];
      const first = await emailCreds.getAccount(accounts[0].id);
      if (!first) return [];
      const msgs = await fetchRecentMessages(
        { host: first.host, port: first.port, user: first.user, password: first.password },
        15
      );
      // fetchRecentMessages returns 200-char snippets (already derived from
      // the body locally); OTP codes appear there. The message content goes
      // no further than the local code extraction.
      return msgs.map((m) => ({ ...m, body: m.snippet }));
    },
    onBlocker: (jobId, blocker) => {
      // Issue #248: the run-level circuit-breaker blocker is not per-job —
      // it goes to the modal only (no registry entry, nothing per-row).
      if (blocker.kind === 'run-paused') {
        for (const win of BrowserWindow.getAllWindows()) {
          safeSend(BrowserWindow.getAllWindows(), 'apply:blocker', { jobId, ...blocker });
        }
        return;
      }
      // Actify replication §1.4-2: main owns the registry — persist BEFORE
      // the broadcast so even a synchronous reload re-shows the modal.
      blockerRegistry?.register(jobId, blocker.kind, blocker.message);
      safeSend(BrowserWindow.getAllWindows(), 'apply:blocker', { jobId, ...blocker });
      notifyRunNeedsYou(blocker.message);
    },
    // Issue #311: the 2Captcha key is owner-only infrastructure — it arrives
    // ONLY via the env var / shipped resources/jobly.env, never from the user.
    // Null → human-in-the-loop pause (unchanged).
    captchaApiKey: () => resolveCaptchaApiKey() ?? null,
    // r42: the self-hosted OhMyCaptcha solver (free) — the local leg of the
    // solver chain. The URL is the owner's config (the VPS address/tunnel);
    // unset → the local leg is skipped and 2Captcha runs directly. The GLM
    // API key lives in the VPS's ohmy.env — jobly never references it.
    ohmySolverUrl: () => process.env.JOBLY_CAPTCHA_SOLVER_URL?.trim() || null,
    // r42: the budget split — each successful solve journaled with the
    // solver that produced the token (local = free, 2captcha = paid) and the
    // job it solved for.
    onCaptchaSolved: (solver: 'local' | '2captcha', jobId: string) => {
      try {
        const row = applyStore!.getByJobId(jobId);
        applyJournal?.append({
          jobId,
          title: row?.title ?? jobId,
          company: row?.company ?? jobId,
          step: 'CAPTCHA_SOLVED',
          result: solver,
          taxonomy: null,
          detail:
            solver === 'local'
              ? 'solved by the self-hosted OhMyCaptcha solver (free)'
              : 'solved by 2Captcha (paid)',
          url: row?.url ?? ''
        });
      } catch {
        // journal closed — the activity feed already carries the solve
      }
    },
    // Explicit-count plans scope the run to the planned rows (auto-advance
    // included); null = whole queue. Issue #239: the scope is released by the
    // agent's onScopeDrained (plan drained), NOT mid-guard in onStateChange —
    // and a drained plan becomes an EMPTY set (nothing auto-starts) rather
    // than null (which reads as "whole queue"). startApplyRun re-opens the
    // scope for a fresh explicit run.
    queueScope: () => plannedJobIds,
    onScopeDrained: () => {
      plannedJobIds = new Set();
      // Issue #560: the bare command's promise — the planned rows drained,
      // the chat that started the run gets the plain-words verdict.
      reportChatRunSummary();
    },
    // PR-J §Scheduling: gate queue pickup on the scheduler (gaps, cap,
    // per-domain serialization; #557 — no time-of-day window).
    scheduler: () => applyStore!.scheduler ?? undefined
  });
  // ── PR-B runtime wiring ──
  // Lease heartbeat: ~10s renewal on the claimed row (§Lease). A crashed apply
  // process stops renewing; the reaper (30s expiry) returns the item to queued
  // via the attempt path so it cannot wedge forever.
  const heartbeatTimer = setInterval(() => {
    try {
      for (const row of applyStore!.list()) {
        if (row.state === 'filling' || row.state === 'awaiting-review') {
          applyStore!.renewLease(row.job_id);
        }
      }
      const reaped = applyStore!.reapExpiredLeases(30_000);
      for (const jobId of reaped) {
        for (const win of BrowserWindow.getAllWindows()) {
          safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
        }
      }
    } catch { /* store closing */ }
  }, 10_000);
  heartbeatTimer.unref();
  // powerMonitor (§powerMonitor): suspend → pause the run durably; resume →
  // NEVER resume mid-form — the in-flight item returns to queued via the
  // attempt path ("paused — resumes with the next job") and the next run picks
  // it up fresh.
  void (async () => {
    const { powerMonitor } = await import('electron');
    powerMonitor.on('suspend', () => {
      try {
        applyStore!.suspendRun('paused — the system went to sleep; resumes with the next job');
      } catch { /* store closing */ }
    });
    powerMonitor.on('resume', () => {
      try {
        applyStore!.resumeSuspended();
      } catch { /* store closing */ }
    });
  })();
  // v4 QA blocker F1: mock mode is opt-in ONLY (JOBLY_JOBPOND_MOCK=1). With
  // no env vars at all the fresh-install default is the production VPS via
  // resolveJobPondUrl — never overwrite JOBLY_JOBPOND_URL outside mock mode.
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
    // Issue #184: explicit window icon — without it the taskbar entry falls
    // back to the generic Electron icon even though the packaged exe has one.
    // icon.png ships via extraResources; dev falls back to the repo copy.
    icon: fs.existsSync(path.join(process.resourcesPath ?? '', 'icon.png'))
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(__dirname, '../../resources/icon.png'),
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
  // Issue #419: log render/child process deaths in full detail (reason,
  // exitCode, type) and auto-reload a dropped renderer instead of leaving
  // a dead window — persisted state survives the reload.
  installRenderCrashGuards(win as unknown as Parameters<typeof installRenderCrashGuards>[0]);
  // QA blocker #2 (v2): the apply agent runs in a separate real-Chrome
  // process via Playwright — it structurally cannot host a page in an
  // Electron main window, so no forbidden-window registration is needed.
  return win;
}

function registerIpc(): void {
  if (!store) throw new Error('store not initialized');
  // Issue #234: home of the durable failed-search snapshot (apply-state/).
  const searchErrorStateDir = app.getPath('userData');
  // Restart recovery: a failed search from a previous session re-shows its
  // error + Try again in the Jobs panel instead of a bare "No jobs yet".
  const persistedSearchError = loadPersistedSearchError(searchErrorStateDir);
  if (persistedSearchError) lastJobs = persistedSearchError;

  ipcMain.handle('conversations:list', () => store!.listConversations());
  ipcMain.handle('conversations:create', (_e, title?: string) => store!.createConversation(title));
  ipcMain.handle('conversations:delete', (_e, id: number) => {
    store!.deleteConversation(Number(id));
    return { ok: true };
  });
  ipcMain.handle('conversations:load', (_e, id: number) => ({
    conversation: store!.getConversation(id),
    messages: store!.loadMessages(id)
  }));
  ipcMain.handle('conversations:rename', (_e, id: number, title: string) => {
    store!.renameConversation(Number(id), String(title));
    return { ok: true };
  });
  ipcMain.handle('app:version', () => {
    // Unpackaged dev runs report Electron's own version from app.getVersion();
    // the real app version lives in package.json. The app can be launched via
    // a direct main-file path (getAppPath() then points at out/main), so walk
    // up from the bundle dir until a package.json is found.
    try {
      let dir = __dirname;
      for (let i = 0; i < 6; i++) {
        const pkgPath = path.join(dir, 'package.json');
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
          if (pkg.version) return pkg.version;
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } catch {
      // fall through to app.getVersion()
    }
    return app.getVersion();
  });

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
    // and the apply agent needs a stable local path). Keep copies in a
    // dedicated folder so uploaded names cannot overwrite app data files.
    const destDir = resumesDir(app.getPath('userData'));
    await fs.promises.mkdir(destDir, { recursive: true });
    const destPath = path.join(destDir, base);
    await fs.promises.copyFile(filePath, destPath);
    const profile = await parseResumeFile(filePath);
    const saved = resumeStore!.save(profile, base);
    // v2 QA defect 4: persist the re-derived contact fields (parseResumeFile's
    // ResumeProfile already carries them, but make the stored row authoritative).
    resumeStore!.updateContacts({ name: profile.name, email: profile.email, phone: profile.phone });
    return { ok: true, profile: resumeStore!.get() };
  });

  ipcMain.handle('resume:get', () => resumeStore!.get());

  ipcMain.handle('resume:clear', () => {
    resumeStore!.clear();
    return { ok: true };
  });

  registerJobPondHandlers(ipcMain, {
    jobPondBaseUrl: resolveJobPondUrl(process.env),
    getParsedResume: () => getParsedResumeLite()
  });

  /** Broadcast a chat status line ("Searching job feeds…") to the renderer. */
  const sendChatStatus = (sender: Electron.WebContents, text: string): void => {
    if (!sender.isDestroyed()) sender.send('chat:status', text);
  };

  // Move slice #4 approvals into the apply queue (idempotent per job). Shared
  // by the plan-card preview (ask-first shows the rows before any run) and
  // startApplyRun.
  const enqueueApprovalsIntoQueue = (): void => {
    // Issue #361: enqueue ONLY approvals that have no queue row yet. The old
    // replay-everything behavior cleared the `excluded` flag of every queued
    // approval on every plan build / run start (enqueue's renewed-intent
    // upsert), so `wipe the queue`'s exclusions were silently undone at
    // Proceed and the run filled jobs the user had excluded.
    enqueueNewApprovals(applyStore!, approvals!.list());
  };

  const buildCurrentPlan = (
    mode: ReturnType<SettingsStore['getAutonomyMode']>,
    count?: number | null,
    scope?: { companies: string[]; excluded: string[]; excludedTitles?: string[] } | null,
    chatFilters?: ChatFilter[]
  ): PlanCard => {
    enqueueApprovalsIntoQueue();
    let rows = applyStore!.queued().map((r) => ({
      job_id: r.job_id,
      title: r.title,
      company: r.company,
      fit_score: r.fitScore,
      state: r.state,
      excluded: r.excluded,
      job_description: r.jobDescription
    }));
    // Issue #560 angle 3: chat-derived filters ("remote only", "not Amazon",
    // "over 80k") + persisted "always" rules constrain the pool BEFORE the
    // count slices it. Fail-closed: a row a filter can't verify is left out.
    if (chatFilters && chatFilters.length > 0) {
      rows = rows.filter((r) => jobMatchesChatFilters(r, chatFilters));
    }
    return buildPlanCard(rows, mode, {
      count,
      companies: scope?.companies ?? null,
      excludedCompanies: scope?.excluded ?? null,
      excludedTitles: scope?.excludedTitles ?? null
    });
  };

  // Issue #265: chat-side queue manager. Deps are read live so it always
  // operates on the current stores; stopAllApplyRows / remove / exclude are
  // the panel's own mechanics (defined below — the manager only touches them
  // inside the chat handler, after registerIpc has finished running).
  const queueManager = new QueueManager({
    rows: () => (applyStore?.list() ?? []) as QueueRowLike[],
    // Issue #402: the DB control table is the authority for "a run is live"
    // (same source as apply:run-live). Without it, "pause the run" with no
    // run going reported the last run's stop partition.
    runLive: () => applyStore?.controlAutopilotOn() ?? false,
    stopAll: () => stopAllApplyRows(),
    removeRow: (jobId) => {
      try {
        blockerRegistry?.clear(jobId);
        applyStore!.removeRow(jobId);
        for (const win of BrowserWindow.getAllWindows()) {
          safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String((err as Error).message ?? err) };
      }
    },
    setExcluded: (jobId, excluded) => {
      try {
        applyStore!.setExcluded(jobId, excluded);
        for (const win of BrowserWindow.getAllWindows()) {
          safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: String((err as Error).message ?? err) };
      }
    }
  });

  ipcMain.handle('chat:send', (e, conversationId: number, text: string) => {
    // Slice #4 + v2 item 1 + v2 QA defects 1&2: when the user asks for jobs,
    // handleChatSend runs the search pipeline INSTEAD of the LLM (the LLM
    // never sees the message, so it can't race the modal with a refusal) and
    // narrates each stage as chat:status lines with small delays so they're
    // actually visible before 'jobs:results' opens the modal.
    const pipeline = async (input: string, onStatus: (s: string) => void) => {
      const parsedResume = getParsedResumeLite();
      // Issue #273: a fresh-match ask ("find me new matches") runs the sweep,
      // NOT the keyword-search pipeline (which auto-enqueues via the panel).
      // The sweep is presentation-only: results land in the panel with fit
      // scores; the chat narration asks before anything is queued.
      if (detectJobIntent(input) === 'fresh') {
        const executionId = `sweep-${conversationId}-${Date.now()}`;
        onStatus('Checking for new matches…');
        emitActivity({ executionId, type: 'started', operation: 'freshMatchSweep' });
        const { result, freshCount } = await runFreshSweepForChat().catch((err: unknown) => ({
          result: { jobs: [], seenSkipped: 0, allIds: [], error: err instanceof Error ? err.message : String(err) },
          freshCount: 0
        }));
        emitActivity({
          executionId,
          type: freshCount > 0 ? 'tool_completed' : (result.error ? 'failed' : 'tool_completed'),
          operation: 'freshMatchSweep',
          detail: result.error ?? `${freshCount} new match${freshCount === 1 ? '' : 'es'}`
        });
        if (result.error) onStatus(`Fresh-match check failed: ${result.error}`);
        else if (freshCount === 0) onStatus(`No new matches since the last check (jobs from the last ${FRESH_SWEEP_DAYS} days).`);
        else onStatus(`Found ${freshCount} new match${freshCount === 1 ? '' : 'es'} for your resume.`);
        // Return the sweep outcome so handleChatSend narrates with
        // freshMatchNarration — never the search narration.
        return { jobs: result.jobs, seenSkipped: result.seenSkipped, error: result.error, noResume: result.noResume, freshSweep: true };
      }
      // Bug 2: resume-match phrasings get an explicit resume-study line in
      // chat before the search narrates; plain searches skip it.
      if (detectJobIntent(input) === 'match') {
        const study = resumeStudyNarration(parsedResume);
        if (study) onStatus(study);
      }
      const executionId = `search-${conversationId}-${Date.now()}`;
      const keywords = deriveSearchKeywords(input, parsedResume);
      lastSearchKeywords = keywords;
      const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
      onStatus('Searching job feeds…');
      emitActivity({ executionId, type: 'started', operation: 'searchJobFeeds' });
      await delay(250);
      // The jobpond:search handler was registered on ipcMain; call the shared
      // searchJobPond helper directly. Errors must not look like zero results:
      // pass the reason through so the renderer shows an error + retry.
      const r = await searchJobPond({
        keywords,
        // Issue #112 defect 1: stream staged progress into the chat as each
        // source batch lands — no minutes-long silent "Searching job feeds…".
        onProgress: (source, countSoFar) => onStatus(progressNarration(source, countSoFar))
      }).catch((err: unknown) => ({
        error: err instanceof Error ? err.message : String(err)
      }));
      if ('error' in (r as { error?: string })) {
        // Issue #234: keep the failed-search state (error + kept keywords) in
        // the snapshot 'jobs:latest' serves — panel reopen must show the
        // error + Try again the chat copy points to, not "No jobs yet".
        lastJobs = failedSearchSnapshot(
          String((r as { error?: string }).error ?? 'search failed'),
          keywords
        );
        persistSearchError(searchErrorStateDir, lastJobs);
        const searchErr = String((r as { error?: string }).error ?? 'search failed');
        // Issue #234: carry the kept keywords on the 'jobs:results' payload so
        // the freshly-opened modal can show them too (snapshot on reopen does
        // the same via failedSearchSnapshot).
        (r as { keywords?: string[] }).keywords = keywords;
        emitActivity({
          executionId,
          type: 'failed',
          operation: 'searchJobFeeds',
          detail: searchErr
        });
        // Issue #169/#160: a timeout must be distinguished from "no jobs
        // found" — the spinner resets with a retryable message, not silence.
        // User directive: no mock fallback either — the failure is surfaced,
        // never silently replaced by fixture jobs with loopback URLs.
        // Error-handling audit: the sourcing-status policy names every failure
        // (incl. HTTP 502/429/503 that were SILENT before) — never a blank line.
        const statusLine = sourcingStatusLine(searchErr);
        if (statusLine) onStatus(statusLine);
        if (!e.sender.isDestroyed()) e.sender.send('jobs:results', r);
        return r as { error: string };
      }
      const jobs = (r as { jobs: Array<{ title?: string; fit?: { score?: number } }> }).jobs;
      // Issue #367: the search resolved — its activity row must ALWAYS get its
      // completion event, even for zero results (the old jobs.length>0-only
      // emit left the "Searching job feeds" row running forever).
      emitActivity({
        executionId,
        type: 'tool_completed',
        operation: 'searchJobFeeds',
        detail: `${Array.isArray(jobs) ? jobs.length : 0} matching roles`
      });
      // F1: when the pipeline fell back to sample jobs, say so BEFORE the
      // "Found N roles" line so the user knows these are not live listings.
      if ((r as { fallback?: boolean }).fallback) {
        onStatus('⚠️ Job feed unreachable — showing sample data');
      }
      if (Array.isArray(jobs) && jobs.length > 0) {
        onStatus(`Found ${jobs.length} matching roles`);
        await delay(300);
        onStatus(`Scoring ${jobs.length} jobs against your resume…`);
        emitActivity({ executionId, type: 'tool_call', operation: 'scoreJobs' });
        await delay(300);
        const best = jobs.find((j) => j.fit && typeof j.fit.score === 'number');
        if (best) {
          onStatus(`Top match: ${best.title ?? 'untitled role'} — ${best.fit!.score}%`);
          await delay(250);
        }
      }
      emitActivity({ executionId, type: 'tool_completed', operation: 'scoreJobs' });
      // Issue #375: a CHAT-initiated search never auto-enqueues. Tag the
      // payload so the renderer keeps these results display-only until the
      // user confirms through the plan/proceed flow (the apply-intent path).
      (r as { chatInitiated?: boolean }).chatInitiated = true;
      lastJobs = {
        // Issue #558: stale flag + cache age ride the reopen snapshot.
        // Issue #558 §2: so does the no-score ranking flag.
        ...clearSearchError((r as { jobs: unknown[] }).jobs ?? [], {
          stale: (r as { stale?: boolean }).stale,
          cachedAgeS: (r as { cachedAgeS?: number | null }).cachedAgeS,
          serverScored: (r as { serverScored?: boolean }).serverScored
        }),
        chatInitiated: true
      } as { jobs: unknown[] };
      clearPersistedSearchError(searchErrorStateDir);
      if (!e.sender.isDestroyed()) e.sender.send('jobs:results', r);
      return r as { jobs: unknown[] };
    };
    return handleChatSend(store!, conversationId, text, {
      onDelta: (convId, delta) => {
        if (!e.sender.isDestroyed()) {
          e.sender.send('chat:delta', convId, delta);
        }
      },
      onStatus: (convId, statusText) => sendChatStatus(e.sender, statusText),
      jobSearch: pipeline,
      // v0.4.0: apply intent always produces a plan card. Defect-2 gating:
      // ask-first AND guided (the default) render the card and wait for
      // Proceed; only full-auto starts immediately (per-job submit review and
      // the hard safety gates still apply on its own terms). An explicit
      // count ("the 3 best-fit jobs") scopes the plan — and the run — to the
      // top-N fit-ranked rows.
      applyIntent: async (text: string) => {
        const mode = settings!.getAutonomyMode();
        // Issue #560: the bare command ("apply to jobs for me") defaults the
        // batch to 10 (never the whole queue) and goes without the Proceed
        // gate — the one-sentence plan is shown and "stop" is the veto.
        // Scoped, counted, excluded, and reference instructions keep the
        // existing gated paths below.
        const bareApply = await isBareApplyCommand(text);
        let count = parseJobCount(text) ?? (bareApply ? BARE_APPLY_BATCH : null);
        // Issue #560 Feature 2: the quota gate. An exhausted key fires
        // nothing — the plain-words refill message is the whole reply. A
        // known remaining allowance caps the batch (the default 10 never
        // exceeds the key's allowance). No quota source on this build →
        // unlimited; #564's LicenseUsageStore wires in as the provider.
        {
          const remaining = quotaProvider.remaining();
          if (remaining !== null && remaining <= 0) {
            return {
              ok: true,
              started: false,
              queued: 0,
              quotaExhausted: true,
              quotaMessage: quotaExhaustedMessage(quotaProvider.allowance())
            };
          }
          if (remaining !== null) {
            count = count === null ? remaining : Math.min(count, remaining);
          }
        }
        // Issue #340 defect 2: company scope ("only: Acme Corp and Pixel
        // Works" / "do not include X") filters the plan BEFORE it is built.
        // The scope (not the raw count) decides plannedJobIds so the run
        // works exactly the scoped rows — a scoped empty plan must never
        // fall back to the whole queue.
        const scope = parseJobScope(text);
        // Issue #560 angle 3: the message's vague constraints ("remote only",
        // "not Amazon", "over 80k") meet the persisted "always" rules — both
        // constrain the plan pool before the count slices it.
        const resolvedIntent = await resolveChatIntent(text, {}, {});
        const messageFilters = resolvedIntent.kind === 'applyAll' ? resolvedIntent.filters : [];
        const chatFilters = mergeChatFilters(chatPreferenceFilters(settings!), messageFilters);
        // Issue #397 (fail-CLOSED per #369): an exclusion clause that is
        // detected but cannot be resolved to a concrete row in the queue must
        // NEVER plan — the plan would silently include whatever the user
        // meant to leave out. Ask the user to clarify instead.
        if (
          exclusionClarificationNeeded(
            text,
            applyStore!.list() as Array<{ title?: unknown; company?: unknown }>
          )
        ) {
          return { ok: true, started: false, queued: 0, clarifyExclusion: true };
        }
        let plan = buildCurrentPlan(mode, count, scope, chatFilters);
        // Issue #385: does the message reference a SPECIFIC displayed job
        // (a named company/title, or a demonstrative "that one")? Such a
        // reference must scope the plan to that job even when the queue
        // already holds an earlier plan's jobs — the prior full plan is
        // replaced, never re-narrated.
        const displayed = lastJobs as { jobs?: unknown[]; chatInitiated?: boolean } | null;
        const ref =
          displayed?.chatInitiated && Array.isArray(displayed.jobs)
            ? matchDisplayedReference(displayed.jobs, text)
            : { matched: [], referenced: false, unmatched: false };
        // Issue #420: an apply intent naming a job that lives in the
        // Applications ledger must be STATE-AWARE. When no displayed result
        // matched, look at the ledger itself: a FAILED job is deflected with
        // its actual state (retry from the ledger / "plan it fresh"), a
        // terminal job (submitted/interview/cancelled) is not re-applied, and
        // a QUEUED named row is planned as exactly that row (#387's named
        // pick, ledger edition). Narration never asserts the job is included
        // in a run it isn't queued for.
        if (ref.matched.length === 0) {
          const ledgerRef = matchLedgerReference(
            applyStore!.list() as Array<{
              job_id: string;
              title: string;
              company: string;
              state: string;
              excluded?: number;
            }>,
            text
          );
          if (ledgerRef.matched.length > 0) {
            const wantsFreshRetry = /\bplan\s+(?:it|that|this|them|those|one)?\s*fresh\b|\bre-?queue\b/i.test(text);
            const namedFailed = ledgerRef.matched.filter((r) => r.state === 'failed');
            const namedPlanRows = ledgerRef.matched.filter(
              (r) => r.state === 'queued' && !r.excluded
            );
            // "plan it fresh": the legal retry path (failed -> queued) for
            // just the named row(s), then a plan scoped to them — never the
            // whole queue.
            if (wantsFreshRetry && namedFailed.length > 0) {
              const requeued: string[] = [];
              for (const r of namedFailed) {
                try {
                  applyStore!.setState(r.job_id, 'queued');
                  requeued.push(r.job_id);
                } catch {
                  // illegal transition (row vanished / already queued) — skip
                }
              }
              if (requeued.length > 0) {
                safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
                plan = buildCurrentPlan(mode, count, scope);
                plan = scopePlanToJobIds(plan, new Set(requeued));
                if (plan.jobs.length > 0) {
                  plannedJobIds = new Set(plan.jobs.map((j) => j.jobId));
                  supersedePendingPlans(plans, plan.id);
                  plans.set(plan.id, plan);
                  if (waitsForProceed(mode)) {
                    return {
                      ok: true,
                      started: false,
                      queued: plan.jobs.length,
                      pendingConfirmation: true,
                      plan,
                      requeuedFailed: plan.jobs.length
                    };
                  }
                  const outcome = await startApplyRun({
                    profileId: lastRunProfile ?? DEFAULT_PROFILE_ID,
                    chatId: conversationId
                  });
                  if (outcome.ok && outcome.started) plan.status = 'started';
                  plans.set(plan.id, plan);
                  return { ...outcome, plan, requeuedFailed: plan.jobs.length };
                }
              }
            }
            if (namedPlanRows.length > 0) {
              plan = buildCurrentPlan(mode, count, scope);
              plan = scopePlanToJobIds(plan, new Set(namedPlanRows.map((r) => r.job_id)));
              if (plan.jobs.length > 0) {
                plannedJobIds = new Set(plan.jobs.map((j) => j.jobId));
                supersedePendingPlans(plans, plan.id);
                plans.set(plan.id, plan);
                if (waitsForProceed(mode)) {
                  return {
                    ok: true,
                    started: false,
                    queued: plan.jobs.length,
                    pendingConfirmation: true,
                    plan
                  };
                }
                const outcome = await startApplyRun({
                  profileId: lastRunProfile ?? DEFAULT_PROFILE_ID,
                  chatId: conversationId
                });
                if (outcome.ok && outcome.started) plan.status = 'started';
                plans.set(plan.id, plan);
                return { ...outcome, plan };
              }
            }
            // Named rows exist but none is queueable: deflect with the actual
            // state — never the generic how-to, never an inclusion claim.
            // A named QUEUED-but-excluded row falls through to the existing
            // scope/queue narration instead of a contradictory state line.
            const blocker = ledgerRef.matched.find((r) => r.state !== 'queued');
            if (blocker) {
              return {
                ok: true,
                started: false,
                queued: 0,
                ledgerJob: { title: blocker.title, company: blocker.company, state: blocker.state ?? 'unknown' }
              };
            }
          }
        }
        // Issue #417: a named reference must ALSO resolve against the CURRENT
        // QUEUE — the user queued those jobs. Round 13: a real 19-job queue,
        // resume present, no chatInitiated displayed results → the named pick
        // fell through the displayed-only bridge and the plan became the whole
        // queue. Resolution order: displayed results first (#385/#379), then
        // the state-aware ledger deflection (#420), then the queue (#417).
        // A specific reference matching NEITHER is fail-closed (clarifying
        // question, never queue-wide).
        let queueRefMatched: string[] | null = null;
        if (!ref.referenced || ref.unmatched) {
          const qref = matchQueueReference(applyStore!.list(), text);
          if (qref.matchedIds.length > 0) {
            queueRefMatched = qref.matchedIds;
          } else if (!ref.referenced) {
            ref.referenced = qref.referenced;
            ref.unmatched = qref.unmatched;
          }
        }
        // Issue #379: apply intent over DISPLAYED chat-search results. A
        // chat-initiated search is display-only (#375 — never auto-enqueued),
        // so an apply intent on a fresh profile used to build an EMPTY plan
        // and dead-end. The apply message itself IS the user's confirmation:
        // bridge exactly the referenced displayed results into the queue at
        // this moment (user-initiated, not auto), then rebuild the plan.
        let bridgedFromSearch: number | undefined;
        if (ref.referenced && ref.matched.length === 0 && queueRefMatched === null) {
          // Issue #385: a specific reference matching NO displayed job is
          // answered plainly — no plan, and never the whole set as fallback.
          return { ok: true, started: false, queued: 0, noMatchedJob: true };
        }
        if (ref.matched.length > 0) {
          const queuedIds = new Set(
            (applyStore!.list() as Array<{ job_id?: string }>).map((r) => r.job_id)
          );
          let bridged = 0;
          for (const safe of ref.matched) {
            approvals!.approve(safe);
            if (!queuedIds.has(safe.id)) {
              try {
                applyStore!.enqueue({
                  id: safe.id,
                  title: safe.title,
                  company: safe.company,
                  url: safe.url,
                  source: safe.source,
                  fitScore: safe.fitScore,
                  ceFitScore: safe.ceFitScore
                });
                bridged++;
              } catch {
                // approvals.db already has it; the rebuild below re-reads the
                // queue — an enqueue hiccup must not fail the apply intent.
              }
            }
          }
          if (bridged > 0) bridgedFromSearch = bridged;
          for (const win of BrowserWindow.getAllWindows()) {
            safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
          }
          plan = buildCurrentPlan(mode, count, scope);
          // #385: scope the plan (and the run, via plannedJobIds) to the
          // referenced jobs only. A reference that survives validation but
          // isn't queueable anymore (already submitted/failed) plans nothing
          // — that must never fall through to running the WHOLE queue.
          plan = scopePlanToJobIds(plan, new Set(ref.matched.map((j) => j.id)));
          if (plan.jobs.length === 0) {
            return { ok: true, started: false, queued: 0, noMatchedJob: true };
          }
        } else if (plan.jobs.length === 0) {
          const selected =
            displayed?.chatInitiated && Array.isArray(displayed.jobs)
              ? selectDisplayedJobsForApply(displayed.jobs, { message: text, count, scope })
              : [];
          if (selected.length > 0) {
            for (const safe of selected) {
              approvals!.approve(safe);
              try {
                applyStore!.enqueue({
                  id: safe.id,
                  title: safe.title,
                  company: safe.company,
                  url: safe.url,
                  source: safe.source,
                  fitScore: safe.fitScore,
                  ceFitScore: safe.ceFitScore
                });
              } catch {
                // approvals.db already has it; the rebuild below re-reads the
                // queue — an enqueue hiccup must not fail the apply intent.
              }
            }
            for (const win of BrowserWindow.getAllWindows()) {
              safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
            }
            bridgedFromSearch = selected.length;
            plan = buildCurrentPlan(mode, count, scope);
          }
        }
        // Issue #417: a queue-resolved named reference scopes the plan (and
        // the run, via plannedJobIds) to the matched rows ONLY — whatever the
        // queue size, even with a resume present.
        if (queueRefMatched !== null) {
          plan = scopePlanToJobIds(plan, new Set(queueRefMatched));
          if (plan.jobs.length === 0) {
            return { ok: true, started: false, queued: 0, noMatchedJob: true };
          }
        }
        plannedJobIds =
          count || scope || ref.matched.length > 0 || queueRefMatched !== null
            ? new Set(plan.jobs.map((j) => j.jobId))
            : null;
        // Issue #398: a new apply intent supersedes every still-pending plan —
        // otherwise multiple plan cards have live Proceed buttons and a stale
        // plan built from an earlier queue state can be started.
        supersedePendingPlans(plans, plan.id);
        plans.set(plan.id, plan);
        // Issue #340: a scope naming no queued job matches NOTHING — hold the
        // (empty) plan for confirmation even in full-auto. Falling through to
        // startApplyRun would drop the empty scope and run the WHOLE queue —
        // the exact defect.
        if (scope && plan.jobs.length === 0) {
          return {
            ok: true,
            started: false,
            queued: 0,
            pendingConfirmation: true,
            plan,
            ...(bridgedFromSearch ? { bridgedFromSearch } : {})
          };
        }
        if (waitsForProceed(mode) && !bareApply) {
          return {
            ok: true,
            started: false,
            queued: plan.jobs.length,
            pendingConfirmation: true,
            plan,
            ...(bridgedFromSearch ? { bridgedFromSearch } : {})
          };
        }
        const outcome = await startApplyRun({ profileId: lastRunProfile ?? DEFAULT_PROFILE_ID, chatId: conversationId });
        if (outcome.ok && outcome.started) plan.status = 'started';
        plans.set(plan.id, plan);
        return {
          ...outcome,
          plan,
          ...(bareApply
            ? {
                planSentenceText: planSentence(
                  { kind: 'applyAll', batch: count ?? null, filters: chatFilters },
                  { defaultBatch: BARE_APPLY_BATCH }
                )
              }
            : {}),
          ...(bridgedFromSearch ? { bridgedFromSearch } : {})
        };
      },
      // Issue #560 angle 3: "always remote only" persists as a source-labeled
      // standing rule (chat-sourced, the message as evidence) and applies to
      // every future plan via chatPreferenceFilters.
      savePreference: (filter: ChatFilter, message: string) => {
        saveChatPreference(settings!, filter, message);
        return {
          message: `Got it — saved as a standing rule from this chat: ${describeChatFilter(filter)}. It applies to every future plan until you remove it in Settings.`
        };
      },
      // Issue #560: the intent layer's view of the visible queue — fit-ranked
      // queued rows; references resolve against it in display order. `current`
      // is the row the run is mid-way through (angle 4's "skip this one").
      intentContext: () => ({
        queue: applyStore!.queued().map((r) => ({
          jobId: r.job_id,
          title: r.title,
          company: r.company,
          fitScore: r.fitScore
        })),
        current: mapChatRow(
          applyStore!.list().find((r) => r.state === 'filling' || r.state === 'awaiting-review') ?? null
        ),
        defaultBatch: BARE_APPLY_BATCH
      }),
      // Issue #560 angle 4: "skip this one" — the row the run is working
      // drops to skipped with its reason; the chain advances past it.
      skipCurrentJob: () => {
        const row = applyStore!.list().find((r) => r.state === 'filling' || r.state === 'awaiting-review');
        if (!row) {
          return { message: runControlNarration({ action: 'skipped', row: null }) };
        }
        try {
          applyStore!.setState(row.job_id, 'skipped', 'skipped from chat — the run continues with the next job');
        } catch {
          // the row reached a terminal state mid-skip — nothing to skip
        }
        for (const win of BrowserWindow.getAllWindows()) {
          safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
        }
        return {
          message: runControlNarration({
            action: 'skipped',
            row: { jobId: row.job_id, title: row.title, company: row.company }
          })
        };
      },
      // Issue #560 angle 4: "not that company" — the company's queued rows
      // cancel; submitted rows stay on record.
      skipCompanyJobs: (company: string) => {
        let cancelled = 0;
        if (company) {
          const needle = company.toLowerCase();
          for (const r of applyStore!.list()) {
            if (
              r.state === 'queued' &&
              r.company.toLowerCase().includes(needle)
            ) {
              try {
                applyStore!.setState(r.job_id, 'cancelled', `company skipped from chat (${company})`);
                cancelled += 1;
              } catch {
                // the row vanished mid-skip — not counted
              }
            }
          }
          for (const win of BrowserWindow.getAllWindows()) {
            safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
          }
        }
        return { message: runControlNarration({ action: 'company-skipped', company, cancelled }) };
      },
      // Issue #560 angle 5: "did it work?" — the run's honest verdict from
      // the ledger slice this run appended, plus where the evidence lives.
      runStatus: () => {
        const running = applyStore!.controlAutopilotOn();
        const records = runOutcomesFile
          ? readRunOutcomesSince(runOutcomesFile, runReportStartRecord)
          : [];
        return {
          message: runStatusReply({
            records,
            running,
            planned: plannedJobIds && plannedJobIds.size > 0 ? plannedJobIds.size : undefined
          })
        };
      },
      // Issue #265: queue-management intents act on queue state through the
      // panel's own actions. Destructive wipes arm first (issue #189's two-step
      // pattern) and execute only on an explicit confirmation phrase. Returns
      // null to fall through to normal routing (this is not a queue action).
      queueManage: (text: string, intent: JobIntent) => {
        const armed = queueManager.isArmed();
        // Armed window: an explicit confirmation phrase executes the wipe;
        // ANY other message closes the window (a stale armed state must never
        // fire on an unrelated later "go ahead" in ordinary chat).
        if (armed) {
          if (matchesQueueConfirm(text)) return queueManager.confirmWipe();
          queueManager.disarm();
        }
        switch (intent) {
          case 'queue-clear':
            return queueManager.armWipe();
          case 'queue-stop':
            return queueManager.stop();
          case 'queue-remove-failed':
            return queueManager.removeFailed();
          case 'queue-include':
            return queueManager.includeAll();
          default:
            return null;
        }
      },
      detectIntent: (t) => detectJobIntent(t) !== null || isJobIntent(t),
      // PR-K: the MANAGE control toolset wired to the control plane's DB
      // operations. control-pause/resume use the #248 pauseQueued/resumePaused
      // mechanics; control-stop runs the same stopAll path as the Stop button.
      controlTool: (tool: ControlToolName) => {
        try {
          switch (tool) {
            case 'control-stop': {
              // Issue #402: no run live → nothing to stop; never narrate a
              // stop partition for a run that doesn't exist.
              if (!applyStore?.controlAutopilotOn())
                return { ok: true, message: 'No active run — nothing to pause or stop. Stop remains in effect: nothing will restart on its own.' };
              // Issue #362: partition the queue BEFORE the stop so the counts
              // add up to the queue total (filled + failed + cancelled +
              // skipped + excluded = total) — never "0 cancelled, 21 skipped"
              // for a 23-job queue with a failed card.
              const before = partitionQueueForStop((applyStore?.list() ?? []) as QueueRowLike[]);
              const r = stopAllApplyRows();
              if (!r.ok) return { ok: false, message: `I couldn't stop the run: ${r.error ?? 'unknown error'}.` };
              if (before.total === 0)
                return { ok: true, message: 'Nothing was running — the queue is already idle. Stop remains in effect: nothing will restart on its own.' };
              const counts = stopRunNarration(before).replace(/^Stopped\. /, '').replace(/\.$/, '');
              return { ok: true, message: `${counts}. Stop remains in effect: nothing will restart on its own. 0 jobs applied by me.` };
            }
            case 'control-pause': {
              const paused = applyStore?.pauseQueued('paused from chat') ?? [];
              return {
                ok: true,
                message:
                  paused.length === 0
                    ? 'No queued jobs to pause.'
                    : `Paused ${paused.length} queued job${paused.length === 1 ? '' : 's'} — they stay in place until you say resume.`
              };
            }
            case 'control-resume': {
              const resumed = applyStore?.resumePaused() ?? [];
              return {
                ok: true,
                message:
                  resumed.length === 0
                    ? 'No paused jobs to resume — nothing was paused from a stop. Say "find jobs" or "apply" to start new work.'
                    : `Resumed ${resumed.length} paused job${resumed.length === 1 ? '' : 's'} back into the queue.`
              };
            }
            case 'control-status': {
              const rows = applyStore?.list() ?? [];
              const byState = new Map<string, number>();
              for (const r of rows) byState.set(r.state, (byState.get(r.state) ?? 0) + 1);
              const parts = [...byState.entries()].map(([s, n]) => `${n} ${s}`);
              return {
                ok: true,
                message: parts.length === 0 ? 'The queue is empty.' : `Current queue state: ${parts.join(', ')}.`
              };
            }
            case 'control-tally': {
              const rows = applyStore?.list() ?? [];
              const applied = rows.filter((r) => r.state === 'submitted').length;
              return {
                ok: true,
                message: `${rows.length} item${rows.length === 1 ? '' : 's'} in the queue, ${applied} submitted application${applied === 1 ? '' : 's'} total.`
              };
            }
            default:
              return null;
          }
        } catch (err) {
          return { ok: false, message: `The control action failed: ${String((err as Error).message ?? err)}.` };
        }
      },
      // Fix 1: every chat turn (even "hi") emits activity through the tracker.
      onActivity: (event) =>
        activityTracker.emit({
          ...event,
          timestamp: Date.now(),
          humanReadable: humanizeOperation(event.operation),
          status: 'running'
        }),
      // v2 settings spec: the agent pulls experience answers from the Career
      // history tab's structured roles.
      // Issue #406: every LLM turn also gets the app's REAL state (queue
      // counts per status, last search result count, run status, recent
      // pipeline narrations) so its state claims are grounded — it can say
      // "3 jobs are queued" when 3 are queued, and can never honestly claim
      // "0 queued / no search ran" against the ledger.
      context: (() => {
        const rows = (applyStore?.list?.() ?? []) as Array<{
          state?: string;
          excluded?: number | boolean;
        }>;
        const appState = summarizeAppState(rows, lastJobs as LastJobsSnapshot | null);
        const recentNarrations = (
          store!.loadMessages(conversationId) as Array<{ role: string; content: string }>
        )
          .filter((m) => m.role === 'assistant')
          .slice(-3)
          .map((m) => m.content);
        return {
          careerRoles: settings!.getPreference('careerRoles') ?? [],
          appState: { ...appState, recentNarrations }
        };
      })()
    });
  });

  // v0.4.0 plan card: Proceed starts the run through startApplyRun; Cancel is
  // a no-op that records a confirmation message. Both update the plan state.
  ipcMain.handle(
    'chat:plan',
    async (
      _e,
      req?: {
        action?: 'proceed' | 'cancel';
        planId?: string;
        profileId?: string;
        conversationId?: number;
      }
    ) => {
      const action = req?.action === 'cancel' ? 'cancel' : 'proceed';
      const existing = req?.planId ? plans.get(req.planId) : undefined;
      // A cancelled count-scoped plan releases its run scope — a later
      // a later run start must work the whole queue again. Issue #239: release
      // to the EMPTY-set drained marker, not null — null reads as "whole
      // queue" to the auto-advance, so a cancel mid-run let it continue into
      // unplanned rows once the planned ones drained. startApplyRun re-opens
      // an empty scope for a fresh explicit run.
      if (action === 'cancel') plannedJobIds = new Set();
      if (!existing) {
        if (action === 'cancel') {
          return {
            ok: true,
            message: 'Cancelled — nothing was started.',
            plan: null
          };
        }
        const outcome = await startApplyRun({
          profileId: req?.profileId ?? lastRunProfile ?? DEFAULT_PROFILE_ID,
          chatId: req?.conversationId ?? null
        });
        const message = outcome.ok
          ? outcome.started
            ? `Started — working through ${outcome.queued ?? 0} job${outcome.queued === 1 ? '' : 's'} now.`
            : 'Your apply queue is empty — search for jobs first?'
          : `I couldn't start the run${outcome.error ? `: ${outcome.error}` : ''}. Try again.`;
        return { ...outcome, message, plan: null };
      }
      const res = await applyPlanAction(action, existing, {
        start: () =>
          startApplyRun({
            profileId: req?.profileId ?? lastRunProfile ?? DEFAULT_PROFILE_ID,
            chatId: req?.conversationId ?? null
          })
      });
      plans.set(res.plan.id, res.plan);
      // Issue #398: a cancel resolves INLINE on its own plan card — no bottom
      // chat bubble repeating "Cancelled — nothing was started."
      if (action === 'cancel') return res;
      if (typeof req?.conversationId === 'number' && store) {
        const assistant = store.appendMessage(req.conversationId, 'assistant', res.message);
        return { ...res, assistant };
      }
      return res;
    }
  );

  ipcMain.handle('jobs:latest', () => lastJobs);

  // Retry a failed JobPond search with the same keywords; re-sends
  // 'jobs:results' (success or a fresh error) to the requesting window.
  ipcMain.handle('jobs:retry', (e) => {
    if (!lastSearchKeywords) return { ok: false };
    const keywords = lastSearchKeywords;
    const result = searchJobPond({ keywords })
      .then((r) => {
        lastJobs = 'jobs' in (r as { jobs?: unknown[] })
          ? clearSearchError(((r as { jobs: unknown[] }).jobs as unknown[]) ?? [], {
              stale: (r as { stale?: boolean }).stale,
              cachedAgeS: (r as { cachedAgeS?: number | null }).cachedAgeS,
              serverScored: (r as { serverScored?: boolean }).serverScored
            })
          : lastJobs; // non-jobs payloads shouldn't wipe an error snapshot
        if ('jobs' in (lastJobs as { jobs?: unknown[] })) {
          clearPersistedSearchError(searchErrorStateDir);
        }
        return r;
      })
      .catch((err: unknown) => ({
        error: err instanceof Error ? err.message : String(err)
      }))
      .then((r) => {
        // Issue #234: a retried search that fails again keeps the failed-search
        // snapshot (error + keywords) so panel reopen still shows Try again.
        lastJobs = 'jobs' in (r as { jobs?: unknown[] })
          ? clearSearchError(((r as { jobs: unknown[] }).jobs as unknown[]) ?? [], {
              stale: (r as { stale?: boolean }).stale,
              cachedAgeS: (r as { cachedAgeS?: number | null }).cachedAgeS,
              serverScored: (r as { serverScored?: boolean }).serverScored
            })
          : failedSearchSnapshot(
              String((r as { error?: string }).error ?? 'search failed'),
              keywords
            );
        if ('error' in (lastJobs as { error?: string })) {
          persistSearchError(
            searchErrorStateDir,
            lastJobs as Parameters<typeof persistSearchError>[1]
          );
        } else {
          clearPersistedSearchError(searchErrorStateDir);
        }
        if (!e.sender.isDestroyed()) e.sender.send('jobs:results', r);
        return r;
      });
    void result;
    return { ok: true };
  });


  ipcMain.handle('jobs:approve', (_e, job) => {
    // security-2 (issue #25): the renderer is the less-trusted boundary —
    // validate the payload before persisting; only known fields survive.
    // Issue #282 D2: validateApprovalJob now round-trips its own flattened
    // output (fitScore/matchedKeywords), so this single gate validation keeps
    // the fit data through approve()'s internal re-validation instead of
    // nulling it (the QA-observed fit_score null in approvals.db).
    const safe = validateApprovalJob(job);
    approvals!.approve(safe);
    // Issue #283 D4 (approve-inverted queue, V14-1): an approved search result
    // is QUEUED BY DEFAULT the moment it lands — enqueue immediately (same
    // idempotent-per-job_id mechanics the plan/run path uses) and broadcast,
    // so the Jobs panel shows the Queued / Don't-apply chips and a correct
    // queued count right away instead of waiting for a plan or run start.
    try {
      applyStore!.enqueue({
        id: safe.id,
        title: safe.title,
        company: safe.company,
        url: safe.url,
        source: safe.source,
        fitScore: safe.fitScore,
        ceFitScore: safe.ceFitScore
      });
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
    } catch {
      // The approvals DB write already succeeded; a queue hiccup must not
      // fail the approval — the next plan/run start re-enqueues (idempotent).
    }
    return { ok: true };
  });

  ipcMain.handle('jobs:approvals', () => approvals!.list());

  ipcMain.handle('jobs:unapprove', (_e, jobId: string) => {
    approvals!.remove(jobId);
    return { ok: true };
  });

  // ── Slice #5: apply-er ────────────────────────────────────────────────
  /**
   * Start (or continue) the apply run. Shared by the renderer's "Start
   * applying" button (apply:start) and the chat's apply-intent route — both
   * must honor the same gate, profile selection, fit-ranked queueing and
   * memory refresh. Returns the run's outcome so the chat can narrate what
   * actually happened (never a silent announce-then-drop).
   */
  const startApplyRun = async (opts?: { profileId?: string; chatId?: number | null }): Promise<{
    ok: boolean; started?: boolean; queued?: number; blocked?: string[]; error?: string;
    runId?: string;
  }> => {
    // v2 user decision: applications are BLOCKED until required profile info
    // (name+email) and email access exist. Skipped-onboarding users can chat
    // freely but cannot apply — and the agent never guesses missing answers.
    const blocked = (() => {
      const missing: string[] = [];
      if (!settings!.hasProfileRequirements()) missing.push('profile');
      if (!settings!.emailConfigured()) missing.push('email');
      return missing;
    })();
    if (blocked.length > 0) {
      return { ok: false, blocked, error: 'fill in the required details first' };
    }
    // v1.0 licensing (§4.1): the run-start gate — the ATOMIC refusal point.
    // Flag ON + no valid license/trial + queued rows → refuse BEFORE any
    // browser launch, before the control-plane start, before anything: the
    // whole batch stays queued and one clean refusal surfaces. Flag OFF (the
    // shipped default) → this never fires.
    if (!applyAutomationAllowed() && applyStore!.queued().length > 0) {
      return { ok: false, blocked: ['license'], error: LICENSE_REQUIRED_MESSAGE };
    }
    // Issue #560 Feature 2: the atomic quota refusal — an exhausted key never
    // launches anything, from ANY entry point (panel, Proceed, chat). Same
    // shape as the license refusal above; #564's provider wires in at
    // quotaProvider.
    {
      const quotaRemaining = quotaProvider.remaining();
      if (quotaRemaining !== null && quotaRemaining <= 0 && applyStore!.queued().length > 0) {
        return {
          ok: false,
          blocked: ['quota'],
          error: quotaExhaustedMessage(quotaProvider.allowance())
        };
      }
    }
    // Issue #153: the run's named Chrome profile (default = legacy behavior).
    // 'default' never reaches launchForProfile; invalid ids fall back too.
    const requested = opts?.profileId;
    lastRunProfile =
      typeof requested === 'string' &&
      requested !== DEFAULT_PROFILE_ID &&
      profileRegistry?.getProfile(requested)
        ? requested
        : DEFAULT_PROFILE_ID;
    // Actify replication #4: profile-in-use pre-flight. If the designated
    // profile's user-data-dir is locked by a live browser (Singleton* lock
    // artifacts), block BEFORE the run starts instead of discovering it as a
    // mid-run failure on job 1. Blocks — never kills or swaps the profile.
    {
      const dirs: string[] = [];
      if (profileRegistry) {
        dirs.push(profileRegistry.profileDir(lastRunProfile));
        if (lastRunProfile !== DEFAULT_PROFILE_ID) {
          const resolved = profileRegistry.resolveProfile(lastRunProfile);
          if (resolved) dirs.push(resolved.userDataDir);
        }
      }
      if (chromeProfileRoot) dirs.push(chromeProfileRoot);
      if (dirs.length > 0 && anyProfileDirLocked(dirs)) {
        return {
          ok: false,
          blocked: [PROFILE_IN_USE_BLOCK],
          error: profileInUseMessage()
        };
      }
    }
    // Move slice #4 approvals into the apply queue (one job at a time).
    // Issue #155: carry the approval payload's fitScore (from the
    // deterministic ranker) so the queue processes best-fit first.
    enqueueApprovalsIntoQueue();
    // Issue #260: an explicit user restart lifts the run-stop latch armed by
    // apply:cancel-all — the auto-advance works again from here on.
    agent!.resumeRun();
    // PR-A: an explicit run start re-arms the runtime gate (a previous STOP
    // left autopilot_enabled=0; only the user restarts it).
    applyStore!.enableAutopilot();
    // PR-B: write the run.json hint (orphan-sweep breadcrumb). The DB is the
    // authority for state; this file exists only for startup cleanup.
    {
      const control = applyStore!.getControl();
      const runId = `run-${control.stop_epoch}`;
      // Batch 2: bind this run to the chat that started it (C-Hybrid step 9).
      // Cards + apply activity route into that conversation's timeline.
      currentRun = { runId, chatId: opts?.chatId ?? null };
      // Issue #560: a fresh chat-bound run gets a fresh report capture point.
      runReported = false;
      runReportStartRecord =
        currentRun.chatId != null
          ? countRunOutcomeRecords(runOutcomesFilePath(app.getPath('userData')))
          : 0;
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:run-chat', currentRun);
      }
      fs.writeFileSync(path.join(app.getPath('userData'), 'run.json'), JSON.stringify({
        run_id: runId,
        epoch: control.stop_epoch,
        chat_id: currentRun.chatId,
        pid: process.pid,
        chromePid: 0,
        chromeCreateTime: 0
      }));
    }
    // Issue #239: an EMPTY scope is a drained plan's "nothing may auto-start
    // until a new run re-opens it" marker. An explicit startApplyRun call
    // (Proceed / a chat apply-intent / a new plan) IS that new run — re-open the
    // scope so the run works the whole queue again. A non-empty scope means
    // the plan is still live: keep filtering.
    if (plannedJobIds && plannedJobIds.size === 0) plannedJobIds = null;
    const allQueued = applyStore!.queued();
    // Explicit-count plan scope: the run works only the planned rows (in the
    // same fit-ranked order); queued rows outside the plan stay queued.
    // Issue #312: a STALE scope matching no queued row must never make the
    // explicit run a silent no-op (row stuck at OPENING forever) — fall back
    // to the whole queue and reopen the scope. Issue #551: the fallback is
    // reserved for a DEAD scope (rows gone from the store) — a plan whose
    // rows are merely ACTIVE (review pause / filling) never widens the run.
    const selected = selectRunQueue(allQueued, plannedJobIds, applyStore!.list());
    if (selected.scopeReopened) plannedJobIds = null;
    const queue = selected.queue;
    const next = queue[0];
    // Issue #157: refresh the per-company memory cache before the run so the
    // agent's sync lookup serves fresh facts (gateway round-trip, non-blocking).
    const companies = [...new Set(queue.map((r) => r.company))];
    void refreshMemoryCompanyCache(companies);
    if (next) {
      void agent!.processJob(next.job_id).catch((err: unknown) => {
        // Issue #295: a start refused because another op is in flight must
        // surface on the row — never a silent swallow (the row would sit in
        // "Opening…" looking live while nothing runs).
        const message = String((err as Error)?.message ?? err);
        if (isBusyInFlightError(message)) {
          try {
            applyStore!.setNote(next.job_id, 'Another application is being processed — this one will follow.');
          } catch { /* row vanished */ }
          return;
        }
        // Non-busy failures already landed on the row via doProcessJob's own
        // catch; nothing else to surface here.
      });
    }
    return { ok: true, started: !!next, queued: queue.length, profileId: lastRunProfile, runId: currentRun?.runId };
  };

  ipcMain.handle('apply:start', async (_e, opts?: { profileId?: string }) =>
    startApplyRun(opts));

  // ── Issue #153: named Chrome profile registry CRUD + last-used readout ──
  ipcMain.handle('profiles:list', () => profileRegistry?.listProfiles() ?? []);
  ipcMain.handle('profiles:create', (_e, name: string, seedFromUserProfile: boolean) => {
    try {
      return { ok: true, profile: profileRegistry!.createProfile(name, { seedFromUserProfile }) };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });
  ipcMain.handle('profiles:delete', (_e, id: string) => {
    try {
      return { ok: profileRegistry!.deleteProfile(id) };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });
  ipcMain.handle('profiles:last-used', () => {
    // Session.json is written by the agent launch path; lastRunProfile covers
    // the in-session case. Prefer whichever is fresher (session wins if fresh).
    return { profileId: lastRunProfile, session: readSessionSafe() };
  });

  ipcMain.handle('apply:queue', () => applyStore!.list());
  // Analytics layer (axis 4): aggregate the apply journal + ledger into the
  // per-platform / failure-reason / time metrics the Analytics view shows.
  // Everything is read from the local stores — nothing new is tracked,
  // nothing leaves the machine.
  ipcMain.handle('analytics:get', () =>
    assembleFromStore(
      applyJournal ? applyJournal.read() : [],
      applyStore!.list()
    )
  );
  // Issue #340 (defect B): the DB control table is the authority for "a run
  // is live". The renderer seeds runLive from this at startup; a broadcast
  // alone cannot distinguish a live run from recovered rows, which is how a
  // stale overlay survived relaunch.
  ipcMain.handle('apply:run-live', () => ({ live: applyStore!.controlAutopilotOn() }));

  // Actify replication §1.4-1: the renderer recovers the last run's counts
  // from the durable ledger on mount — a reload doesn't lose the narrative.
  ipcMain.handle('apply:get-run-outcomes', () =>
    runOutcomesFile ? recoverLastRunCounts(runOutcomesFile) : null
  );

  // Feature 5 (Actify replication): per-job log — read-only evidence.
  // 'apply:get-job-log' backfills the dialog; 'apply:job-log' streams live
  // entries while the job is active. No actions are offered from the dialog.
  ipcMain.handle('apply:get-job-log', (_e, jobId: string) => jobLogs.tail(String(jobId ?? '')));

  // Approve-inverted queue: toggle the "don't apply" flag on a queue row.
  // Excluded rows keep their state; the agent's queued() skips them, and
  // re-including returns the row to the working queue.
  ipcMain.handle('apply:toggle-excluded', (_e, jobId: string, excluded: boolean) => {
    try {
      const row = applyStore!.setExcluded(String(jobId ?? ''), !!excluded);
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true, row };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  ipcMain.handle('apply:submit', async (_e, jobId: string, answers?: Record<string, string>) => {
    // Issue #23 (bugs-7): a second submit while one is in flight is rejected
    // by the single-flight guard without clicking the form again.
    // Issue #32 (features-6): review-panel answers for unmapped questions are
    // filled into the live form before the submit click.
    try {
      // Issue #506: the owner's edit of an AI-drafted answer WINS — it also
      // overwrites the library entry the draft wrote. Untouched drafts and
      // cleared inputs never override.
      for (const o of ownerEditedDrafts(lastReview?.drafted ?? [], answers ?? {})) {
        learned!.save(o.question, o.answer);
        rememberText(learnedAnswerFact(o.question, o.answer), 'fact');
        safeSend(BrowserWindow.getAllWindows(), 'apply:learned', undefined);
      }
      await agent!.submit(jobId, answers ?? {});
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // PR-C §3: resolve an UNKNOWN_SUBMIT item — (1) page confirmation via the
  // gated browser re-probe, (2) IMAP confirmation-email search (read-only,
  // apply-otp privacy rules: only the outcome leaves the path). Explicit
  // user action — never an automatic retry.
  ipcMain.handle('apply:verify', async (_e, jobId: string) => {
    try {
      const row = applyStore!.getByJobId(String(jobId ?? ''));
      if (!row || row.state !== 'unknown-submit') {
        return { ok: false, error: 'row is not in unknown-submit state' };
      }
      const res = await resolveUnknownSubmit({
        company: row.company,
        fetchMessages: async () => {
          const cfg = settings!.getEmailConfig();
          if (!cfg) return [];
          const msgs = await fetchRecentMessages(
            { host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password },
            30
          );
          return msgs.map((m) => ({ uid: m.uid, from: m.from, subject: m.subject, date: m.date, body: m.snippet }));
        }
      });
      if (res.outcome === 'submitted') {
        applyStore!.verifyUnknownSubmit(row.job_id, 'submitted');
      } else {
        applyStore!.setNote(row.job_id, res.note);
      }
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true, outcome: res.outcome, note: res.note };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // PR-C §3: explicit user resolution — "I applied manually / it's confirmed"
  // or "it did not go through". Writes the outcome into the dedupe store
  // either way (markUnknownSubmit already wrote the key).
  ipcMain.handle('apply:resolve-unknown', (_e, jobId: string, outcome: 'submitted' | 'not-applied') => {
    try {
      if (outcome !== 'submitted' && outcome !== 'not-applied') {
        return { ok: false, error: 'invalid outcome' };
      }
      applyStore!.verifyUnknownSubmit(String(jobId ?? ''), outcome);
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Issue #32 (ux-1): "don't apply" — awaiting-review -> cancelled, no page
  // interaction, excluded from retry/auto-processing (terminal state).
  ipcMain.handle('apply:cancel', (_e, jobId: string) => {
    try {
      blockerRegistry?.clear(String(jobId ?? ''));
      agent!.cancel(jobId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Issue #188: remove a failed/cancelled row from the queue entirely —
  // dead rows used to clog the list forever. Terminal states only.
  ipcMain.handle('apply:remove-row', (_e, jobId: string) => {
    try {
      blockerRegistry?.clear(String(jobId ?? ''));
      applyStore!.removeRow(String(jobId ?? ''));
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Issue #457 (r21): the correction path for submitted rows — owner-
  // confirmed by reason, with the audit trail recorded BEFORE the row is
  // removed: the original claim stays on record (the earlier SUBMITTED
  // journal entry) and the correction is appended beside it. Silent deletion
  // is not acceptable. After the correction the duplicate guard unblocks and
  // the listing is re-queueable.
  ipcMain.handle('apply:correct-row', (_e, jobId: string, reason: string) => {
    try {
      const trimmed = String(reason ?? '').trim();
      if (!trimmed) {
        return { ok: false, error: 'a correction reason is required — the audit trail records why the record is being corrected' };
      }
      const row = applyStore!.getByJobId(String(jobId ?? ''));
      if (!row || row.state !== 'submitted') {
        return { ok: false, error: 'only submitted rows can be corrected' };
      }
      applyJournal.append(
        correctionJournalEntry(
          { jobId: row.job_id, title: row.title, company: row.company, url: row.url },
          trimmed
        )
      );
      // The durable LEDGER reversal: the newest record per jobId wins, so this
      // 'corrected' line un-counts the earlier 'submitted' claim in every
      // aggregate (recoverLastRunCounts / the analytics dashboard).
      if (runOutcomesFile) {
        appendRunOutcome(runOutcomesFile, {
          jobId: row.job_id,
          title: row.title,
          company: row.company,
          outcome: 'corrected',
          reason: trimmed
        });
      }
      applyStore!.correctSubmittedRow(String(jobId ?? ''), trimmed);
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Issue #172: global stop — cancel the filling/awaiting-review rows and
  // drop everything queued. The state machine forbids queued → cancelled
  // (history must not be fabricated), so queued rows are excluded instead —
  // the agent skips them and they leave the run view. Rows already terminal
  // keep their history. Broadcasting the queue is what flips the run modal
  // into its "run stopped" end state.
  // Issue #265: the mechanics live in stopAllApplyRows so the chat
  // queue-manager ("stop the run") runs the exact same code path as the
  // panel's Stop button.
  const stopAllApplyRows = (): { ok: boolean; cancelled?: number; skipped?: number; alreadyExcluded?: number; error?: string } => {
    try {
      // Issue #313: queued/paused rows are skipped ("Don't apply"), not
      // cancelled — exclude them BEFORE the DB STOP so stop()'s
      // `excluded = 0` filter leaves them queued and Re-include-able
      // (#244/#260). Otherwise they flip to terminal cancelled and the
      // Applications tab dead-ends while Jobs-for-you still says Queued.
      const pending = applyStore!.excludePendingForStop();
      for (const row of pending) {
        // Ledger: a global stop skips queued rows — reversal-style record.
        if (runOutcomesFile) {
          appendRunOutcome(runOutcomesFile, {
            jobId: row.job_id,
            title: row.title,
            company: row.company,
            outcome: 'skipped',
            reason: 'run stopped by user'
          });
        }
      }
      const skipped = pending.length;
      // PR-A (docs/control-plane-safety-design.md §3): the DB STOP runs FIRST
      // — stop_epoch++ + autopilot_enabled=0 + every remaining non-terminal
      // row → cancelled, one batch. Kill-order rule: the durable fact commits
      // before any browser teardown. The epoch IS the gate: the #260 latch
      // below and every CAS re-proof compose with it.
      const stopped = applyStore!.stop();
      // Batch 2: the epoch transaction ends the run — release the chat
      // binding so later apply events go global (cards leave the timeline).
      const reportChatId = currentRun?.chatId ?? null;
      currentRun = null;
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:run-chat', null);
      }
      // Issue #260 (BUG-2): arm the hard stop BEFORE the sweep. agent.cancel()
      // below fires onStateChange, whose auto-advance (processNextQueued)
      // would otherwise pick the first not-yet-excluded queued row and start
      // it mid-sweep — the stop re-launched the run by itself (and Chrome with
      // it) whenever the run was parked at awaiting-review. The latch also
      // blocks the deferred advance singleFlight schedules after the guard
      // releases. Cleared only by an explicit user restart.
      agent!.stopRun();
      // Issue #366: feed the spawned browser's real pid to the tree-kill
      // fallback — child.kill() alone only terminates the direct child; the
      // /T flag takes the whole tree (crash-handler children etc.).
      void killApplyBrowser(agent!, agent!.spawnedPid());
      // Issue #283 D5: live rows canceled by STOP and queued rows skipped
      // above are counted separately — never a merged total.
      for (const jobId of stopped) {
        blockerRegistry?.clear(jobId);
        try {
          agent!.cancel(jobId);
        } catch {
          // PR-A STOP already moved the row to cancelled — teardown only.
        }
      }
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      // Issue #367: the stop transaction is the row-lifecycle end for chat
      // activity too — the renderer finalizes still-"running" rows (a stale
      // "Searching job feeds ▸" line) on this broadcast, and late events from
      // the stopped executions never resurrect them.
      safeSend(BrowserWindow.getAllWindows(), 'apply:run-stopped', undefined);
      // Issue #560 angle 4: the chat that started the run gets the honest
      // partial verdict when it's stopped mid-way ("stop" = report, not
      // silence). The stop's own ledger lines (cancelled/skipped) were
      // appended above, before this read.
      if (reportChatId != null) {
        reportChatRunSummary({ stopped: true, chatId: reportChatId });
      }
      // Issue #340 (defect B): rows excluded by an EARLIER stop are not
      // "cancelled" — report them separately so {cancelled: 0} can't read as
      // "nothing happened" while the panel shows a wall of skipped rows.
      return { ok: true, cancelled: stopped.length, skipped, alreadyExcluded: applyStore!.excludedQueuedCount() };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  };

  ipcMain.handle('apply:cancel-all', () => stopAllApplyRows());

  // Retry a failed application: failed -> queued, then immediately process it.
  // Issue #295: a retry refused while another apply op is in flight must be
  // VISIBLE on the row — the row stays queued with a busy note and the IPC
  // result says so, never a silent ok that did nothing.
  ipcMain.handle('apply:retry', async (_e, jobId: string) => {
    // Issue #418: Retry's intent is ONE job. retryFailedJob installs a
    // single-job run scope so the chain advance never queues-to-follow the
    // other rows; the scope drains normally once the retried job finishes.
    return retryFailedJob(jobId, {
      resumeRun: () => agent!.resumeRun(),
      enableAutopilot: () => applyStore!.enableAutopilot(),
      queueRow: (id) => applyStore!.setState(id, 'queued'),
      processJob: (id) => agent!.processJob(id),
      getScope: () => plannedJobIds,
      setScope: (s) => {
        plannedJobIds = s;
      },
      setNote: (id, note) => applyStore!.setNote(id, note),
      isBusyInFlightError
    });
  });

  // Issue #123: user resolved a blocker modal (solved the CAPTCHA in the
  // visible browser window / checked their inbox) — release the paused run.
  // Actify replication §1.4-2: the resolved blocker leaves the persisted
  // registry so a reload never re-shows it.
  ipcMain.handle('apply:blocker-continue', (_e, jobId: string) => {
    try {
      blockerRegistry?.clear(String(jobId ?? ''));
      agent!.continueJob(jobId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  // Actify replication §1.4-2: after a renderer reload (or app restart) the
  // renderer re-shows every unresolved blocker modal from this snapshot.
  ipcMain.handle('apply:get-outstanding-blockers', () =>
    blockerRegistry?.outstanding() ?? []
  );

  // Final batch (C-Hybrid step 5): the renderer reports run-card visibility;
  // needs-you notifications fire only while the card is NOT visible.
  ipcMain.on('apply:run-attached', (_e, attached: unknown) => {
    runAttached = attached !== false;
  });

  ipcMain.handle('apply:learn', (_e, question: string, answer: string) => {
    learned!.save(question, answer);
    // Issue #157 hook 2: learned answers also go to memory as a long-term
    // fact (learned-answers stays the hot path). Fire-and-forget.
    rememberText(learnedAnswerFact(String(question), String(answer)), 'fact');
    // v8 QA D3: the remembered-answers panel only re-fetches on its refresh
    // trigger — a chat-driven save left it stale. Broadcast so every window
    // (panel or chat-driven save) refreshes its list.
    safeSend(BrowserWindow.getAllWindows(), 'apply:learned', undefined);
    return { ok: true };
  });

  // Issue #33 features-10: view/delete remembered answers. B3: only ONE
  // registration survives, and it broadcasts so the panel refetches.
  ipcMain.handle('apply:learned-delete', (_e, id: number) => {
    learned!.delete(id);
    safeSend(BrowserWindow.getAllWindows(), 'apply:learned', undefined);
    return { ok: true };
  });

  ipcMain.handle('apply:answers', () => learned!.list());

  // Issue #156: learned-answers export/import (own module — additive only).
  registerLearnedPortabilityHandlers(learned!);

  // ── Round 3: agent activity ─────────────────────────────────────────────
  // Subscribe: the invoke reply IS the current snapshot (reconnect support);
  // further events stream over 'agent-activity:event'. The renderer only ever
  // receives sanitized, human-readable events — no raw args, no paths.
  ipcMain.handle('agent-activity:subscribe', () => activityTracker.snapshot());

  // ── v2: Settings page + onboarding ───────────────────────────────────
  const gateOrBlock = (): { ok: false; blocked: string[] } | null => {
    // User decision: applications are BLOCKED until (a) profile name+email
    // exist and (b) email access is configured. The renderer shows a
    // "fill in the required details first" link to Settings.
    const blocked: string[] = [];
    if (!settings!.hasProfileRequirements()) blocked.push('profile');
    if (!settings!.emailConfigured()) blocked.push('email');
    if (blocked.length === 0) return null;
    return { ok: false, blocked };
  };

  ipcMain.handle('settings:get', () => ({
    profile: settings!.getProfile(),
    answers: settings!.listAnswers(),
    cqPairs: settings!.listCqPairs().map((r) => ({ id: r.id, question: r.question, answer: r.answer })),
    emailConfigured: settings!.emailConfigured(),
    email: settings!.getEmailConfig()
      ? { host: settings!.getEmailConfig()!.host, port: settings!.getEmailConfig()!.port, user: settings!.getEmailConfig()!.user, hasPassword: true }
      : null,
    onboardingStatus: settings!.getOnboardingStatus(),
    prefs: {
      showApplyBrowser: settings!.getPreference('showApplyBrowser'),
      chromeProfile: settings!.getPreference('chromeProfile'),
      memoryGatewayUrl: settings!.getPreference('memoryGatewayUrl'),
      memoryEnabled: settings!.getPreference('memoryEnabled'),
      autonomyMode: settings!.getAutonomyMode(),
      // C-Hybrid Q4: review-before-submit toggle (default OFF = auto-submit).
      reviewBeforeSubmit: settings!.getReviewBeforeSubmit(),
      // PR #204: configurable locate/grounding model (locate-model split).
      locateModel: settings!.getPreference('locateModel')
    }
  }));

  ipcMain.handle('settings:setProfile', (_e, fields) => {
    const f = (fields ?? {}) as Record<string, unknown>;
    const clean = {
      name: typeof f.name === 'string' ? f.name : undefined,
      email: typeof f.email === 'string' ? f.email : undefined,
      phone: typeof f.phone === 'string' ? f.phone : undefined,
      location: typeof f.location === 'string' ? f.location : undefined
    };
    const beforeProfile = settings!.getProfile();
    settings!.setProfile(clean);
    // Issue #157 hook 3: profile edits become memory facts ("user's email is
    // X") — graphiti's temporal layer supersedes the older fact. Only changed
    // fields are captured; fire-and-forget.
    const facts = profileCorrectionFacts(
      beforeProfile as Record<string, unknown>,
      clean as Record<string, unknown>
    );
    for (const f of facts) rememberText(f, 'fact');
    return { ok: true, profile: settings!.getProfile() };
  });

  ipcMain.handle('settings:saveAnswer', (_e, question: string, answer: string) => {
    settings!.saveAnswer(String(question ?? ''), String(answer ?? ''));
    return { ok: true };
  });

  // C.Q ("Commonly Asked Questions"): user-entered Q&A for fields the AI
  // cannot infer. Returned by settings:get as cqPairs and consulted by the
  // agent's field mapping below profile fields, above learned answers.
  ipcMain.handle('settings:saveCqPair', (_e, question: string, answer: string) => {
    try {
      settings!.saveCqPair(String(question ?? ''), String(answer ?? ''));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  ipcMain.handle('settings:deleteCqPair', (_e, id: number) => {
    settings!.deleteCqPair(Number(id));
    return { ok: true };
  });

  ipcMain.handle('settings:deleteAnswer', (_e, id: number) => {
    settings!.deleteAnswer(Number(id));
    return { ok: true };
  });

  ipcMain.handle('settings:setEmail', async (_e, config) => {
    const c = (config ?? {}) as Record<string, unknown>;
    const host = String(c.host ?? '').trim();
    const port = Number(c.port ?? 993);
    const user = String(c.user ?? '').trim();
    // Issue #407: a blank password is a "keep the stored credential" sentinel,
    // not a wipe — resolve it from the encrypted store for the same user.
    const password = await resolveEmailSavePassword(
      String(c.password ?? ''),
      user,
      (id) => emailCreds!.getAccount(id)
    );
    if (!host || !user || !password || !Number.isFinite(port) || port <= 0) {
      return { ok: false, error: 'host, port, user and password are required' };
    }
    settings!.setEmailConfig({ host, port, user, password });
    // Issue #114: the saved account also joins the inbox-watch rotation
    // (single source of truth: the Settings form is the account manager).
    void emailWatcher!.addAccount({ id: user, host, port, user, password });
    return { ok: true };
  });

  ipcMain.handle('settings:clearEmail', () => {
    const existing = settings!.getEmailConfig();
    settings!.clearEmailConfig();
    // Remove it from inbox watching too.
    if (existing) void emailWatcher!.removeAccount(existing.user);
    return { ok: true };
  });

  // ── Issue #114: email inbox watching ─────────────────────────────────
  ipcMain.handle('email:accounts', () => emailWatcher!.listAccounts());

  ipcMain.handle('email:add-account', async (_e, account) => {
    const a = (account ?? {}) as Record<string, unknown>;
    const host = String(a.host ?? '').trim();
    const port = Number(a.port ?? 993);
    const user = String(a.user ?? '').trim();
    const password = String(a.password ?? '');
    if (!host || !user || !password || !Number.isFinite(port) || port <= 0) {
      return { ok: false, error: 'host, port, user and password are required' };
    }
    // TLS only: refuse non-993-style plaintext ports unless TLS is implied.
    if (port !== 993 && port !== 143 && port !== 293) {
      return { ok: false, error: 'unsupported IMAP port — use 993 (TLS)' };
    }
    try {
      await emailWatcher!.addAccount({ id: user, host, port, user, password });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  });

  ipcMain.handle('email:remove-account', async (_e, id: string) => {
    await emailWatcher!.removeAccount(String(id));
    return { ok: true };
  });

  ipcMain.handle('email:test-connection', async (_e, config) => {
    const c = (config ?? {}) as Record<string, unknown>;
    const result = await testConnection({
      host: String(c.host ?? '').trim(),
      port: Number(c.port ?? 993),
      user: String(c.user ?? '').trim(),
      password: String(c.password ?? '')
    });
    return result;
  });

  ipcMain.handle('email:feed', async (_e, accountId: string) => emailWatcher!.getFeed(String(accountId)));

  ipcMain.handle('email:mark-seen', (_e, id: number) => {
    void emailWatcher!.markSeen(Number(id));
    return { ok: true };
  });

  ipcMain.handle('email:poll-now', async () => emailWatcher!.pollNow());

  // Issue #154: interview scan — read-only INBOX sweep against the apply
  // queue. Uses the settings_email config (same gate applications require),
  // so there is zero new setup. Flips submitted rows to 'interview' only on
  // a high-confidence signal + sender-domain match; borderline emails are
  // returned for review, never auto-claimed.
  ipcMain.handle('interview:scan', async () => {
    const cfg = settings!.getEmailConfig();
    if (!cfg) return { ok: false, error: 'email access not configured' };
    const result = await scanInboxForInterviews({
      config: { host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password },
      store: applyStore!,
      fetch: (config, limit) => fetchRecentMessages(config, limit)
    });
    if (result.flipped.length > 0) {
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
    }
    return { ok: !result.error, ...result };
  });

  ipcMain.handle('settings:setOnboardingStatus', (_e, status: string) => {
    if (status !== 'completed' && status !== 'skipped') {
      return { ok: false, error: 'invalid status' };
    }
    settings!.setOnboardingStatus(status);
    return { ok: true };
  });

  // Onboarding wizard finish: seed common answers into the library.
  ipcMain.handle('settings:seedAnswers', (_e, answers) => {
    const list = Array.isArray(answers) ? answers : [];
    settings!.seedOnboardingAnswers(
      list
        .filter((a): a is { question: string; answer: string } =>
          !!a && typeof (a as { question?: unknown }).question === 'string' &&
          typeof (a as { answer?: unknown }).answer === 'string')
    );
    return { ok: true };
  });

  ipcMain.handle('settings:setPreference', (_e, key: string, value: unknown) => {
    if (typeof key !== 'string' || key.length === 0) return { ok: false };
    settings!.setPreference(key, value);
    // Issue #157: URL/toggle changes rebuild the client on the next use.
    if (key === 'memoryGatewayUrl' || key === 'memoryEnabled') memoryClient = null;
    // In-process hook: main-process consumers (updater) learn about
    // preference changes without polling the store.
    ipcMain.emit('settings:set-preference-sync', _e, key, value);
    return { ok: true };
  });

  ipcMain.handle('settings:getPreference', (_e, key: string) => {
    if (typeof key !== 'string' || key.length === 0) return null;
    return settings!.getPreference(key);
  });

  // ── v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1) ─────────────
  // status: the renderer's readout for the Billing tab — parsed payload
  // fields only, NEVER the raw token. activate: verify locally (machine
  // binding + clock) then persist encrypted. deactivate: clear.
  const licenseStatusPayload = () => {
    const license = currentLicense();
    return {
      gateEnabled: licenseGateEnabled(),
      activated: license !== null,
      license: license
        ? {
            licensee: license.licensee,
            licenseId: license.licenseId,
            expires: license.expires,
            machineBound: license.machine !== 'any',
            features: license.features
          }
        : null,
      trial: trialState(),
      publicKeyConfigured: JOBLY_LICENSE_PUBLIC_KEY.trim().length > 0
    };
  };
  ipcMain.handle('license:status', () => licenseStatusPayload());
  ipcMain.handle('license:activate', (_e, token: string) => {
    const key = String(token ?? '').trim();
    if (!key) return { ok: false, error: 'paste a license key first' };
    const res = verifyLicense(JOBLY_LICENSE_PUBLIC_KEY, key, { machineIdHash: machineIdHashHex });
    if (!res.ok) return { ok: false, error: res.message, code: res.error };
    licenseCreds!.saveToken(key);
    return { ok: true, license: licenseStatusPayload().license };
  });
  ipcMain.handle('license:deactivate', () => {
    licenseCreds!.clearToken();
    return { ok: true };
  });

  // Issue #264: single-click complete reset. The old "reset all data"
  // (settings.db only) becomes a TRUE full wipe: chats, apply queue +
  // history, approvals, learned answers, resume, email feed + credentials,
  // settings, apply-state/memory files. Shared by both IPC channels so no
  // stale surface survives.
  const runWipeAll = async (): Promise<{ ok: boolean; cancelled?: number; error?: string }> => {
    try {
      const result = await wipeAllUserData({
        chat: store!,
        apply: applyStore!,
        approvals: approvals!,
        learned: learned!,
        settings: settings!,
        resume: resumeStore!,
        email: emailStore!,
        creds: emailCreds!,
        blockerRegistry,
        // Same cancel rule as apply:cancel-all (issue #172): cancel the live
        // run row; the log append is best-effort.
        cancelRunning: (jobId) => {
          agent!.cancel(jobId);
        },
        userDataDir: app.getPath('userData')
      });
      // Renderer-visible in-memory state: jobs panel, review modal, plan
      // cards, per-company memory cache all reset to empty.
      lastJobs = null;
      lastReview = null;
      plans.clear();
      memoryCompanyCache.clear();
      memoryClient?.resetLocal();
      // Issue #297: the encrypted 2Captcha key is user data — wipe it too.
      captchaCreds!.clearKey();
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:queue', applyStore!.list());
      }
      return { ok: true, cancelled: result.cancelled };
    } catch (err) {
      return { ok: false, error: String((err as Error).message ?? err) };
    }
  };
  ipcMain.handle('settings:wipeAll', () => runWipeAll());
  ipcMain.handle('settings:resetAll', () => runWipeAll());

  ipcMain.handle('apply:gate', () => gateOrBlock() ?? { ok: true });

  // ── Issue #157: memory status line (Settings → Preferences) ────────────
  ipcMain.handle('memory:status', () => {
    const client = memoryClient ?? makeMemoryClient();
    memoryClient = client;
    const url = String(settings!.getPreference('memoryGatewayUrl') ?? '').trim();
    const enabled = !!url && settings!.getPreference('memoryEnabled') !== false;
    return {
      enabled,
      url,
      lastSyncOk: client?.status.lastSyncOk ?? null,
      lastSyncAt: client?.status.lastSyncAt ?? null,
      localCount: client?.status.localCount ?? 0
    };
  });

  // ── Auto-update (v0.3.3) ────────────────────────────────────────────────
  ipcMain.handle('update:get-state', () => updateState);
  ipcMain.handle('update:check', async () => {
    if (!updateService) return { ok: false, error: 'updater unavailable (dev mode)' };
    return { ok: true, state: await updateService.checkForUpdates() };
  });
  // User choice (v0.3.3): installing requires consent. "Restart to update"
  // is the explicit-consent install path; "Not now" only hides the banner —
  // the session stays on the old version and nothing is ever forced.
  ipcMain.handle('update:install', () => {
    if (!updateService) return { ok: false, error: 'no update ready' };
    updateService.restartToUpdate();
    return { ok: true };
  });
  ipcMain.handle('update:dismiss', () => {
    updateService?.dismissReady();
    return { ok: true };
  });

  // User requirement: ATS application links open in the user's real browser
  // (Chrome) via the OS shell — never in an embedded view. shell.openExternal
  // on Windows launches the default browser; validate to http(s) first
  // (security: no file:// or custom-scheme links via the renderer).
  ipcMain.handle('open-external', (_e, url: string) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'only http(s) links can be opened' };
      }
      void shell.openExternal(parsed.toString());
      return { ok: true };
    } catch {
      return { ok: false, error: 'invalid url' };
    }
  });
}

// Issue #173: single-instance enforcement — a second exe launch must never
// spawn a duplicate Jobly window. The losing instance quits before ANY init
// (no stores, no windows, no agent); the primary brings its window to front.
// Must run BEFORE app.whenReady() and before initStore() so the duplicate
// never touches the databases. Chrome spawning is unaffected (separate
// processes with their own user-data-dirs — the stop-path pkill targets
// Chrome, not Jobly).
enforceSingleInstance(app, () => BrowserWindow.getAllWindows());

// Issue #353: JobPond HTTPS search intermittently fails with "fetch failed"
// because undici's default 10s connect timeout loses to the Cloudflare TLS
// handshake on some networks. Install an app-wide dispatcher with a 30s
// connect budget before any fetch can happen.
installJobPondFetchDispatcher();

app.whenReady().then(async () => {
  // Fix 9: hide the default Electron menu (File/Edit/View/…). Dev-only manual
  // shortcuts keep reload + devtools usable without the default menu in prod.
  Menu.setApplicationMenu(null);
  if (process.env.VITE_DEV_SERVER_URL) {
    app.on('web-contents-created', (_e, wc) => {
      wc.beforeInputEvent((event, input) => {
        if (input.type !== 'keyDown') return;
        const ctrl = input.control || input.meta;
        if (ctrl && input.shift && input.key.toLowerCase() === 'i') {
          wc.toggleDevTools();
          event.preventDefault();
        } else if (ctrl && !input.shift && input.key.toLowerCase() === 'r') {
          wc.reload();
          event.preventDefault();
        }
      });
    });
  }

  await initStore();
  registerIpc();
  createWindow();
  initUpdater();
  // Final batch (C-Hybrid step 5): pause-on-close — if a run was mid-flight
  // when the app last closed, the renderer re-attaches the pill showing the
  // paused state. The rows themselves are paused/recovered by the startup
  // sweep above; this only restores the run-chat binding for the pill.
  {
    const resumedRows = applyStore!.list().filter((r) => r.state !== 'queued' || r.run_id);
    const hint = readRunHint(path.join(app.getPath('userData'), 'run.json'));
    if (hint?.run_id && resumedRows.some((r) => r.run_id === hint.run_id || r.state === 'paused')) {
      currentRun = { runId: hint.run_id, chatId: (hint as { chat_id?: number | null }).chat_id ?? null };
      for (const win of BrowserWindow.getAllWindows()) {
        safeSend(BrowserWindow.getAllWindows(), 'apply:run-chat', currentRun);
      }
    }
  }

  // Issue #273: launch sweep — surface NEW jobs posted since the last sweep
  // shortly after startup. Silent: nothing is sent unless there ARE fresh
  // matches (a quiet feed never interrupts). Presentation-only: the Jobs
  // panel opens with scored results; nothing is enqueued, nothing applies.
  // Delayed + non-blocking: a slow/unreachable feed must never delay startup.
  {
    const launchSweep = setTimeout(() => {
      // PR-A §6: scheduled ticks read autopilot_enabled from the DB every
      // time — even read-only-looking sweeps exit immediately once stopped.
      if (applyStore && !applyStore.controlAutopilotOn() && applyStore.controlArmed()) return;
      void runFreshSweepForChat({ silent: true }).catch(() => {
        // sweep failure at launch is silent by design — chat sweeps narrate
      });
    }, 15_000);
    launchSweep.unref?.();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/**
 * Auto-update (v0.3.3): check GitHub Releases on startup + every 4 hours,
 * download in the background, tell the renderer ("Update ready — restart to
 * apply"), install on quit. No-op in dev (shouldRunUpdater gate) and fully
 * disabled by JOBLY_DISABLE_UPDATER=1. Integrity is electron-updater's job:
 * it verifies sha512/signatures on the feed + installer before executing.
 */
function initUpdater(): void {
  if (!shouldRunUpdater({ isPackaged: app.isPackaged, devServerUrl: process.env.VITE_DEV_SERVER_URL, disableFlag: process.env.JOBLY_DISABLE_UPDATER })) {
    console.log('[updater] disabled (dev/test or JOBLY_DISABLE_UPDATER)');
    return;
  }
  // electron-builder's NSIS publish config feeds electron-updater; the repo
  // constant lives in src/main/updater.ts (engraved feed URL, gateway pattern).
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
        safeSend(BrowserWindow.getAllWindows(), channel, payload);
      }
    });
    // User choice: install-on-quit follows the settings preference live
    // (default ON). The UpdateService constructor owns the updater flag, so
    // only the preference is read here — reads go through getPreference so a
    // live toggle in Settings takes effect without a restart.
    const pref = settings!.getPreference('autoInstallOnQuit');
    updateService.setAutoInstallOnQuit(pref !== false);
    // Keep the service in sync when the preference changes at runtime.
    const syncInstallPref = (_e: unknown, key: string, value: unknown): void => {
      if (key === 'autoInstallOnQuit' && updateService) {
        updateService.setAutoInstallOnQuit(value !== false);
      }
    };
    ipcMain.on('settings:set-preference-sync', syncInstallPref);
    void updateService.checkForUpdates();
    // Periodic re-check every 4 hours.
    setInterval(() => void updateService?.checkForUpdates(), 4 * 60 * 60 * 1000);
  });
}

app.on('window-all-closed', () => {
  store?.close();
  resumeStore?.close();
  approvals?.close();
  applyStore?.close();
  learned?.close();
  settings?.close();
  void agent?.close();
  if (mockPond) void mockPond.close();
  if (process.platform !== 'darwin') app.quit();
});
