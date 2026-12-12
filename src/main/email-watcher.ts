/**
 * EmailWatcher (issue #114): owns the poll loop across configured IMAP
 * accounts. Read-only IMAP; classification through the LLM gateway path;
 * credentials stay in the EmailCredentialStore (safeStorage-encrypted).
 */

import type { EmailStore, EmailRow } from './email-store';
import type { EmailCredentialStore, EmailAccountInput } from './email-credentials';
import { pollAccount, type PollDeps, type PollResult } from './email-watch';
import type { ImapConfig } from './email-imap';

interface TimerImpl {
  setInterval(fn: () => void, ms: number): number;
  clearInterval(handle: number): void;
}

const realTimer: TimerImpl = {
  setInterval: (fn, ms) => setInterval(fn, ms) as unknown as number,
  clearInterval: (h) => clearInterval(h as unknown as NodeJS.Timeout)
};

export interface EmailWatcherOptions {
  store: EmailStore;
  creds: Pick<EmailCredentialStore, 'getAccount' | 'listAccounts'> & {
    removeAccount: (id: string) => Promise<void>;
    saveAccount: (a: EmailAccountInput) => Promise<void>;
  };
  deps: PollDeps;
  intervalMs?: number;
  timerImpl?: TimerImpl;
  onFeedChange?: (accountId: string) => void;
}

export class EmailWatcher {
  private store: EmailStore;
  private creds: EmailWatcherOptions['creds'];
  private deps: PollDeps;
  private intervalMs: number;
  private timer: TimerImpl;
  private handle: number | null = null;
  private onFeedChange?: (accountId: string) => void;
  private polling = false;

  constructor(opts: EmailWatcherOptions) {
    this.store = opts.store;
    this.creds = opts.creds;
    this.deps = opts.deps;
    this.intervalMs = opts.intervalMs ?? 5 * 60 * 1000;
    this.timer = opts.timerImpl ?? realTimer;
    this.onFeedChange = opts.onFeedChange;
  }

  start(): void {
    if (this.handle !== null) return;
    this.handle = this.timer.setInterval(() => {
      void this.pollNow();
    }, this.intervalMs);
  }

  stop(): void {
    if (this.handle !== null) {
      this.timer.clearInterval(this.handle);
      this.handle = null;
    }
  }

  async addAccount(account: EmailAccountInput): Promise<void> {
    await this.creds.saveAccount(account);
    await this.pollAccountById(account.id);
  }

  async removeAccount(id: string): Promise<void> {
    const cred = await this.creds.getAccount(id);
    await this.creds.removeAccount(id);
    // Feed rows are keyed by the account's user address, not the id.
    if (cred) this.store.removeAccount(cred.user);
  }

  listAccounts() {
    return this.creds.listAccounts();
  }

  async getFeed(accountId: string): Promise<EmailRow[]> {
    return this.store.listMessages(accountId);
  }

  async markSeen(id: number): Promise<void> {
    this.store.markSeen(id);
  }

  async pollNow(): Promise<PollResult[]> {
    if (this.polling) return [];
    this.polling = true;
    try {
      const results: PollResult[] = [];
      for (const meta of this.creds.listAccounts()) {
        results.push(await this.pollAccountById(meta.id));
      }
      return results;
    } finally {
      this.polling = false;
    }
  }

  private async pollAccountById(accountId: string): Promise<PollResult> {
    const cred = await this.creds.getAccount(accountId);
    if (!cred) return { fetched: 0, newMessages: 0, errors: [], error: 'account not found' };
    const config: ImapConfig = { host: cred.host, port: cred.port, user: cred.user, password: cred.password };
    const result = await pollAccount({ accountId: cred.user, config }, this.store, this.deps);
    if (result.newMessages > 0 && this.onFeedChange) this.onFeedChange(cred.user);
    return result;
  }
}
