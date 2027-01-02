// Hard-coded LLM gateway endpoint per project decision (v0.3.1 gateway model)
// — not user-configurable. The VPS gateway injects the API key server-side;
// the app ships with NO key and never sends credentials to the gateway.
// Dev machines only: set JOBLY_LLM_GATEWAY_URL to point elsewhere (e.g. the
// freeinference endpoint) and JOBLY_LLM_API_KEY for direct-dev mode.
export const LLM_GATEWAY_DEFAULT = 'https://jobly-gateway.pitchr.com.ng/v1';
export const LLM_MODEL = 'deepseek-v4-flash';

/** Engraved gateway URL, with a dev-only env override (no settings UI). */
export function resolveLlmGatewayUrl(env: { JOBLY_LLM_GATEWAY_URL?: string } = process.env): string {
  if (env.JOBLY_LLM_GATEWAY_URL) return env.JOBLY_LLM_GATEWAY_URL;
  return LLM_GATEWAY_DEFAULT;
}

/**
 * Direct-dev mode only: the gateway URL was overridden away from the engraved
 * default AND an explicit key is present. In that mode the client talks
 * straight to the upstream provider and sends Bearer auth itself. Shipped
 * default → no key, no Authorization header, ever.
 */
export function isDirectDevMode(env: {
  JOBLY_LLM_GATEWAY_URL?: string;
  JOBLY_LLM_API_KEY?: string;
} = process.env): boolean {
  return Boolean(env.JOBLY_LLM_GATEWAY_URL && env.JOBLY_LLM_API_KEY);
}

import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export const LLM_BASE_URL = process.env.JOBLY_LLM_BASE_URL_OVERRIDE || 'https://freeinference.org/v1';

/**
 * Resolves the LLM API key. Priority:
 * 1. JOBLY_LLM_API_KEY environment variable (dev / CI).
 * 2. jobly.env file shipped next to the app: for packaged builds,
 *    electron-builder copies resources/jobly.env to <app>/resources/jobly.env
 *    via extraResources. That file is gitignored — never committed.
 */
export function resolveApiKey(
  env: NodeJS.ProcessEnv = process.env,
  resourcesDir?: string,
): string | undefined {
  if (env.JOBLY_LLM_API_KEY) return env.JOBLY_LLM_API_KEY;
  // Packaged builds: electron-builder's extraResources lands at
  // <app>/resources, which Electron exposes as process.resourcesPath
  // (distinct from app.getAppPath(), which points at app.asar).
  // Dev/test builds fall back to the repo's resources/ dir.
  let appRoot: string | undefined;
  try {
    appRoot = app.getAppPath();
  } catch {
    appRoot = undefined;
  }
  const candidates = resourcesDir
    ? [path.join(resourcesDir, 'jobly.env')]
    : [
        (process as unknown as { resourcesPath?: string }).resourcesPath
          ? path.join((process as unknown as { resourcesPath: string }).resourcesPath, 'jobly.env')
          : undefined,
        appRoot ? path.join(appRoot, 'resources', 'jobly.env') : undefined,
        path.join(__dirname, '..', '..', 'resources', 'jobly.env'),
      ];
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    try {
      const line = fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .find((l) => l.startsWith('JOBLY_LLM_API_KEY='));
      if (line) {
        const value = line.slice('JOBLY_LLM_API_KEY='.length).trim();
        if (value && value !== 'your-api-key-here') return value;
      }
    } catch {
      // unreadable file — try the next candidate
    }
  }
  return undefined;
}

/**
 * Optional key for direct-dev mode only. Returns undefined when no key is
 * configured — the gateway injects credentials server-side, so a missing key
 * is NOT an error (v0.3.1 gateway model: no key = no failure).
 */
export function getApiKey(
  env: NodeJS.ProcessEnv = process.env,
  resourcesDir?: string,
): string | undefined {
  if (env.JOBLY_LLM_API_KEY) return env.JOBLY_LLM_API_KEY;
  if (resolveLlmGatewayUrl(env) === LLM_GATEWAY_DEFAULT) return undefined;
  // Direct-dev (overridden gateway): fall back to the jobly.env file too.
  return resolveApiKey(env, resourcesDir);
}

/**
 * Issue #297: 2Captcha API key from the dev env var / local jobly.env.
 * Returns undefined when unset — the human-in-the-loop pause is the fallback.
 * Dev/test ONLY path for the value: production persists it in the encrypted
 * credential store (see captcha-credentials.ts), which takes precedence.
 */
export function resolveCaptchaApiKey(
  env: NodeJS.ProcessEnv = process.env,
  resourcesDir?: string,
): string | undefined {
  if (env.JOBLY_CAPTCHA_API_KEY) return env.JOBLY_CAPTCHA_API_KEY;
  const candidates = resourcesDir
    ? [path.join(resourcesDir, 'jobly.env')]
    : [
        (process as unknown as { resourcesPath?: string }).resourcesPath
          ? path.join((process as unknown as { resourcesPath: string }).resourcesPath, 'jobly.env')
          : undefined,
        path.join(__dirname, '..', '..', 'resources', 'jobly.env')
      ];
  for (const file of candidates) {
    if (!file || !fs.existsSync(file)) continue;
    try {
      const line = fs
        .readFileSync(file, 'utf8')
        .split(/\r?\n/)
        .find((l) => l.startsWith('JOBLY_CAPTCHA_API_KEY='));
      if (line) {
        const value = line.slice('JOBLY_CAPTCHA_API_KEY='.length).trim();
        if (value) return value;
      }
    } catch {
      // unreadable file — try the next candidate
    }
  }
  return undefined;
}

/**
 * Whether the apply agent's BrowserWindow is shown while it fills an
 * application. Visible by default so the user can watch (and intervene via
 * the site's own CAPTCHAs/logins); set JOBLY_VISIBLE_APPLY_BROWSER=0 to hide.
 */
export const VISIBLE_APPLY_BROWSER_DEFAULT = true;

export function visibleApplyBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.JOBLY_VISIBLE_APPLY_BROWSER === undefined) return VISIBLE_APPLY_BROWSER_DEFAULT;
  return env.JOBLY_VISIBLE_APPLY_BROWSER !== '0';
}

/**
 * Issue #558 §2 APPLY GATE: rows whose server cross-encoder fit (0-1) is
 * below the threshold are auto-skipped — logged (`fit_below_threshold`),
 * never applied. CONFIG, not a constant: JOBLY_FIT_GATE_THRESHOLD overrides
 * (dev/QA tuning); the value must be a finite number in [0, 1], else the
 * engraved default stands. The gate itself lives in the apply agent's
 * doProcessJob (read fresh per row, so an env change takes effect without a
 * restart).
 */
export const FIT_GATE_THRESHOLD_DEFAULT = 0.35;

export function resolveFitGateThreshold(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.JOBLY_FIT_GATE_THRESHOLD;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return n;
  }
  return FIT_GATE_THRESHOLD_DEFAULT;
}

/**
 * Locate-model split (Midscene MIDSCENE_LOCATE_MODEL_* pattern, PR #204): the
 * model used for locate/grounding calls is configurable — settings
 * preference `locateModel` first, then the JOBLY_LOCATE_MODEL env var — and
 * falls back GRACEFULLY to the current single-model behavior (LLM_MODEL)
 * when neither is set. Blank/whitespace values never take.
 */
export function resolveLocateModel(
  prefs: { locateModel?: string | null } = {},
  env: { JOBLY_LOCATE_MODEL?: string } = process.env
): string {
  const fromSettings = typeof prefs.locateModel === 'string' ? prefs.locateModel.trim() : '';
  if (fromSettings) return fromSettings;
  const fromEnv = typeof env.JOBLY_LOCATE_MODEL === 'string' ? env.JOBLY_LOCATE_MODEL.trim() : '';
  if (fromEnv) return fromEnv;
  return LLM_MODEL;
}
