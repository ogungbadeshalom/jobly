// Value import: BrowserWindow is constructed at runtime in window(). The
// bundled build crashes with "BrowserWindow is not defined" if it is only
// imported as a type.
import { BrowserWindow } from 'electron';
import {
  FormField,
  ProfileData,
  mapForm,
  greenhouseLabel
} from './field-mapping';
import { ApplyStore, ReviewPayload } from './apply-queue';
import { visibleApplyBrowser } from './config';
import { assertHttpUrl } from '../jobpond/client.js';

/**
 * Apply-er v1 agent (issue #17): uses Electron's own Chromium — a hidden
 * BrowserWindow with a persistent partition so logins survive restarts — to
 * open the job's application page, scrape the form, fill what it can, and
 * pause for user review before anything is submitted.
 *
 * Anti-bot honesty: v1 makes no attempt to evade detection (default Electron
 * user agent, no fingerprint masking). Noted in README.
 */

export const APPLY_PARTITION = 'persist:apply';

/**
 * QA blocker #2 (main-window hijack): the apply agent must never load a page
 * into (or otherwise touch) the main Jobly window. This guard runs before
 * every navigation the agent performs and throws if the target window is one
 * of the forbidden ids (the main window(s) reported by the app shell).
 * Pure over a minimal structural type so it is testable without Electron.
 */
export function assertAgentWindowIsolated(
  win: { id?: number; isVisible?: () => boolean },
  forbiddenWindowIds: number[]
): void {
  if (win.id !== undefined && forbiddenWindowIds.includes(win.id)) {
    throw new Error(
      `apply agent attempted to use window ${win.id} which is a main app window — refusing`
    );
  }
  // Visible is fine (the user may watch the filling); the invariant this
  // guard protects is only "never a main app window".
}

/** Script executed in the page via executeJavaScript to enumerate form fields. */
const SCRAPE_SCRIPT = `
(() => {
  const form = document.querySelector('form');
  if (!form) return { ok: false, error: 'no form found on page' };
  const controls = Array.from(
    form.querySelectorAll('input, textarea, select')
  );
  const fields = [];
  for (const el of controls) {
    const typeAttr = (el.getAttribute('type') || 'text').toLowerCase();
    if (typeAttr === 'hidden' || typeAttr === 'submit' || typeAttr === 'button') continue;
    let type = 'text';
    if (typeAttr === 'textarea') type = 'textarea';
    else if (el.tagName === 'SELECT') type = 'select';
    else if (typeAttr === 'checkbox' || typeAttr === 'radio') type = 'checkbox';
    else if (typeAttr === 'file') type = 'file';
    else if (typeAttr === 'email') type = 'email';
    else if (typeAttr === 'tel') type = 'tel';
    else if (typeAttr === 'url') type = 'url';
    const labelFor = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
    const label = labelFor
      ? labelFor.textContent.trim()
      : (el.closest('label') ? el.closest('label').textContent.trim() : '');
    fields.push({
      id: el.name || el.id || ('field_' + fields.length),
      label: label,
      nameAttr: el.name || '',
      type: type,
      required: el.required || !!el.getAttribute('aria-required'),
      options: el.tagName === 'SELECT'
        ? Array.from(el.options).map((o) => o.textContent.trim())
        : undefined
    });
  }
  return { ok: true, fields: fields, submitText:
    (form.querySelector('[type=submit], button') || {}).textContent || '' };
})();
`;

/** Script that sets values on the already-scraped fields. */
function fillScript(fills: { id: string; value: string }[]): string {
  const payload = JSON.stringify(fills);
  return `
(() => {
  const fills = ${payload};
  const results = [];
  const form = document.querySelector('form');
  if (!form) return { ok: false, error: 'no form found on page' };
  for (const f of fills) {
    const el = form.querySelector('[name="' + CSS.escape(f.id) + '"], #' + CSS.escape(f.id));
    if (!el) { results.push({ id: f.id, ok: false }); continue; }
    if (el.tagName === 'SELECT') {
      const opts = Array.from(el.options);
      const match = opts.find((o) => o.textContent.trim() === f.value)
        || opts.find((o) => o.textContent.trim().toLowerCase() === f.value.toLowerCase())
        || opts.find((o) => o.value === f.value);
      if (match) { el.value = match.value; }
      else { results.push({ id: f.id, ok: false, reason: 'no matching option' }); continue; }
    } else if (el.type === 'file') {
      results.push({ id: f.id, ok: false, reason: 'file inputs must be attached natively' });
      continue;
    } else {
      el.value = f.value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    results.push({ id: f.id, ok: true });
  }
  return { ok: results.some((r) => r.ok), results: results };
})();
`;
}

export interface AgentDeps {
  applyStore: ApplyStore;
  getProfile: () => ProfileData | null;
  learnedLookup: (question: string) => string | null;
  /** Called when the agent pauses for review (per-job). */
  onReview: (payload: ReviewPayload) => void;
  /** Called on queue state changes so the UI can update. */
  onStateChange: (jobId: string, state: string) => void;
  /** Optional per-step narration ("Filling contact details…") for chat status. */
  onStatus?: (text: string) => void;
}

/**
 * Pure URL-match check for submit-after-navigation (issue #23, security-4):
 * the agent window must still be on the job's URL when Submit is approved.
 * Normalized so a trailing slash or identical lowercase scheme/host passes.
 */
export function agentWindowMatchesJob(windowUrl: string, jobUrl: string): boolean {
  const norm = (u: string): string => {
    try {
      const parsed = new URL(u);
      return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      return u.replace(/\/+$/, '');
    }
  };
  return norm(windowUrl) === norm(jobUrl);
}

export class ApplyAgent {
  private deps: AgentDeps;
  private win: BrowserWindow | null = null;
  /**
   * Single-flight guard (issue #23, bugs-7): only one submit/processJob may
   * be in flight at a time. Both are keyed on the same job pipeline — a
   * second Submit click while one is resolving must not click the real form
   * again, and a second processJob must not double-fill.
   */
  private inFlight: Promise<void> | null = null;

  /**
   * Run `task` under the single-flight guard. If another operation is in
   * flight, the caller waits for it to settle and then refuses (no page
   * interaction happens). The guard is set synchronously so two concurrent
   * calls cannot both pass the check.
   */
  private singleFlight(task: () => Promise<void>): Promise<void> {
    if (this.inFlight) {
      const prior = this.inFlight;
      return prior.then(() => {
        throw new Error('another apply operation is already in flight');
      });
    }
    const run = task().finally(() => {
      if (this.inFlight === run) this.inFlight = null;
    });
    this.inFlight = run;
    return run;
  }

  /** True while a submit/processJob is in flight (used by processNextQueued). */
  isBusy(): boolean {
    return this.inFlight !== null;
  }
  /** Ids of main app windows the agent must never touch (set by the shell). */
  private mainWindowIds: number[] = [];

  constructor(deps: AgentDeps) {
    this.deps = deps;
  }

  /** Register main-window ids that the agent is forbidden from using. */
  setForbiddenWindowIds(ids: number[]): void {
    this.mainWindowIds = [...ids];
  }

  private async window(): Promise<BrowserWindow> {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.win = new BrowserWindow({
      // Visible by default (config flag) so the user can watch the filling and
      // intervene on CAPTCHAs/logins; the isolation guard still guarantees the
      // agent never touches the main window.
      show: visibleApplyBrowser(),
      width: 1100,
      height: 800,
      title: 'jobly — applying',
      webPreferences: {
        // persistent partition — logins/cookies survive restarts (scope item 2)
        partition: APPLY_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    assertAgentWindowIsolated(this.win, this.mainWindowIds);
    return this.win;
  }

  /** Set the agent window title for the job currently being filled. */
  private setWindowTitle(company: string): void {
    if (this.win && !this.win.isDestroyed()) {
      this.win.setTitle(`jobly — applying at ${company}`);
    }
  }

  async close(): Promise<void> {
    if (this.win && !this.win.isDestroyed()) await this.win.destroy();
    this.win = null;
  }

  /** Process one queued job end-to-end up to the review pause. */
  processJob(jobId: string): Promise<void> {
    return this.singleFlight(() => this.doProcessJob(jobId));
  }

  private async doProcessJob(jobId: string): Promise<void> {
    const { applyStore } = this.deps;
    const row = applyStore.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    try {
      applyStore.setState(jobId, 'filling');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");

      const win = await this.window();
      this.setWindowTitle(row.company);
      // security-1 (issue #25): re-validate at the loadURL boundary — the
      // approval row may predate client-side validation or come from a
      // smuggled payload. Never load file:/data:/etc. into the window that
      // holds the user's saved site logins.
      try {
        assertHttpUrl(row.url);
      } catch (err) {
        applyStore.setState(jobId, 'failed', String((err as Error).message ?? err));
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
        return;
      }
      this.deps.onStatus?.(`Opening application at ${row.company}…`);
      await win.loadURL(row.url);

      const scrape = (await win.webContents.executeJavaScript(SCRAPE_SCRIPT, true)) as
        | { ok: true; fields: FormField[]; submitText: string }
        | { ok: false; error: string };
      if (!scrape.ok) {
        applyStore.setState(jobId, 'failed', scrape.error);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
        return;
      }

      const profile = this.deps.getProfile();
      if (!profile) {
        applyStore.setState(jobId, 'failed', 'no resume/profile uploaded');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
        return;
      }

      const { mapped, unmapped } = mapForm(scrape.fields, profile, this.deps.learnedLookup);
      const fills = mapped
        .filter((m) => m.value !== null && m.field.type !== 'file')
        .map((m) => ({ id: m.field.id, value: m.value as string }));

      let fillOk = false;
      if (fills.length > 0) {
        this.deps.onStatus?.('Filling contact details…');
        const result = (await win.webContents.executeJavaScript(fillScript(fills), true)) as
          | { ok: boolean; results?: { id: string; ok: boolean }[] }
          | { ok: false; error: string };
        fillOk = 'results' in result ? result.ok : false;
      }

      this.deps.onStatus?.('Attaching resume…');
      const screenshot = await win.webContents.capturePage();
      const payload: ReviewPayload = {
        jobId,
        fields: mapped.map((m) => ({
          key: m.field.id,
          label: greenhouseLabel(m.field),
          value: m.value ?? ''
        })),
        unmapped: unmapped.map((f) => ({
          id: f.id,
          label: greenhouseLabel(f) || f.id
        })),
        screenshot: screenshot ? screenshot.toDataURL() : null
      };
      if (unmapped.length > 0 && !fillOk) {
        applyStore.setState(jobId, 'failed', 'could not fill any fields');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
        return;
      }
      applyStore.setState(jobId, 'awaiting-review');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
      this.deps.onReview(payload);
    } catch (err) {
      applyStore.setState(jobId, 'failed', String((err as Error).message ?? err));
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
    }
  }

  /** User approved — fill the review answers in, then click submit. */
  submit(jobId: string, answers: Record<string, string> = {}): Promise<void> {
    return this.singleFlight(() => this.doSubmit(jobId, answers));
  }

  private async doSubmit(jobId: string, answers: Record<string, string>): Promise<void> {
    const { applyStore } = this.deps;
    const row = applyStore.getByJobId(jobId);
    if (!row || row.state !== 'awaiting-review') {
      throw new Error(`job ${jobId} is not awaiting review`);
    }
    const win = await this.window();
    // Submit-after-navigation guard (issue #23, security-4): the review
    // snapshot was taken on the job's URL. If the window has since navigated
    // (user intervention, redirect, reuse for the next job), do not click —
    // whatever is on screen is not the form the user reviewed.
    if (!agentWindowMatchesJob(win.webContents.getURL(), row.url)) {
      applyStore.setState(jobId, 'failed', 'agent window navigated away — retry to reload the form');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
      throw new Error(`agent window is no longer on ${row.url} — refusing to submit`);
    }
    // Issue #32 (features-6): the user may have typed answers for questions
    // the agent couldn't map. Fill them into the live form before clicking
    // submit — "Remember" alone must never imply "will be applied this time",
    // and a required question left blank would submit anyway.
    const reviewAnswers = Object.entries(answers)
      .filter(([id, value]) => typeof value === 'string' && value.trim() !== '')
      .map(([id, value]) => ({ id, value: value.trim() }));
    if (reviewAnswers.length > 0) {
      const filled = (await win.webContents.executeJavaScript(
        fillScript(reviewAnswers),
        true
      )) as { ok: boolean; results?: { id: string; ok: boolean }[] } | { ok: false; error: string };
      if (!('ok' in filled && filled.ok)) {
        applyStore.setState(jobId, 'failed', 'could not apply review answers to the form');
        this.deps.onStateChange();
        throw new Error('could not apply review answers to the form');
      }
    }
    const clicked = (await win.webContents.executeJavaScript(
      `(() => {
         const form = document.querySelector('form');
         if (!form) return { ok: false, error: 'no form' };
         const btn = form.querySelector('[type=submit], button');
         if (!btn) return { ok: false, error: 'no submit button' };
         btn.click();
         return { ok: true };
       })()`,
      true
    )) as { ok: boolean; error?: string };
    if (!clicked.ok) {
      applyStore.setState(jobId, 'failed', clicked.error ?? 'submit click failed');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
      return;
    }
    applyStore.setState(jobId, 'submitted');
    this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? "unknown");
  }

  /**
   * "Don't apply" (issue #32, ux-1): move the row from awaiting-review to the
   * terminal 'cancelled' state. Pure bookkeeping — this never touches the
   * agent window or the page, so it deliberately does NOT take the
   * single-flight guard (a submit in flight for a different job must not
   * block a cancel; the state machine itself rejects cancelling a row that
   * already left awaiting-review).
   */
  cancel(jobId: string): void {
    const { applyStore } = this.deps;
    const row = applyStore.getByJobId(jobId);
    if (!row || row.state !== 'awaiting-review') {
      throw new Error(`job ${jobId} is not awaiting review`);
    }
    applyStore.setState(jobId, 'cancelled');
    this.deps.onStateChange();
  }

  /**
   * Chain processing (issue #23, bugs-8): after a job reaches a stop state   * (awaiting-review, failed, submitted), pull the next queued job and
   * process it. Called from the shell's onStateChange handler; no-ops if
   * nothing is queued or the agent is busy.
   */
  processNextQueued(): void {
    if (this.isBusy()) return;
    const next = this.deps.applyStore.queued()[0];
    if (next) void this.processJob(next.job_id).catch(() => {});
  }
}
