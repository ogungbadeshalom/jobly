// Issue #153 Phase 1 — named Chrome profile registry.
//
// Ported concept (registry of named profiles → own user-data-dir) from:
//   - kaitranntt/chrome-profile (MIT) — named profile → --user-data-dir spawn
//   - matyaskovecses/ProfilePilot (MIT) — profile metadata JSON shape
// No MCP plumbing, no fingerprint spoofing: the real (snapshotted) profile is
// the anti-ban layer, matching Jobly's no-stealth rule.
//
// Storage: chrome-profile/profiles.json — { profiles: ProfileRecord[] } —
// file-system + JSON only (no DB), same spirit as server/storage JSON files.
// Directory convention: chrome-profile/<profile-id>/ holds that profile's
// disposable user-data-dir copy. NEVER the user's live Chrome profile: the
// only operation ever performed on the live dir is copyProfileSnapshot READ
// from it (existing apply-agent contract).
//
// Backward compatibility: an empty/missing registry or id 'default' falls
// back to today's behavior — snapshot into the base chrome-profile dir each
// run. No migration needed.
import fs from 'node:fs';
import path from 'node:path';
import { copyProfileSnapshot } from './apply-agent';

export type ProfileSource = 'user-snapshot' | 'fresh' | 'prior-run';

export interface ProfileRecord {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
  source: ProfileSource;
  userDataDir: string;
}

export interface ProfileRegistryShape {
  profiles: ProfileRecord[];
}

/** The implicit profile id meaning "today's behavior" (snapshot each run). */
export const DEFAULT_PROFILE_ID = 'default';

/** Valid profile id segment: filesystem-safe, non-empty. */
export function isValidProfileId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
}

/** Deterministic id from a name: lowercase, spaces→dashes, stripped. */
export function profileIdFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'profile';
}

export class ProfileRegistry {
  constructor(
    /** The agent's chrome-profile root (e.g. <userData>/chrome-profile). */
    private rootDir: string,
    /** Source dir to snapshot the user's live profile FROM (read-only). */
    private snapshotSourceDir: string
  ) {}

  private get registryPath(): string {
    return path.join(this.rootDir, 'profiles.json');
  }

  /** Profile-specific user-data-dir: chrome-profile/<id>/ */
  profileDir(id: string): string {
    return path.join(this.rootDir, id);
  }

  private read(): ProfileRegistryShape {
    try {
      const raw = JSON.parse(fs.readFileSync(this.registryPath, 'utf8'));
      if (raw && Array.isArray(raw.profiles)) {
        return { profiles: raw.profiles as ProfileRecord[] };
      }
    } catch {
      // missing/corrupt registry — treated as empty (default-profile behavior)
    }
    return { profiles: [] };
  }

  private write(shape: ProfileRegistryShape): void {
    fs.mkdirSync(this.rootDir, { recursive: true });
    fs.writeFileSync(this.registryPath, JSON.stringify(shape, null, 2), 'utf8');
  }

  listProfiles(): ProfileRecord[] {
    return this.read().profiles;
  }

  getProfile(id: string): ProfileRecord | null {
    return this.read().profiles.find((p) => p.id === id) ?? null;
  }

  /**
   * Create a named profile. `seedFromUserProfile` snapshots the user's live
   * Chrome profile INTO the new profile dir immediately (disposable copy —
   * the live dir is only ever read). Two profiles cannot share an id.
   */
  createProfile(
    name: string,
    opts: { seedFromUserProfile?: boolean; id?: string } = {}
  ): ProfileRecord {
    const trimmed = name.trim();
    if (!trimmed) throw new Error('profile name is required');
    const id = opts.id ?? profileIdFromName(trimmed);
    if (!isValidProfileId(id)) {
      throw new Error(`invalid profile id "${id}"`);
    }
    if (id === DEFAULT_PROFILE_ID) {
      throw new Error('"default" is reserved for the implicit single-run profile');
    }
    const shape = this.read();
    if (shape.profiles.some((p) => p.id === id)) {
      throw new Error(`profile "${id}" already exists`);
    }
    const dir = this.profileDir(id);
    let source: ProfileSource = 'fresh';
    if (opts.seedFromUserProfile) {
      // Snapshot from the LIVE profile into the new dir (read-only on live).
      // Failure is non-fatal: a fresh dir still yields a working profile.
      source = copyProfileSnapshot(this.snapshotSourceDir, dir)
        ? 'user-snapshot'
        : 'fresh';
    } else {
      fs.mkdirSync(dir, { recursive: true });
    }
    const now = new Date().toISOString();
    const record: ProfileRecord = {
      id,
      name: trimmed,
      createdAt: now,
      lastUsedAt: now,
      source,
      userDataDir: dir
    };
    shape.profiles.push(record);
    this.write(shape);
    return record;
  }

  /** Delete a named profile AND rm -rf its directory (disposable copy only —
   * refuses 'default' and any dir outside the registry root). */
  deleteProfile(id: string): boolean {
    if (id === DEFAULT_PROFILE_ID) {
      throw new Error('the implicit default profile cannot be deleted');
    }
    const shape = this.read();
    const idx = shape.profiles.findIndex((p) => p.id === id);
    if (idx === -1) return false;
    const [removed] = shape.profiles.splice(idx, 1);
    this.write(shape);
    const dir = removed.userDataDir;
    // Safety: only ever delete inside our own chrome-profile root.
    const resolved = path.resolve(dir);
    const rootResolved = path.resolve(this.rootDir);
    if (resolved.startsWith(rootResolved + path.sep) || resolved === rootResolved) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
    return true;
  }

  touchProfile(id: string): void {
    const shape = this.read();
    const record = shape.profiles.find((p) => p.id === id);
    if (!record) return;
    record.lastUsedAt = new Date().toISOString();
    this.write(shape);
  }

  /**
   * Resolve a profile id to a user-data-dir for launch.
   *  - 'default' or unknown → null (caller uses today's single-profile path)
   *  - 'user-snapshot' profile's FIRST use: seed its dir from the live
   *    profile, then flip source to 'prior-run' (reuse — no re-copy, no
   *    re-login). Subsequent resolves return the dir as-is.
   */
  resolveProfile(
    id: string,
    seed: (srcDir: string, destDir: string) => boolean = copyProfileSnapshot
  ): { userDataDir: string; record: ProfileRecord } | null {
    if (id === DEFAULT_PROFILE_ID) return null;
    const shape = this.read();
    const record = shape.profiles.find((p) => p.id === id);
    if (!record) return null;
    if (record.source === 'user-snapshot') {
      // First use: seed from the live profile, then reuse forever.
      if (seed(this.snapshotSourceDir, record.userDataDir)) {
        record.source = 'prior-run';
      } else {
        record.source = 'fresh';
        fs.mkdirSync(record.userDataDir, { recursive: true });
      }
      this.write(shape);
    }
    this.touchProfile(id);
    return { userDataDir: record.userDataDir, record };
  }
}
