// Hard-coded LLM endpoint per project decision — not user-configurable.
// The API key never enters the repo: it is injected via env at runtime, or
// read from resources/jobly.env (gitignored) in packaged builds.
// BASE_URL may be overridden by env for tests only (local mock SSE server);
// the production value below is what ships.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export const LLM_BASE_URL = process.env.JOBLY_LLM_BASE_URL_OVERRIDE || 'https://freeinference.org/v1';
export const LLM_MODEL = 'glm-5.3-flash';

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

export function getApiKey(): string {
  const key = resolveApiKey();
  if (!key) {
    throw new Error('JOBLY_LLM_API_KEY is not set');
  }
  return key;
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
