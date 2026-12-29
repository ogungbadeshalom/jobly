"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const BRIDGE_FORWARDED_EVENT_TYPES = [
    'incorrect_login', 'correct_login', 'password_updated', 'password_reset',
    'report_resume', 'report_cv',
    'already_applied', 'expired', 'limit_reached',
    'job_details', 'agent_complete',
    'get_otp', 'get_password', 'get_auth_token',
    'show_dialog', 'dismiss_dialog',
    'job_email',
    'batch_exhausted',
    'job_requeued',
    'agent_stopped_early', 'disk_full',
    'job_log',
    'job_removed',
    'notice',
    'site_limits',
];
// Handler registered by renderer for automation events (works with context isolation)
let automationHandler = null;
// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
electron_1.contextBridge.exposeInMainWorld('electronAPI', {
    app: {
        getVersion: () => electron_1.ipcRenderer.invoke('app:get-version'),
    },
    device: {
        /** Salted hash of this machine's OS-issued id, for the free-tier device ledger.
         *  Null when the signature could not be derived at all. */
        getSignature: () => electron_1.ipcRenderer.invoke('device:get-signature'),
    },
    diagnostics: {
        diskSpace: () => electron_1.ipcRenderer.invoke('diagnostics:disk-space'),
        runDisk: () => electron_1.ipcRenderer.invoke('diagnostics:run-disk'),
        cleanActify: () => electron_1.ipcRenderer.invoke('diagnostics:clean-actify'),
        openStorageSettings: () => electron_1.ipcRenderer.invoke('diagnostics:open-storage-settings'),
        openFullDiskAccessSettings: () => electron_1.ipcRenderer.invoke('diagnostics:open-full-disk-access'),
        revealPath: (target) => electron_1.ipcRenderer.invoke('diagnostics:reveal-path', target),
    },
    oauth: {
        google: () => {
            return electron_1.ipcRenderer.invoke('oauth:google');
        },
        apple: () => {
            return electron_1.ipcRenderer.invoke('oauth:apple');
        },
        cancel: () => {
            return electron_1.ipcRenderer.invoke('oauth:cancel');
        },
        connectMailbox: (provider, loginHint) => {
            return electron_1.ipcRenderer.invoke('oauth:connect-mailbox', { provider, loginHint });
        },
        mailboxProviders: () => {
            return electron_1.ipcRenderer.invoke('oauth:mailbox-providers');
        },
        connectDiscord: () => {
            return electron_1.ipcRenderer.invoke('oauth:connect-discord');
        },
    },
    auth: {
        onEmailVerified: (callback) => {
            const handler = () => callback();
            electron_1.ipcRenderer.on('auth:email-verified', handler);
            return () => electron_1.ipcRenderer.removeListener('auth:email-verified', handler);
        },
        consumePendingEvents: () => {
            return electron_1.ipcRenderer.invoke('auth:consume-pending-events');
        },
    },
    security: {
        configure: (cfg) => electron_1.ipcRenderer.invoke('security:configure', cfg),
    },
    // Account isolation: tells main which Firebase account is signed in (null = signed out).
    // Sent only once auth has resolved and again on every uid / email change; main gates
    // every automation + mailbox forward on it and tears down the previous account's runs
    // on a switch. Fire-and-forget — main validates the shape.
    account: {
        setActive: (payload) => {
            electron_1.ipcRenderer.send('account:set-active', payload);
        },
    },
    openExternal: (url) => {
        return electron_1.ipcRenderer.invoke('open-external', url);
    },
    openMailto: (url) => {
        return electron_1.ipcRenderer.invoke('open-mailto', url);
    },
    // Send ONE follow-up application email from the user's own mailbox (mail-sender.ts).
    // Types are duplicated inline for the same reason the mailbox block's are: a
    // sandboxed preload cannot require() a local module.
    mail: {
        send: (request) => {
            return electron_1.ipcRenderer.invoke('mail:send', request);
        },
        // Recruiter outreach email batches (mail-batch.ts, contract §4). Payload and
        // event shapes are typed in src/electron.d.ts; kept loose here for the same
        // sandbox reason as above.
        batchStart: (request) => {
            return electron_1.ipcRenderer.invoke('mail:batch-start', request);
        },
        batchCancel: (batchId) => {
            return electron_1.ipcRenderer.invoke('mail:batch-cancel', batchId);
        },
        batchStatus: () => {
            return electron_1.ipcRenderer.invoke('mail:batch-status');
        },
        batchAck: (batchId, ids) => {
            return electron_1.ipcRenderer.invoke('mail:batch-ack', batchId, ids);
        },
        onBatchEvent: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('mail:batch-event', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('mail:batch-event', handler);
            };
        },
        // A running batch's OAuth token is about to expire (or was refused): main asks the
        // renderer to re-mint it; the answer goes back with batchTokenResponse.
        onBatchTokenRequest: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('mail:batch-token-request', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('mail:batch-token-request', handler);
            };
        },
        batchTokenResponse: (requestId, answer) => {
            return electron_1.ipcRenderer.invoke('mail:batch-token-response', requestId, answer);
        },
    },
    previewPdfTemp: (bytes, filename) => {
        return electron_1.ipcRenderer.invoke('pdf:preview-temp', bytes, filename);
    },
    // macOS-only (absent elsewhere, so the renderer gates on presence): opens
    // the native share popover for a link — iMessage, Mail, AirDrop, etc.
    // x/y anchor the popover, in window coordinates of the invoking button.
    ...(process.platform === 'darwin' ? {
        shareNative: (url, x, y) => {
            return electron_1.ipcRenderer.invoke('share:native', { url, x, y });
        },
    } : {}),
    browser: {
        detect: (browserType) => {
            return electron_1.ipcRenderer.invoke('browser:detect', browserType);
        },
        detectFirst: () => {
            return electron_1.ipcRenderer.invoke('browser:detect-first');
        },
        validatePath: (browserPath, browserType) => {
            return electron_1.ipcRenderer.invoke('browser:validate-path', browserPath, browserType);
        },
        selectPath: (browserType) => {
            return electron_1.ipcRenderer.invoke('browser:select-path', browserType);
        },
        scanProfiles: (browserType) => {
            return electron_1.ipcRenderer.invoke('browser:scan-profiles', browserType);
        },
        // Windows-only (always { inUse: false } elsewhere): is this profile
        // exclusively locked by a running browser?
        profileInUse: (userDataDir) => {
            return electron_1.ipcRenderer.invoke('browser:profile-in-use', userDataDir);
        },
        // Explicit user action only (profile-in-use dialog "Continue"): close
        // the user's browsers holding this profile and verify the lock released.
        closeProfileBrowsers: (userDataDir) => {
            return electron_1.ipcRenderer.invoke('browser:close-profile-browsers', userDataDir);
        },
    },
    companies: {
        search: (query, limit) => {
            return electron_1.ipcRenderer.invoke('companies:search', query, limit);
        },
        canonicalize: (companyName) => {
            return electron_1.ipcRenderer.invoke('companies:canonicalize', companyName);
        },
        warmup: () => {
            return electron_1.ipcRenderer.invoke('companies:warmup');
        }
    },
    linkedin: {
        parsePdf: (pdfBuffer) => {
            return electron_1.ipcRenderer.invoke('linkedin:parse-pdf', pdfBuffer);
        },
    },
    file: {
        // `fileId` targets one entry of the multi-resume set (stored as
        // resume_<fileId>.<ext>); omitted, the legacy fixed names are used.
        // `fileType` also accepts 'transcript' (the optional academic transcript) and
        // 'portfolio' (the optional portfolio PDF) — at most one each, stored under
        // the fixed name like the CV.
        saveToAppData: (fileBuffer, userId, fileType, fileExtension, fileId) => {
            return electron_1.ipcRenderer.invoke('file:save-to-app-data', fileBuffer, userId, fileType, fileExtension, fileId);
        },
        getAppDataPath: () => {
            return electron_1.ipcRenderer.invoke('file:get-app-data-path');
        },
        getFileStats: (userId, fileType, fileId) => {
            return electron_1.ipcRenderer.invoke('file:get-file-stats', userId, fileType, fileId);
        },
        getFilePath: (userId, fileType, fileId) => {
            return electron_1.ipcRenderer.invoke('file:get-file-path', userId, fileType, fileId);
        },
        deleteFile: (userId, fileType, fileId) => {
            return electron_1.ipcRenderer.invoke('file:delete', userId, fileType, fileId);
        },
        openFile: (userId, fileType, url, fileId) => {
            return electron_1.ipcRenderer.invoke('file:open-file', userId, fileType, url, fileId);
        },
        saveToDownloads: (bytes, filename) => {
            return electron_1.ipcRenderer.invoke('file:save-to-downloads', bytes, filename);
        },
        saveExport: (bytes, filename, format, mode) => {
            return electron_1.ipcRenderer.invoke('file:save-export', bytes, filename, format, mode);
        },
        openTailoredDoc: (filePath) => {
            return electron_1.ipcRenderer.invoke('file:open-tailored-doc', filePath);
        },
        ensureCoverLetter: (companyName, pdfBuffer) => {
            return electron_1.ipcRenderer.invoke('file:ensure-cover-letter', companyName, pdfBuffer);
        },
        deleteCoverLetter: (companyName) => {
            return electron_1.ipcRenderer.invoke('file:delete-cover-letter', companyName);
        },
        readImageAsDataUrl: (filePath) => {
            return electron_1.ipcRenderer.invoke('file:read-image-as-data-url', filePath);
        },
        writeQueryDebug: (payload) => {
            return electron_1.ipcRenderer.invoke('debug:write-query-payload', payload);
        },
    },
    /**
     * Local ledger of jobs an automation run FAILED to apply to (fails only — not skips,
     * expiries, already-applied or stops). Sent to /jobs/query as a SOFT avoid-set.
     */
    failedJobs: {
        record: (jobIds) => {
            return electron_1.ipcRenderer.invoke('automation:record-failed-jobs', jobIds);
        },
        getIds: () => {
            return electron_1.ipcRenderer.invoke('automation:get-failed-job-ids');
        },
    },
    /**
     * Local tally of applications SENT per company, over a rolling 30 days. The source of
     * truth for the user's per-company application cap: read before a search to build the
     * avoid list, and read again at apply time to stop a run going over. Local only — it
     * does not follow the user to another device.
     */
    companyApplications: {
        record: (companyKeys) => {
            return electron_1.ipcRenderer.invoke('automation:record-company-applications', companyKeys);
        },
        getCounts: () => {
            return electron_1.ipcRenderer.invoke('automation:get-company-application-counts');
        },
    },
    automation: {
        start: (sessionId, modulePath, args, env) => {
            return electron_1.ipcRenderer.invoke('automation:start', sessionId, modulePath, args, env);
        },
        stop: (sessionId, force, origin) => {
            return electron_1.ipcRenderer.invoke('automation:stop', sessionId, force, origin);
        },
        skipJob: (sessionId, jobId, reason, kind) => {
            return electron_1.ipcRenderer.invoke('automation:skipJob', sessionId, jobId, reason, kind);
        },
        retryJob: (sessionId, jobId) => {
            return electron_1.ipcRenderer.invoke('automation:retryJob', sessionId, jobId);
        },
        removeJob: (sessionId, jobId, opts) => {
            return electron_1.ipcRenderer.invoke('automation:removeJob', sessionId, jobId, opts);
        },
        stopAgent: (sessionId, agentId) => {
            return electron_1.ipcRenderer.invoke('automation:stopAgent', sessionId, agentId);
        },
        addAgent: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:addAgent', sessionId);
        },
        // Resume an agent the user paused from its browser's tooltip (banner Resume).
        resumeAgent: (sessionId, agentId) => {
            return electron_1.ipcRenderer.invoke('automation:resumeAgent', sessionId, agentId);
        },
        // Lock (keep behind Actify) or unlock one session's automation browsers.
        setBrowserLock: (sessionId, locked) => {
            return electron_1.ipcRenderer.invoke('automation:setBrowserLock', sessionId, locked);
        },
        // The run card's rate-limit indicator: the latest site limits this session reported
        // (live updates arrive as the automation:site_limits forwarded event), and the
        // user's confirmed Override of one of them.
        getSiteLimits: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:get-site-limits', sessionId);
        },
        overrideSiteLimit: (sessionId, site, kind) => {
            return electron_1.ipcRenderer.invoke('automation:override-site-limit', sessionId, site, kind);
        },
        // Toggle the mobile "tune-in" screenshot sampler across all running sessions.
        setTuneIn: (active) => {
            return electron_1.ipcRenderer.invoke('automation:set-tune-in', active);
        },
        addJobs: (sessionId, jobs) => {
            return electron_1.ipcRenderer.invoke('automation:addJobs', sessionId, jobs);
        },
        finishLoop: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:finishLoop', sessionId);
        },
        list: () => {
            return electron_1.ipcRenderer.invoke('automation:list');
        },
        status: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:status', sessionId);
        },
        sendOtpResponse: (sessionId, requestId, otpCode) => {
            return electron_1.ipcRenderer.invoke('automation:otp_response', { sessionId, requestId, otpCode });
        },
        // `resetPassword` answers the prompt with its Reset Password button instead of a
        // login (the agent then resets the site password); omitted on every other answer.
        sendPasswordResponse: (sessionId, requestId, email, password, resetPassword) => {
            return electron_1.ipcRenderer.invoke('automation:password_response', { sessionId, requestId, email, password, ...(resetPassword ? { resetPassword: true } : {}) });
        },
        sendDialogResponse: (sessionId, requestId, acknowledged) => {
            return electron_1.ipcRenderer.invoke('automation:dialog_response', { sessionId, requestId, acknowledged });
        },
        sendAuthTokenResponse: (sessionId, requestId, token) => {
            return electron_1.ipcRenderer.invoke('automation:auth_token_response', { sessionId, requestId, token });
        },
        setAutomationHandler: (handler) => {
            automationHandler = handler;
        },
        // #1110: a reloaded renderer pulls OTP/credential prompts still awaiting a response so
        // it can re-show the overlay (the bridge in main survives reload; the renderer does not).
        getOutstandingPrompts: () => {
            return electron_1.ipcRenderer.invoke('automation:get-outstanding-prompts');
        },
        scanImessageOtp: (opts) => {
            return electron_1.ipcRenderer.invoke('automation:scan-imessage-otp', opts);
        },
        /** True only where the desktop can read SMS codes itself (macOS + Full Disk
         *  Access). False → the OTP prompt is relayed to the companion app. */
        otpAutofillAvailable: () => {
            return electron_1.ipcRenderer.invoke('automation:otp-autofill-available');
        },
        scanAppleDeviceOtp: (opts) => {
            return electron_1.ipcRenderer.invoke('automation:scan-apple-device-otp', opts);
        },
        getDeviceCapacity: () => {
            return electron_1.ipcRenderer.invoke('automation:get-device-capacity');
        },
        clearData: (target) => {
            return electron_1.ipcRenderer.invoke('automation:clear-data', target);
        },
        // Questions the agent answered for one job, for the analytics job overlay.
        // Null when nothing is on record for that id.
        getJobAnswers: (jobId) => {
            return electron_1.ipcRenderer.invoke('automation:get-job-answers', jobId);
        },
        // Buffered per-job log entries for the job log dialog (backfill on open;
        // live entries stream via the automation:job_log forwarded event).
        getJobLogs: (sessionId, jobId) => {
            return electron_1.ipcRenderer.invoke('automation:get-job-logs', sessionId, jobId);
        },
        // Durable per-job outcomes for one session, written to disk by the main process
        // as it counts each result (run-outcomes-store.ts). Unlike the job-log buffer
        // this SURVIVES the app being killed, which is what lets a workflow card recover
        // counts its own FSM snapshot never got to persist. `{}` when nothing is on
        // record — the card then keeps exactly what it has.
        getRunOutcomes: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:get-run-outcomes', sessionId);
        },
        // The URL each of those outcomes was reported with, `{ [jobId]: url }` (only
        // where one is on record). Lets the card key a restored outcome like its live
        // path did, so a job-link run's success is not counted twice.
        getRunOutcomeUrls: (sessionId) => {
            return electron_1.ipcRenderer.invoke('automation:get-run-outcome-urls', sessionId);
        },
        /**
         * Host battery running out mid-run, on battery power only (battery-watcher.ts).
         *
         * A direct channel rather than one of the BRIDGE_FORWARDED_EVENT_TYPES: those are
         * Python's events about a session, this one is main's own measurement about the
         * MACHINE, and it fires with no session id at all. The stages are inlined as a
         * union because a sandboxed preload cannot import a local module.
         */
        onBatteryAlert: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('automation:battery', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('automation:battery', handler);
            };
        },
    },
    extension: {
        onJobsAdded: (callback) => {
            const handler = (_event, urls) => {
                callback(urls);
            };
            electron_1.ipcRenderer.on('extension:jobs_added', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('extension:jobs_added', handler);
            };
        },
        rendererReady: () => {
            return electron_1.ipcRenderer.invoke('extension:renderer_ready');
        },
        onDismissJobRequest: (handler) => {
            const listener = async (_event, { url, requestId }) => {
                const result = await handler({ url });
                electron_1.ipcRenderer.send(`extension:dismiss_job_response:${requestId}`, result);
            };
            electron_1.ipcRenderer.on('extension:request_dismiss_job', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('extension:request_dismiss_job', listener);
            };
        },
        onThemeRequest: (handler) => {
            const listener = (_event, { requestId }) => {
                const theme = handler();
                electron_1.ipcRenderer.send(`extension:theme_response:${requestId}`, { theme });
            };
            electron_1.ipcRenderer.on('extension:request_theme', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('extension:request_theme', listener);
            };
        },
        onClearExtensionJobsRequest: (handler) => {
            const listener = async (_event, { requestId }) => {
                const result = await handler();
                electron_1.ipcRenderer.send(`extension:clear_extension_jobs_response:${requestId}`, result);
            };
            electron_1.ipcRenderer.on('extension:request_clear_extension_jobs', listener);
            return () => {
                electron_1.ipcRenderer.removeListener('extension:request_clear_extension_jobs', listener);
            };
        },
        broadcastEvent: (name, payload, mutationId) => {
            electron_1.ipcRenderer.send('extension:broadcast', { name, payload, mutationId });
        },
        notifyUserChanged: (uid) => {
            // Carry the uid so the main-process canary gate (#779) can key the SSE
            // stream off the active account. Sign-out passes null.
            electron_1.ipcRenderer.send('extension:user-changed', { uid: uid ?? null });
        },
        emitTelemetry: (name, payload = {}) => {
            // Non-console telemetry surface for renderer Class-A signals (#778):
            // Terser strips renderer console in prod, so route countable signals
            // (e.g. broadcast_failed_total) to the main log surface over IPC.
            electron_1.ipcRenderer.send('extension:telemetry', { name, payload });
        },
        onSnapshotSetRequest: (handler) => {
            const listener = async (_e, data) => {
                const result = await handler();
                electron_1.ipcRenderer.send(`extension:snapshot_set_response:${data.requestId}`, result);
            };
            electron_1.ipcRenderer.on('extension:request_snapshot_set', listener);
            return () => electron_1.ipcRenderer.removeListener('extension:request_snapshot_set', listener);
        },
    },
    // Local mailbox agent (CONTRACT.md §8). Types are duplicated inline rather than
    // imported: a sandboxed preload's require() cannot resolve local modules, so any
    // `from './…'` here kills the whole preload at runtime (no contextBridge, no IPC).
    mailbox: {
        // `notifyPriority` is `mailbox_policy.notify_priority`, a fixed product
        // constant that is now always true. It still rides on the run payload rather
        // than being hardcoded in main: main has no way to read a policy, so the day
        // this stops being a constant the wire already carries it.
        // `sessionId` is the §13 session-displacement mitigation: the agent forwards it as
        // `X-Session-ID`, so a device that has been signed out elsewhere gets a 409 and stops
        // instead of continuing to file and SEND mail. Only the renderer knows the id.
        // `ownerUid` is the signed-in account's uid (account isolation): main runs the scan in
        // that account's state dir and refuses it if the account is no longer the active one.
        run: (opts) => {
            return electron_1.ipcRenderer.invoke('mailbox:run', opts);
        },
        status: () => {
            return electron_1.ipcRenderer.invoke('mailbox:status');
        },
        cancel: (runId) => {
            return electron_1.ipcRenderer.invoke('mailbox:cancel', runId);
        },
        onEvent: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('mailbox:event', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('mailbox:event', handler);
            };
        },
        onPowerChanged: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('mailbox:power-changed', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('mailbox:power-changed', handler);
            };
        },
        // One-shot read for the initial interval choice; the subscription above carries
        // every later change. navigator.getBattery() is deliberately not used — it is
        // unavailable or permission-gated in several Chromium configurations, and main
        // already has the reliable signal from powerMonitor.
        isOnBattery: () => {
            return electron_1.ipcRenderer.invoke('mailbox:is-on-battery');
        },
    },
    window: {
        isFullscreen: () => {
            return electron_1.ipcRenderer.invoke('window:is-fullscreen');
        },
        onFullscreenChange: (callback) => {
            const handler = (_event, isFullscreen) => {
                callback(isFullscreen);
            };
            electron_1.ipcRenderer.on('window:fullscreen-changed', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('window:fullscreen-changed', handler);
            };
        },
        // Current page zoom (1 = 100%). Cmd/Ctrl +/- scales every CSS pixel in the page,
        // but the macOS traffic lights are native chrome that never scales — UI that has to
        // line up with them divides its CSS offsets by this. Read synchronously off webFrame
        // (available in sandboxed preloads) so layout doesn't flash through a wrong offset.
        getZoomFactor: () => electron_1.webFrame.getZoomFactor(),
        // Custom titlebar controls (frameless Windows/Linux).
        minimize: () => electron_1.ipcRenderer.invoke('window:minimize'),
        toggleMaximize: () => electron_1.ipcRenderer.invoke('window:toggle-maximize'),
        close: () => electron_1.ipcRenderer.invoke('window:close'),
        isMaximized: () => electron_1.ipcRenderer.invoke('window:is-maximized'),
        onMaximizeChange: (callback) => {
            const handler = (_event, isMaximized) => {
                callback(isMaximized);
            };
            electron_1.ipcRenderer.on('window:maximize-changed', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('window:maximize-changed', handler);
            };
        },
        setAuthMode: (isAuth) => {
            return electron_1.ipcRenderer.invoke('window:set-auth-mode', isAuth);
        },
        setTheme: (theme) => {
            return electron_1.ipcRenderer.invoke('window:set-theme', theme);
        },
    },
    /**
     * Sleep mode — the display dimming offered on a running automation card.
     * Main owns the saved brightness (a renderer reload must not strand the panel at
     * its dimmest); the renderer only toggles and listens. See display-brightness.ts.
     */
    display: {
        /** `supported: false` means this machine has no backlight we can drive — the
         *  UI hides the control rather than offering a toggle that does nothing. */
        getSleepState: () => {
            return electron_1.ipcRenderer.invoke('display:sleep-state');
        },
        setSleep: (dimmed) => {
            return electron_1.ipcRenderer.invoke('display:sleep-set', dimmed);
        },
        onSleepChanged: (callback) => {
            const handler = (_event, state) => {
                callback(state);
            };
            electron_1.ipcRenderer.on('display:sleep-changed', handler);
            return () => {
                electron_1.ipcRenderer.removeListener('display:sleep-changed', handler);
            };
        },
    },
    /** OS-level microphone access for composer voice dictation (main.ts `media:*`). */
    media: {
        /** `prompt: true` shows the macOS permission dialog when access is still undetermined. */
        getMicrophoneAccess: (prompt) => {
            return electron_1.ipcRenderer.invoke('media:microphone-access', prompt === true);
        },
        openMicrophoneSettings: () => {
            return electron_1.ipcRenderer.invoke('media:open-microphone-settings');
        },
    },
    tray: {
        setConversations: (conversations) => {
            return electron_1.ipcRenderer.invoke('tray:set-conversations', conversations);
        },
        onNavigate: (callback) => {
            const handler = (_event, action, id) => {
                callback(action, id);
            };
            electron_1.ipcRenderer.on('tray:navigate', handler);
            return () => electron_1.ipcRenderer.removeListener('tray:navigate', handler);
        },
    },
    logs: {
        /** Open the app's logs folder (userData/logs) in the OS file manager. */
        openFolder: () => {
            return electron_1.ipcRenderer.invoke('logs:open-folder');
        },
        /** Tail of the most recent log file (capped), or null when none exists. */
        readRecent: () => {
            return electron_1.ipcRenderer.invoke('logs:read-recent');
        },
        /** Fire-and-forget: write a renderer-side event (unhandled rejection) to the app log. */
        reportRendererEvent: (payload) => {
            electron_1.ipcRenderer.send('logs:renderer-event', payload);
        },
    },
    bugReport: {
        /** Capture the screen and open the report dialog. False if capture failed. */
        capture: () => {
            return electron_1.ipcRenderer.invoke('bug-report:capture');
        },
        /** Fires with a base64 PNG once a capture is ready (tray or in-app). */
        onScreenshot: (callback) => {
            const handler = (_event, base64) => {
                callback(base64);
            };
            electron_1.ipcRenderer.on('bug-report:screenshot', handler);
            return () => electron_1.ipcRenderer.removeListener('bug-report:screenshot', handler);
        },
        /** Fires when a finished run ended with more than 10 failed jobs; the
         *  renderer files a silent report (no dialog/screenshot) with the run's complete log. */
        onAutoReport: (callback) => {
            const handler = (_event, payload) => {
                callback(payload);
            };
            electron_1.ipcRenderer.on('bug-report:auto', handler);
            return () => electron_1.ipcRenderer.removeListener('bug-report:auto', handler);
        },
    },
    updater: {
        onEvent: (cb) => {
            const handler = (_e, data) => cb(data);
            electron_1.ipcRenderer.on('updater:event', handler);
            return () => electron_1.ipcRenderer.removeListener('updater:event', handler);
        },
        check: () => {
            return electron_1.ipcRenderer.invoke('updater:check');
        },
        installNow: () => {
            electron_1.ipcRenderer.send('updater:install-now');
        },
        getReadyVersion: () => {
            return electron_1.ipcRenderer.invoke('updater:get-ready-version');
        },
        // Launch-gate state (updateManager.getUpdateGateState). Shape inlined — the sandboxed
        // preload cannot import it; the typed copy is UpdateGateState in src/electron.d.ts.
        getGateState: (args) => {
            return electron_1.ipcRenderer.invoke('updater:get-gate-state', args ?? {});
        },
    },
    sync: {
        onFlushRequest: (cb) => {
            const handler = () => cb();
            electron_1.ipcRenderer.on('sync:flush-request', handler);
            return () => electron_1.ipcRenderer.removeListener('sync:flush-request', handler);
        },
        notifyFlushDone: () => {
            electron_1.ipcRenderer.send('sync:flush-done');
        },
    },
});
// Set up automation event listeners – use handler registered by renderer (context-isolation safe)
electron_1.ipcRenderer.on('automation:status', (_event, sessionId, status) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'status', data: status });
    }
});
electron_1.ipcRenderer.on('automation:reasoning_trace', (_event, sessionId, status) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'reasoning_trace', data: status });
    }
});
electron_1.ipcRenderer.on('automation:error', (_event, sessionId, error) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'error', data: error });
    }
});
electron_1.ipcRenderer.on('automation:complete', (_event, sessionId, data) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'complete', data });
    }
});
electron_1.ipcRenderer.on('automation:exit', (_event, sessionId, data) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'exit', data });
    }
});
electron_1.ipcRenderer.on('automation:job_result', (_event, sessionId, data) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'job_result', data });
    }
});
electron_1.ipcRenderer.on('automation:new_account', (_event, sessionId, data) => {
    if (automationHandler) {
        automationHandler.handleEvent({ sessionId, type: 'new_account', data });
    }
});
// New bridge event listeners (forwarded globally from main process).
// #1106: list lives in one shared contract so it can't drift from handleMessage.
for (const eventType of BRIDGE_FORWARDED_EVENT_TYPES) {
    electron_1.ipcRenderer.on(`automation:${eventType}`, (_event, sessionId, data) => {
        if (automationHandler) {
            automationHandler.handleEvent({ sessionId, type: eventType, data });
        }
    });
}
electron_1.ipcRenderer.on('automation:sessions', (_event, sessions) => {
    if (automationHandler && typeof automationHandler.handleSessions === 'function') {
        automationHandler.handleSessions(sessions);
    }
});
