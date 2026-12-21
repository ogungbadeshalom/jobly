/**
 * IMAP client wrapper (issue #114): connection test + read-only fetch of
 * recent INBOX messages via imapflow. TLS is required (secure: true, port
 * 993 default). Only SELECT / LIST / FETCH / SEARCH-style read operations
 * are ever issued — no STORE, EXPUNGE, DELETE or MOVE, ever.
 */

import { ImapFlow } from 'imapflow';
import { setDefaultAutoSelectFamily } from 'node:net';

// Same Happy-Eyeballs fix as llm.ts: on networks with a black-holed IPv6
// route, the default connect order can hang until timeout. Race both
// families instead. Best-effort — older Node builds lack the API.
try {
  setDefaultAutoSelectFamily(true);
} catch {
  // API unavailable on this Node — fall back to default connect behavior.
}

export interface ImapConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface FetchedMessage {
  uid: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export type ClientFactory = (config: ImapConfig) => ImapFlow;

const defaultFactory: ClientFactory = (config) =>
  new ImapFlow({
    host: config.host,
    port: config.port,
    secure: true, // TLS only — non-negotiable (issue #114)
    auth: { user: config.user, pass: config.password },
    logger: false,
    tls: { rejectUnauthorized: true }
  });

function snippetFromBody(body: unknown): string {
  const text = typeof body === 'string' ? body : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/**
 * Issue #235: classify a connect failure into a message the user can act on.
 * imapflow rejects failed LOGIN/AUTHENTICATE with a bare `Error('Command failed')`
 * and keeps the real reason in err.responseText / err.responseStatus; Node's
 * socket layer passes raw codes (ENOTFOUND, ECONNREFUSED, ...) as the message.
 * Never surface those internals as "the exact error" — the UI contract (user
 * guide §2) promises a fixable message, with raw detail kept for the log.
 */
export function classifyImapError(err: unknown, config: ImapConfig): { error: string; detail: string } {
  const e = err as Error & { code?: string; responseStatus?: string; responseText?: string };
  const detail = String(e?.responseText || e?.message || err);
  const code = String(e?.code ?? '');

  if (e?.responseStatus === 'NO' || e?.responseStatus === 'BAD') {
    return {
      error: 'Login failed — the server rejected this address or app password. Check both, then save and test again.',
      detail
    };
  }
  if (e?.authenticationFailed || /Please configure the login|No password configured|Login is disabled/i.test(detail)) {
    return {
      error: 'Login failed — the server rejected this address or app password. Check both, then save and test again.',
      detail
    };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo|ENOTFOUND|EAI_AGAIN/i.test(detail)) {
    return {
      error: `Couldn't find the server "${config.host}" — check the IMAP host for typos and your internet connection.`,
      detail
    };
  }
  if (code === 'ECONNREFUSED') {
    return {
      error: `The server at ${config.host}:${config.port} refused the connection — check the host and port (Gmail needs 993).`,
      detail
    };
  }
  if (code === 'CONNECT_TIMEOUT' || code === 'GREETING_TIMEOUT' || code === 'ETIMEOUT' || /timed? ?out|ETIMEDOUT/i.test(detail)) {
    return {
      error: `The connection to ${config.host}:${config.port} timed out — check the host, port and your firewall.`,
      detail
    };
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || /socket hang up|connection closed|ECONNRESET|EPIPE/i.test(detail)) {
    return {
      error: `The connection to ${config.host}:${config.port} was dropped — the port may not be an IMAP (TLS) server. Try port 993.`,
      detail
    };
  }
  if (/certificate|SSL|TLS|self-signed|unable to verify|CERT/i.test(detail)) {
    return {
      error: `Couldn't establish a secure (TLS) connection to ${config.host} — check the host and port (use 993, not 143).`,
      detail
    };
  }
  return {
    error: `Couldn't connect to ${config.host}:${config.port}. Check the host, port, address and app password.`,
    detail
  };
}

export async function testConnection(
  config: ImapConfig,
  factory: ClientFactory = defaultFactory,
  timeoutMs = 30_000
): Promise<{ ok: boolean; error?: string; detail?: string }> {
  let client: ImapFlow | null = null;
  try {
    client = factory(config);
    // Issue #315: imapflow's connect() can hang past its own timeout on an
    // unroutable host — bound the whole test so the UI always gets an answer.
    const timedOut = Symbol('timeout');
    const result = await Promise.race([
      client.connect().then(() => ({ ok: true as const })),
      new Promise((resolve) => setTimeout(() => resolve(timedOut), timeoutMs))
    ]);
    if (result === timedOut) {
      const { error, detail } = classifyImapError(new Error('connection timed out'), config);
      return { ok: false, error, detail };
    }
    return result;
  } catch (err) {
    const { error, detail } = classifyImapError(err, config);
    // Raw detail stays available for logs/support but is not what the user
    // is shown — it is an internal error string, not a fix hint (issue #235).
    console.error('[email-imap] test connection failed:', detail);
    return { ok: false, error, detail };
  } finally {
    try {
      await client?.logout();
    } catch {
      // already disconnected
    }
  }
}

export async function fetchRecentMessages(
  config: ImapConfig,
  limit: number,
  factory: ClientFactory = defaultFactory
): Promise<FetchedMessage[]> {
  let client: ImapFlow | null = null;
  try {
    client = factory(config);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    const out: FetchedMessage[] = [];
    try {
      const mailbox = client.mailbox;
      const exists = typeof mailbox === 'object' && mailbox !== null ? Number((mailbox as { exists?: number }).exists ?? 0) : 0;
      if (exists > 0) {
        const start = Math.max(1, exists - Math.max(0, limit - 1));
        for await (const msg of client.fetch(`${start}:*`, { envelope: true, bodyStructure: false, uid: true })) {
          const fromAddr = msg.envelope?.from?.[0]?.address ?? '';
          out.push({
            uid: msg.uid,
            from: fromAddr,
            subject: msg.envelope?.subject ?? '',
            date: (msg.envelope?.date ?? new Date(0)).toISOString(),
            snippet: snippetFromBody((msg as { body?: unknown }).body)
          });
        }
        // newest first (uids descending), capped at the requested limit
        out.sort((a, b) => b.uid - a.uid);
        out.length = Math.min(out.length, limit);
      }
    } finally {
      lock.release();
    }
    return out;
  } finally {
    try {
      await client?.logout();
    } catch {
      // already disconnected
    }
  }
}
