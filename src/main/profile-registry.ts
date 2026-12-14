// Issue #153 Phase 1 — named Chrome profile registry.
//
// Local-first store: <chrome-profile-root>/profiles.json holds the profile
// records; each named profile owns <chrome-profile-root>/<id>/. Profile dirs
// are DISPOSABLE snapshots — the user's live Chrome profile is never read for
// anything except the one-time seed copy (copyProfileSnapshot) and is never
// written to or deleted.
//
// Registry concept ported from kaitranntt/chrome-profile (MIT) and profile
// metadata shape from matyaskovecses/ProfilePilot (MIT); implementation is
// original to Jobly. No new runtime dependencies (fs + JSON only).
//
// Backward compatibility: the implicit 'default' profile never appears in
// profiles.json — resolving it returns the legacy single-profile directory,
// which is exactly today's snapshot-per-run behavior.

import fs from 'node:fs';
import path from 'node:path';
import { copyProfileSnapshot } from './apply-agent';

/** The implicit profile id that preserves pre-#153 behavior. */
export const DEFAULT_PROFILE_ID = 'default';

export type ProfileSource = 'user-snapshot' | 'fresh' | 'prior-run';

export interface ProfileRecord {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number;
  /** 'user-snapshot': seeded once from the user's default; 'prior-run': reuse
   * without re-copy; 'fresh': created empty. */
  source: ProfileSource;
  userDataDir: string;
}

interface ProfilesFile {
  profiles: ProfileRecord[];
}

/** Fresh EMPTY each call — a shared singleton array would leak records
 * across instances/tests (every read() miss would hand out the same array,
 * and the next createProfile would push into it). */
const emptyFile = (): ProfilesFile => ({ profiles: [] });

export class ProfileRegistry {
  private readonly root: string;
  private readonly file: string;

  /**
   * @param root the agent's chrome-profile root dir (per-user data dir).
   * Named profiles live at <root>/<id>/; the legacy default snapshot dir is
   * <root>/chrome-profile (matching today's layout), NOT <root>/default.
   */
  constructor(root: string) {
    this.root = root;
    this.file = path.join(root, 'profiles.json');
  }

  listProfiles(): ProfileRecord[] {
    return this.read().profiles;
  }

  getProfile(id: string): ProfileRecord | null {
    return this.read().profiles.find((p) => p.id === id) ?? null;
  }

  createProfile(
    name: string,
    opts: { seedFromUserProfile?: string } = {}
  ): ProfileRecord {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) throw new Error('profile name is required');
    const data = this.read();
    if (data.profiles.some((p) => p.name.toLowerCase() === trimmed.toLowerCase())) {
      throw new Error(`profile "${trimmed}" already exists`);
    }
    const id = newId();
    const userDataDir = path.join(this.root, id);
    const record: ProfileRecord = {
      id,
      name: trimmed,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
      source: opts.seedFromUserProfile ? 'user-snapshot' : 'fresh',
      userDataDir
    };
    if (opts.seedFromUserProfile) {
      // One-time seed copy. If the snapshot fails (source missing/locked) the
      // profile still exists as an empty dir — the agent will simply see a
      // fresh browser, never a crash.
      copyProfileSnapshot(opts.seedFromUserProfile, userDataDir);
    } else {
      fs.mkdirSync(userDataDir, { recursive: true });
    }
    data.profiles.push(record);
    this.write(data);
    return record;
  }

  /** Bump lastUsedAt (call at launch time). No-op for unknown ids. */
  touchProfile(id: string): void {
    const data = this.read();
    const p = data.profiles.find((x) => x.id === id);
    if (!p) return;
    p.lastUsedAt = Date.now();
    if (p.source === 'user-snapshot') {
      // Seeded profile got used — its snapshot is now the living state.
      p.source = 'prior-run';
    }
    this.write(data);
  }

  /**
   * Delete a named profile: removes its record AND its own directory.
   * Refuses to touch anything outside the registry root (the live Chrome
   * profile can never be a registry profile dir).
   */
  deleteProfile(id: string): void {
    const data = this.read();
    const p = data.profiles.find((x) => x.id === id);
    if (!p) throw new Error(`unknown profile "${id}"`);
    const resolved = path.resolve(p.userDataDir);
    const rootResolved = path.resolve(this.root);
    if (!resolved.startsWith(rootResolved + path.sep)) {
      throw new Error(`refusing to delete ${resolved} — outside the registry root`);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
    data.profiles = data.profiles.filter((x) => x.id !== id);
    this.write(data);
  }

  /**
   * Resolve a profile id to its user-data-dir. For the implicit default this
   * is the legacy dir (today's behavior, no record stored). For named
   * profiles it seeds ONCE (user-snapshot) then reuses (prior-run).
   */
  resolveProfile(id: string): string {
    if (id === DEFAULT_PROFILE_ID) {
      // Backward compat: legacy single-profile dir next to the registry file.
      return path.join(this.root, 'chrome-profile');
    }
    const p = this.getProfile(id);
    if (!p) throw new Error(`unknown profile "${id}"`);
    const data = this.read();
    const record = data.profiles.find((x) => x.id === id)!;
    // First use flips ANY seeded/new source to 'prior-run': from here on the
    // dir is reused as-is (logins persist) — a user-snapshot never re-copies
    // over its own accumulated session state.
    record.source = 'prior-run';
    record.lastUsedAt = Date.now();
    this.write(data);
    fs.mkdirSync(record.userDataDir, { recursive: true });
    return record.userDataDir;
  }

  private read(): ProfilesFile {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw) as ProfilesFile;
      if (!parsed || !Array.isArray(parsed.profiles)) return emptyFile();
      return parsed;
    } catch {
      return emptyFile(); // missing or corrupt — self-heal
    }
  }

  private write(data: ProfilesFile): void {
    fs.mkdirSync(this.root, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(data, null, 2));
  }
}

function newId(): string {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
