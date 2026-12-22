// Issue #353 — JobPond HTTPS search fails intermittently in-app ("fetch
// failed") while https://jobpond.pitchr.com.ng is healthy.
//
// Root cause: Node/undici's default connect timeout is 10s; on some networks
// the Cloudflare-fronted TLS handshake intermittently exceeds it, so a
// connect-phase ECONNRESET/timeout surfaces as a generic TypeError
// "fetch failed" even though the server is fine.
//
// Fix part 1: install a global dispatcher with a generous connect budget
// (30s). Called once at main-process startup.

import { Agent, setGlobalDispatcher } from 'undici';

export const JOBPOND_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Install the app-wide undici dispatcher with a 30s connect timeout.
 * @param {{ setGlobalDispatcher: (d: never) => void }} [deps] injectable for tests
 */
export function installJobPondFetchDispatcher(
  deps: { setGlobalDispatcher: (d: Agent) => void } = {
    setGlobalDispatcher: setGlobalDispatcher as unknown as (d: Agent) => void
  }
): void {
  const agent = new Agent({ connect: { timeout: JOBPOND_CONNECT_TIMEOUT_MS } });
  deps.setGlobalDispatcher(agent);
}
