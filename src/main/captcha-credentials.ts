/**
 * Issue #297 — 2Captcha API key storage: safeStorage-encrypted at rest (DPAPI
 * on Windows), plaintext only in memory. Same treatment as the email app
 * password (email-credentials.ts): a single sidecar file with owner-only
 * permissions, written through a tiny store class.
 *
 * The stored value is NEVER returned to the renderer — settings:get exposes
 * only a boolean (captchaKeyConfigured). The key leaves this module only into
 * the outgoing 2Captcha request and the redaction registry.
 */

import { join } from 'node:path';
import { registerCaptchaSecret } from './captcha-secrets';
import type { SafeStorageLike } from './email-credentials';

export class CaptchaCredentialStore {
  private dir: string;
  private safeStorage: SafeStorageLike;
  private cache: string | null = null;

  constructor(dir: string, safeStorage: SafeStorageLike) {
    this.dir = dir;
    this.safeStorage = safeStorage;
  }

  private get path(): string {
    return join(this.dir, 'captcha-key.json');
  }

  private load(): string | null {
    if (this.cache !== null) return this.cache === '' ? null : this.cache;
    try {
      const fs = require('node:fs');
      if (fs.existsSync(this.path)) {
        const row = JSON.parse(fs.readFileSync(this.path, 'utf8')) as { enc?: string };
        if (row.enc) {
          const plain = this.safeStorage.decryptString(Buffer.from(row.enc, 'base64'));
          registerCaptchaSecret(plain);
          this.cache = plain;
          return plain;
        }
      }
    } catch {
      // corrupt file → treat as unset
    }
    this.cache = '';
    return null;
  }

  /** Decrypted key, or null when unset. Registers it for redaction. */
  getKey(): string | null {
    return this.load();
  }

  hasKey(): boolean {
    return this.load() !== null;
  }

  saveKey(key: string): void {
    const enc = this.safeStorage.encryptString(key).toString('base64');
    const fs = require('node:fs');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.path, JSON.stringify({ enc }, null, 2), { mode: 0o600 });
    fs.chmodSync(this.path, 0o600);
    registerCaptchaSecret(key);
    this.cache = key;
  }

  /** Clear (Preferences "data reset" / explicit removal). */
  clearKey(): void {
    const fs = require('node:fs');
    try {
      fs.rmSync(this.path, { force: true });
    } catch {
      // already gone
    }
    this.cache = '';
  }
}
