/**
 * Inbox watching orchestrator (issue #114): polls each configured IMAP
 * account on an interval (or on demand), fetches recent read-only, classifies
 * via the LLM gateway path, and persists into the EmailStore. Never throws
 * outward — poll results carry errors.
 */

import type { EmailStore } from './email-store';
import { classifyEmail, type EmailCategory } from './email-classify';
import { fetchRecentMessages, type ImapConfig } from './email-imap';

export interface PollDeps {
  fetchRecent: (config: ImapConfig, limit: number) => Promise<
    Array<{ uid: number; from: string; subject: string; date: string; snippet: string }>
  >;
  classify: (email: { subject: string; from: string; date: string; body: string }) => Promise<EmailCategory>;
  /** LLM completion used for classification (existing gateway path). */
  complete: (messages: Array<{ role: string; content: string }>) => Promise<string>;
}

export interface PollAccount {
  accountId: string;
  config: ImapConfig;
}

export interface PollResult {
  fetched: number;
  newMessages: number;
  errors: string[];
  error?: string;
}

const FETCH_LIMIT = 20;

export async function pollAccount(
  account: PollAccount,
  store: EmailStore,
  deps: PollDeps
): Promise<PollResult> {
  try {
    const messages = await deps.fetchRecent(account.config, FETCH_LIMIT);
    const watermark = store.lastSeenUid(account.accountId);
    const fresh = messages.filter((m) => m.uid > watermark);
    const errors: string[] = [];
    for (const m of fresh) {
      let category: EmailCategory = 'other';
      try {
        category = await deps.classify({
          subject: m.subject,
          from: m.from,
          date: m.date,
          body: m.snippet
        });
      } catch {
        errors.push(`uid ${m.uid}: classification failed`);
      }
      store.upsertMessage({
        accountId: account.accountId,
        uid: m.uid,
        from: m.from,
        subject: m.subject,
        date: m.date,
        snippet: m.snippet,
        category
      });
    }
    return { fetched: messages.length, newMessages: fresh.length, errors };
  } catch (err) {
    return { fetched: 0, newMessages: 0, errors: [], error: String((err as Error).message ?? err) };
  }
}

/** Interval tracker with failure backoff: after N consecutive failures the
 * poll waits longer, so a flaky network never hammers the mail server. */
export class PollState {
  failures = 0;
  lastPolled = 0;
  private intervalMs: number;

  constructor(intervalMs: number) {
    this.intervalMs = intervalMs;
  }

  due(now = Date.now()): boolean {
    if (this.lastPolled === 0) return true;
    const backoff = Math.min(this.failures, 4) * this.intervalMs;
    return now - this.lastPolled >= this.intervalMs + backoff;
  }

  recordSuccess(now = Date.now()): void {
    this.failures = 0;
    this.lastPolled = now;
  }

  recordFailure(now = Date.now()): void {
    this.failures += 1;
    this.lastPolled = now;
  }
}
