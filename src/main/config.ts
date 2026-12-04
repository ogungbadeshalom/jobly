// Hard-coded LLM endpoint per project decision — not user-configurable.
// The API key never enters the repo: it is injected via env at packaging/runtime.
// BASE_URL may be overridden by env for tests only (local mock SSE server);
// the production value below is what ships.
export const LLM_BASE_URL = process.env.JOBLY_LLM_BASE_URL_OVERRIDE || 'https://freeinference.org/v1';
export const LLM_MODEL = 'glm-5.3-flash';

export function getApiKey(): string {
  const key = process.env.JOBLY_LLM_API_KEY;
  if (!key) {
    throw new Error('JOBLY_LLM_API_KEY is not set');
  }
  return key;
}
