/**
 * v1.0 licensing (docs/DESIGN-auth-and-licensing.md §4.1): the license token
 * persisted safeStorage-encrypted at rest (DPAPI on Windows) — the same
 * sidecar-file pattern as CaptchaCredentialStore (captcha-credentials.ts).
 * The plaintext token never touches settings.db and is never returned to the
 * renderer; license:status exposes only the PARSED payload fields.
 */

import { join } from 'node:path';
import type { SafeStorageLike } from './email-credentials';

export class LicenseStore {
  private dir: string;
  private safeStorage: SafeStorageLike;
  private cache: string | null | undefined;

  constructor(dir: string, safeStorage: SafeStorageLike) {
    this.dir = dir;
    this.safeStorage = safeStorage;
  }

  private get path(): string {
    return join(this.dir, 'license-token.json');
  }

  private load(): string | null {
    if (this.cache !== undefined) return this.cache;
    try {
      // Lazy require keeps this module importable in pure-node tests.
      const fs = require('node:fs');
      if (fs.existsSync(this.path)) {
        const row = JSON.parse(fs.readFileSync(this.path, 'utf8')) as { enc?: string };
        if (row.enc) {
          this.cache = this.safeStorage.decryptString(Buffer.from(row.enc, 'base64'));
          return this.cache;
        }
      }
    } catch {
      // Corrupt file (or unavailable safeStorage) → the clean "not activated"
      // state; a re-activation rewrites the file.
    }
    this.cache = null;
    return null;
  }

  /** The stored token, or null when not activated / corrupt. */
  getToken(): string | null {
    return this.load();
  }

  hasToken(): boolean {
    return this.load() !== null;
  }

  saveToken(token: string): void {
    const enc = this.safeStorage.encryptString(token).toString('base64');
    const fs = require('node:fs');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.path, JSON.stringify({ enc }, null, 2), { mode: 0o600 });
    fs.chmodSync(this.path, 0o600);
    this.cache = token;
  }

  /** Clear (deactivate). */
  clearToken(): void {
    const fs = require('node:fs');
    try {
      fs.rmSync(this.path, { force: true });
    } catch {
      // already gone
    }
    this.cache = null;
  }
}
