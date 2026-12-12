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

export async function testConnection(
  config: ImapConfig,
  factory: ClientFactory = defaultFactory
): Promise<{ ok: boolean; error?: string }> {
  let client: ImapFlow | null = null;
  try {
    client = factory(config);
    await client.connect();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error).message ?? err) };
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
