/**
 * Mock IMAP server fixture: implements the subset of the ImapFlow interface
 * that email-imap.ts uses, recording every command it receives so tests can
 * assert no write operations were issued. Auth is validated like a real
 * server: wrong user/password → NO [AUTHENTICATIONFAILED] on connect.
 */

export interface MockMessage {
  uid: number;
  from: string;
  subject: string;
  date: Date;
  body: string;
}

export interface ImapConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface MockLock {
  release(): void;
}

export class MockImapServer {
  readonly config: ImapConfig;
  private messages: MockMessage[];
  private commands: string[] = [];
  private connected = false;

  constructor(opts: { messages?: MockMessage[] } = {}) {
    this.config = { host: 'mock.test', port: 993, user: 'test@example.com', password: 'app-password' };
    this.messages = [...(opts.messages ?? [])];
  }

  /** Client factory: validates the config's credentials on connect(). */
  open(): (config: ImapConfig) => {
    connect(): Promise<void>;
    logout(): Promise<void>;
    getMailboxLock(box: string): Promise<MockLock>;
    mailbox: { exists: number } | boolean;
    fetch(range: string, query: Record<string, unknown>): AsyncIterable<Record<string, unknown>>;
  } {
    const server = this;
    return (cfg: ImapConfig) => {
      const authValid = cfg.user === server.config.user && cfg.password === server.config.password;
      const client = {
        async connect() {
          if (!authValid) {
            const e = new Error('NO [AUTHENTICATIONFAILED] Invalid credentials');
            throw e;
          }
          server.connected = true;
        },
        async logout() {
          server.connected = false;
        },
        async getMailboxLock(box: string) {
          server.commands.push(`SELECT ${box}`);
          return { release() {} };
        },
        mailbox: { exists: server.messages.length } as { exists: number } | boolean,
        async *fetch(range: string, query: Record<string, unknown>) {
          server.commands.push(`FETCH ${range} ${Object.keys(query).join(',')}`);
          const sorted = [...server.messages].sort((a, b) => b.uid - a.uid);
          for (const m of sorted) {
            yield {
              uid: m.uid,
              envelope: {
                from: [{ address: m.from }],
                subject: m.subject,
                date: m.date
              },
              body: m.body
            };
          }
        }
      };
      return client as never;
    };
  }

  commandLog(): string[] {
    return [...this.commands];
  }

  isConnected(): boolean {
    return this.connected;
  }
}
