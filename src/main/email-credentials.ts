/**
 * Email account credential storage (issue #114 security requirement):
 * passwords encrypted at rest with Electron safeStorage (DPAPI on Windows),
 * plaintext existing only in memory. Other fields stay readable so the
 * Settings UI can list accounts without decrypting anything.
 */

import { join } from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/** Fallback used when Electron's safeStorage is unavailable (tests, dev CLI). */
export class MemorySafeStorage implements SafeStorageLike {
  encryptString(plain: string): Buffer {
    return Buffer.concat([Buffer.from('mem:'), Buffer.from(plain, 'utf8')]);
  }
  decryptString(encrypted: Buffer): string {
    const s = encrypted.toString('utf8');
    return s.startsWith('mem:') ? s.slice(4) : s;
  }
  isEncryptionAvailable(): boolean {
    return true;
  }
}

export interface EmailAccountInput {
  id: string;
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface EmailAccountMeta {
  id: string;
  host: string;
  port: number;
  user: string;
}

interface StoredAccount {
  id: string;
  host: string;
  port: number;
  user: string;
  enc: string; // base64 safeStorage blob
}

const EMPTY: StoredAccount[] = [];

export class EmailCredentialStore {
  private dir: string;
  private safeStorage: SafeStorageLike;
  private cache: StoredAccount[] | null = null;

  constructor(dir: string, safeStorage: SafeStorageLike) {
    this.dir = dir;
    this.safeStorage = safeStorage;
  }

  private get path(): string {
    return join(this.dir, 'email-accounts.json');
  }

  private load(): StoredAccount[] {
    if (this.cache) return this.cache;
    try {
      const fs = require('node:fs');
      if (fs.existsSync(this.path)) {
        this.cache = JSON.parse(fs.readFileSync(this.path, 'utf8')) as StoredAccount[];
        return this.cache;
      }
    } catch {
      // corrupt file → treat as empty
    }
    this.cache = EMPTY;
    return this.cache;
  }

  private save(accounts: StoredAccount[]): void {
    this.cache = accounts;
    const fs = require('node:fs');
    fs.mkdirSync(this.dir, { recursive: true });
    // Credential sidecar: owner-only permissions (0600). `mode` applies only at
    // file creation, so chmod after every write to also fix files created by
    // older builds (matches server gmail-codes.js pattern).
    fs.writeFileSync(this.path, JSON.stringify(accounts, null, 2), { mode: 0o600 });
    fs.chmodSync(this.path, 0o600);
  }

  async saveAccount(account: EmailAccountInput): Promise<void> {
    const enc = this.safeStorage.encryptString(account.password).toString('base64');
    const accounts = this.load().filter((a) => a.id !== account.id);
    accounts.push({
      id: account.id,
      host: account.host,
      port: account.port,
      user: account.user,
      enc
    });
    this.save(accounts);
  }

  async getAccount(id: string): Promise<EmailAccountInput | null> {
    const row = this.load().find((a) => a.id === id);
    if (!row) return null;
    return {
      id: row.id,
      host: row.host,
      port: row.port,
      user: row.user,
      password: this.safeStorage.decryptString(Buffer.from(row.enc, 'base64'))
    };
  }

  listAccounts(): EmailAccountMeta[] {
    return this.load().map(({ id, host, port, user }) => ({ id, host, port, user }));
  }

  async removeAccount(id: string): Promise<void> {
    this.save(this.load().filter((a) => a.id !== id));
  }

  /**
   * Issue #264 complete reset: drop every stored credential. The file stays
   * as an empty JSON array (same 0600 mode) — never deleted-then-broken.
   */
  clearAll(): void {
    this.cache = [];
    this.save([]);
  }
}

/**
 * Issue #407: resolve the effective app password for an Email access save.
 * A typed password wins (trimmed). A blank password is a "keep the stored
 * credential" sentinel — it resolves to the stored password for the same
 * user, or null when there is none (caller rejects the save). Never returns
 * a wiped/empty credential: a blank save can no longer destroy a working
 * config.
 */
export async function resolveEmailSavePassword(
  password: string,
  user: string,
  getAccount: (id: string) => Promise<EmailAccountInput | null>
): Promise<string | null> {
  const trimmed = String(password ?? '').trim();
  if (trimmed !== '') return trimmed;
  const stored = await getAccount(user);
  const storedPassword = String(stored?.password ?? '').trim();
  return storedPassword !== '' ? storedPassword : null;
}
