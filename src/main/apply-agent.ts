// v2 real-Chrome migration: the agent no longer hosts pages in an Electron
// BrowserWindow. It drives the user's installed Chrome via playwright-core
// (launchPersistentContext with channel 'chrome'), falling back to Edge and
// then to Playwright's bundled Chromium. The persistent profile dir means
// site logins/cookies survive restarts, and Playwright can natively attach
// files to file inputs (the old Electron path could not).
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  FormField,
  ProfileData,
  mapForm,
  greenhouseLabel
} from './field-mapping';
import { ApplyStore, ReviewPayload, ApplicationRow } from './apply-queue';
import { assertHttpUrl } from '../jobpond/client.js';

/**
 * Apply-er v2 agent: launches a real Chrome window (full-size, dedicated
 * profile) to open the job's application page, scrape the form, fill what it
 * can, and pause for user review before anything is submitted.
 *
 * Anti-bot honesty: v2 makes no attempt to evade detection (real Chrome, real
 * fingerprint). Noted in README.
 */

/** Channel fallback chain: installed Chrome → installed Edge → bundled Chromium. */
export const BROWSER_CHANNEL_CHAIN = ['chrome', 'msedge', 'chromium'] as const;
export type BrowserChannel = (typeof BROWSER_CHANNEL_CHAIN)[number];

/**
 * QA blocker #2 (main-window hijack), retained for the state machine's
 * history and tests: in v2 the agent runs in a separate Chromium process, so
 * it is structurally impossible for it to host a page in an Electron main
 * window — there is no Electron window at all. The guard is kept as an
 * assertion the shell can still call; it throws only if handed a window id,
 * which cannot happen in the Playwright path.
 */
export function assertAgentWindowIsolated(
  win: { id?: number; isVisible?: () => boolean } | null,
  forbiddenWindowIds: number[]
): void {
  if (win && win.id !== undefined && forbiddenWindowIds.includes(win.id)) {
    throw new Error(
      `apply agent attempted to use window ${win.id} which is a main app window — refusing`
    );
  }
  // null/no id = the Playwright-owned process: trivially isolated.
}

/** Enumerate form fields via Playwright locator/eval APIs — same shape as v1. */
async function scrapeFields(page: Page): Promise<
  { ok: true; fields: FormField[]; submitText: string } | { ok: false; error: string }
> {
  try {
    const result = await page.evaluate(() => {
      const form = document.querySelector('form');
      if (!form) return { ok: false as const, error: 'no form found on page' };
      const controls = Array.from(form.querySelectorAll('input, textarea, select'));
      const fields: Record<string, unknown>[] = [];
      for (const el of controls) {
        const typeAttr = (el.getAttribute('type') || 'text').toLowerCase();
        const input = el as HTMLInputElement;
        if (typeAttr === 'hidden' || typeAttr === 'submit' || typeAttr === 'button') continue;
        let type = 'text';
        if (el.tagName === 'TEXTAREA') type = 'textarea';
        else if (el.tagName === 'SELECT') type = 'select';
        else if (typeAttr === 'checkbox' || typeAttr === 'radio') type = 'checkbox';
        else if (typeAttr === 'file') type = 'file';
        else if (typeAttr === 'email') type = 'email';
        else if (typeAttr === 'tel') type = 'tel';
        else if (typeAttr === 'url') type = 'url';
        const labelFor = el.id
          ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]')
          : null;
        const label = labelFor
          ? (labelFor.textContent || '').trim()
          : el.closest('label')
            ? (el.closest('label')!.textContent || '').trim()
            : '';
        fields.push({
          id: input.name || el.id || 'field_' + fields.length,
          label,
          nameAttr: el.getAttribute('name') || '',
          type,
          required: input.required || !!el.getAttribute('aria-required'),
          options:
            el.tagName === 'SELECT'
              ? Array.from((el as HTMLSelectElement).options).map((o) => o.textContent!.trim())
              : undefined
        });
      }
      return {
        ok: true as const,
        fields,
        submitText:
          (form.querySelector('[type=submit], button') as HTMLElement | null)?.textContent || ''
      };
    });
    return result as
      | { ok: true; fields: FormField[]; submitText: string }
      | { ok: false; error: string };
  } catch (err) {
    return { ok: false, error: String((err as Error).message ?? err) };
  }
}

/**
 * Fill one field via Playwright APIs. SELECT keeps v1's fallback order:
 * exact text → case-insensitive text → option value. File inputs use
 * setInputFiles — v2 fixes v1's known "file inputs must be attached
 * natively" limitation. Playwright fires input/change events itself.
 */
async function fillOne(page: Page, id: string, value: string): Promise<{ ok: boolean; reason?: string }> {
  const locator = page.locator(`[name="${cssEscape(id)}"], #${cssEscape(id)}`).first();
  if ((await locator.count()) === 0) return { ok: false };
  const tag = await locator.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
  if (tag === 'select') {
    const select = page.locator(`select[name="${cssEscape(id)}"], select#${cssEscape(id)}`).first();
    const options = await select.locator('option').allTextContents();
    const values = await select.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    let chosen: string | null = null;
    for (let i = 0; i < options.length; i++) {
      if (options[i].trim() === value) { chosen = values[i]; break; }
    }
    if (chosen === null) {
      for (let i = 0; i < options.length; i++) {
        if (options[i].trim().toLowerCase() === value.toLowerCase()) { chosen = values[i]; break; }
      }
    }
    if (chosen === null) {
      for (const v of values) {
        if (v === value) { chosen = v; break; }
      }
    }
    if (chosen === null) return { ok: false, reason: 'no matching option' };
    await select.selectOption(chosen);
    return { ok: true };
  }
  if (tag === 'input' && (await locator.getAttribute('type')) === 'file') {
    // File inputs need a real path; Playwright attaches natively.
    return { ok: false, reason: 'file inputs are attached separately via setInputFiles' };
  }
  await locator.fill(value);
  return { ok: true };
}

/** Attach a resume to the first empty file input on the page (if any). */
async function attachResume(page: Page, resumePath: string): Promise<boolean> {
  const inputs = page.locator('input[type="file"]');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const input = inputs.nth(i);
    try {
      await input.setInputFiles(resumePath);
      return true;
    } catch {
      // hidden/disabled input — try the next one
    }
  }
  return false;
}

/** Click the form's submit button through Playwright. */
async function clickSubmit(page: Page): Promise<{ ok: boolean; error?: string }> {
  const form = page.locator('form').first();
  if ((await form.count()) === 0) return { ok: false, error: 'no form' };
  const btn = form.locator('[type=submit], button').first();
  if ((await btn.count()) === 0) return { ok: false, error: 'no submit button' };
  await btn.click();
  return { ok: true };
}

/** Small delay between fills so the typing looks human (user spec: fast but realistic). */
const FIELD_DELAY_MS = 100;

/** CSS ident/string escape usable in Node (CSS.escape is a browser-only global). */
function cssEscape(value: string): string {
  return value.replace(/([^a-zA-Z0-9_ -￿-])/g, '\\$1');
}

export interface AgentDeps {
  applyStore: ApplyStore;
  getProfile: () => ProfileData | null;
  learnedLookup: (question: string) => string | null;
  /** Called when the agent pauses for review (per-job). */
  onReview: (payload: ReviewPayload) => void;
  /** Called on queue state changes so the UI can update. The row (freshly
   * read after the transition) is passed so narration can include company/
   * error without a second lookup — argless calls would bind undefined. */
  onStateChange: (jobId: string, state: string, row?: ApplicationRow) => void;
  /** Optional per-step narration ("Filling contact details…") for chat status. */
  onStatus?: (text: string) => void;
  /** Directory for the persistent Chrome profile (logins survive restarts). */
  profileDir?: string;
  /**
   * Test seam: launch the persistent context. Defaults to Playwright's
   * chromium.launchPersistentContext with the channel fallback chain.
   */
  launchContext?: (profileDir: string) => Promise<BrowserContext>;
}

/**
 * Pure URL-match check for submit-after-navigation (issue #23, security-4):
 * the agent page must still be on the job's URL when Submit is approved.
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
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private launchFailedChannels: BrowserChannel[] = [];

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

  constructor(deps: AgentDeps) {
    this.deps = deps;
  }

  /**
   * Launch (or reuse) the persistent browser context. Tries the channel
   * chain chrome → msedge → bundled chromium; reports which one won so the
   * chat can tell the user. A launch failure for a missing channel is
   * remembered so retries do not re-attempt it.
   */
  private async browser(): Promise<BrowserContext> {
    // v8 QA D2: a cached context can die out from under us (the user's Chrome
    // is killed, a crash, or the profile was locked by a stale instance).
    // Handing back the dead context makes every subsequent newPage fail in
    // ~1s with "Target page, context or browser has been closed" forever.
    // Detect a closed/dead cached context and relaunch instead.
    if (this.context && this.contextClosed()) {
      console.error('[apply-agent] cached browser context was closed — relaunching');
      this.context = null;
      this.page = null;
    }
    if (this.context) return this.context;
    const profileDir = this.deps.profileDir ?? '';
    if (!profileDir) throw new Error('no chrome-profile directory configured');
    const launcher =
      this.deps.launchContext ??
      (async (dir: string) => {
        let lastErr: unknown = null;
        for (const channel of BROWSER_CHANNEL_CHAIN) {
          if (this.launchFailedChannels.includes(channel)) continue;
          try {
            return await chromium.launchPersistentContext(dir, {
              channel,
              headless: false,
              viewport: null, // full-size real window
              args: ['--start-maximized']
            });
          } catch (err) {
            lastErr = err;
            this.launchFailedChannels.push(channel);
          }
        }
        throw lastErr instanceof Error
          ? lastErr
          : new Error('no browser available — install Chrome or Edge, or run `npx playwright install chromium`');
      });
    this.context = await launcher(profileDir);
    return this.context;
  }

  /** True when the cached context can no longer produce pages. Playwright
   * exposes no isClosed() on BrowserContext, so probe it: a dead context
   * rejects newPage with "Target page, context or browser has been closed". */
  private contextClosed(): boolean {
    if (!this.context) return false;
    // A closed context has no open pages AND rejects a probe newPage; probing
    // is async, so the cheap synchronous signal is: the cached page is closed
    // AND the context has been through a close()/crash. We treat a rejected
    // newPage (handled in pageForJob) plus an explicit closed flag.
    return this.contextDestroyed;
  }

  private contextDestroyed = false;

  private async pageForJob(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    const context = await this.browser();
    try {
      this.page = await context.newPage();
      return this.page;
    } catch (err) {
      // v8 QA D2: the cached context died (Chrome killed / crashed). Drop it
      // and relaunch ONCE so a retry actually relaunches instead of failing
      // forever with "Target page, context or browser has been closed".
      this.contextDestroyed = true;
      this.context = null;
      this.page = null;
      const message = String((err as Error).message ?? err);
      console.error('[apply-agent] browser context died — relaunching:', message);
      const fresh = await this.browser();
      this.contextDestroyed = false;
      this.page = await fresh.newPage();
      return this.page;
    }
  }

  async close(): Promise<void> {
    if (this.page && !this.page.isClosed()) await this.page.close().catch(() => {});
    if (this.context) await this.context.close().catch(() => {});
    this.page = null;
    this.context = null;
    this.contextDestroyed = false;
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
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));

      // security-1 (issue #25): re-validate at the goto boundary — the
      // approval row may predate client-side validation or come from a
      // smuggled payload. Never load file:/data:/etc. into the browser that
      // holds the user's saved site logins.
      try {
        assertHttpUrl(row.url);
      } catch (err) {
        applyStore.setState(jobId, 'failed', String((err as Error).message ?? err));
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
      this.deps.onStatus?.(`Opening application at ${row.company}…`);
      const page = await this.pageForJob();
      await page.goto(row.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });

      const scrape = await scrapeFields(page);
      if (!scrape.ok) {
        applyStore.setState(jobId, 'failed', scrape.error);
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      const profile = this.deps.getProfile();
      if (!profile) {
        applyStore.setState(jobId, 'failed', 'no resume/profile uploaded');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }

      const { mapped, unmapped } = mapForm(scrape.fields, profile, this.deps.learnedLookup);

      let fillOk = false;
      const textFills = mapped.filter((m) => m.value !== null && m.field.type !== 'file');
      if (textFills.length > 0) {
        this.deps.onStatus?.('Filling contact details…');
        for (const m of textFills) {
          const res = await fillOne(page, m.field.id, m.value as string).catch(() => ({ ok: false }));
          if (res.ok) fillOk = true;
        }
      }

      this.deps.onStatus?.('Attaching resume…');
      if (profile.resumePath) {
        const attached = await attachResume(page, profile.resumePath).catch(() => false);
        if (attached) this.deps.onStatus?.('Resume attached.');
      }

      const screenshot = await page
        .screenshot({ type: 'png' })
        .then((buf) => `data:image/png;base64,${buf.toString('base64')}`)
        .catch(() => null);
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
        screenshot
      };
      if (unmapped.length > 0 && !fillOk) {
        applyStore.setState(jobId, 'failed', 'could not fill any fields');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        return;
      }
      applyStore.setState(jobId, 'awaiting-review');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      this.deps.onStatus?.('Paused for review — check the form, then approve.');
      this.deps.onReview(payload);
    } catch (err) {
      // v8 QA: failures here (browser launch, navigation) were swallowed —
      // zero console errors and no chat narration, so the user only saw a bare
      // "Failed" row. Log to the main-process console AND narrate into chat.
      const message = String((err as Error).message ?? err);
      console.error(`[apply-agent] job ${jobId} failed:`, message);
      this.deps.onStatus?.(`Apply failed at ${row.company}: ${message}`);
      applyStore.setState(jobId, 'failed', message);
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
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
    if (!this.page || this.page.isClosed()) {
      applyStore.setState(jobId, 'failed', 'agent page closed — retry to reload the form');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      throw new Error(`agent page is no longer open for ${jobId} — refusing to submit`);
    }
    const page = this.page;
    // Submit-after-navigation guard (issue #23, security-4): the review
    // snapshot was taken on the job's URL. If the page has since navigated
    // (user intervention, redirect, reuse for the next job), do not click —
    // whatever is on screen is not the form the user reviewed.
    if (!agentWindowMatchesJob(page.url(), row.url)) {
      applyStore.setState(jobId, 'failed', 'agent window navigated away — retry to reload the form');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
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
      let allOk = true;
      for (const { id, value } of reviewAnswers) {
        const res = await fillOne(page, id, value).catch(() => ({ ok: false }));
        if (!res.ok) allOk = false;
      }
      if (!allOk) {
        applyStore.setState(jobId, 'failed', 'could not apply review answers to the form');
        this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
        throw new Error('could not apply review answers to the form');
      }
    }
    const clicked = await clickSubmit(page).catch((err) => ({
      ok: false,
      error: String((err as Error).message ?? err)
    }));
    if (!clicked.ok) {
      applyStore.setState(jobId, 'failed', clicked.error ?? 'submit click failed');
      this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
      return;
    }
    applyStore.setState(jobId, 'submitted');
    this.deps.onStateChange(jobId, applyStore.getByJobId(jobId)?.state ?? 'unknown', applyStore.getByJobId(jobId));
  }

  /**
   * "Don't apply" (issue #32, ux-1): move the row from awaiting-review to the
   * terminal 'cancelled' state. Pure bookkeeping — this never touches the
   * browser, so it deliberately does NOT take the single-flight guard (a
   * submit in flight for a different job must not block a cancel; the state
   * machine itself rejects cancelling a row that already left awaiting-review).
   */
  cancel(jobId: string): void {
    const { applyStore } = this.deps;
    const row = applyStore.getByJobId(jobId);
    if (!row || row.state !== 'awaiting-review') {
      throw new Error(`job ${jobId} is not awaiting review`);
    }
    applyStore.setState(jobId, 'cancelled');
    this.deps.onStateChange(jobId, 'cancelled', applyStore.getByJobId(jobId));
  }

  /**
   * Chain processing (issue #23, bugs-8): after a job reaches a stop state
   * (awaiting-review, failed, submitted), pull the next queued job and
   * process it. Called from the shell's onStateChange handler; no-ops if
   * nothing is queued or the agent is busy.
   */
  processNextQueued(): void {
    if (this.isBusy()) return;
    const next = this.deps.applyStore.queued()[0];
    if (next) void this.processJob(next.job_id).catch(() => {});
  }
}
