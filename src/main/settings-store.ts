import initSqlJs, { Database } from 'sql.js';
import { containsMaskedPhone } from './privacy-guard';
import { normalizeQuestion } from './learned-answers';
import { normalizeAutonomyMode, type AutonomyMode } from './autonomy';

/**
 * Settings store (v2 item 1): profile, answers library, email access config,
 * onboarding state, and preferences — one SQLite db matching the ChatStore /
 * LearnedAnswerStore patterns (sql.js, flush-to-disk on every write).
 *
 * Precedence rule (user decision): answers saved in Settings WIN over answers
 * learned in chat with the same normalized question — mergeAnswers().
 */

export interface ProfileFields {
  name?: string;
  email?: string;
  phone?: string;
  location?: string;
}

export interface ProfileRow extends Required<ProfileFields> {
  onboardingComplete: boolean;
}

export interface SettingsAnswerRow {
  id: number;
  question: string;
  normalized: string;
  answer: string;
  created_at: string;
}

/**
 * C.Q ("Commonly Asked Questions") pair: user-entered question→answer for
 * fields the AI cannot infer (e.g. "U.S. Standard Demographic Questions").
 * Distinct from the answers library: C.Q pairs are matched by the field
 * matcher against form question text; answers-library rows are the general
 * fallback. Precedence: profile fields > C.Q > chat-learned answers.
 */
export interface CqPairRow {
  id: number;
  question: string;
  normalized: string;
  answer: string;
  created_at: string;
}

export interface EmailConfig {
  host: string;
  port: number;
  user: string;
  password: string;
}

export type OnboardingStatus = 'not_started' | 'completed' | 'skipped';

/** Result of the applications gate (user decision: skipped onboarding blocks). */
export interface ApplicationGate {
  allowed: boolean;
  /** Which requirement(s) are missing: 'profile' and/or 'email'. */
  reasons: Array<'profile' | 'email'>;
}

export function applicationGate(state: {
  hasProfile: boolean;
  hasEmail: boolean;
}): ApplicationGate {
  const reasons: Array<'profile' | 'email'> = [];
  if (!state.hasProfile) reasons.push('profile');
  if (!state.hasEmail) reasons.push('email');
  return { allowed: reasons.length === 0, reasons };
}

/**
 * Settings-wins merge: settings answers override learned answers whose
 * normalized question matches; learned answers without a settings counterpart
 * pass through unchanged.
 */
export function mergeAnswers(
  settingsAnswers: Array<{ question: string; normalized: string; answer: string }>,
  learnedAnswers: Array<{ question: string; normalized: string; answer: string }>
): Array<{ question: string; normalized: string; answer: string }> {
  const byNormalized = new Map<string, (typeof settingsAnswers)[number]>();
  for (const a of settingsAnswers) byNormalized.set(a.normalized, a);
  const merged: Array<{ question: string; normalized: string; answer: string }> = [];
  for (const learned of learnedAnswers) {
    const fromSettings = byNormalized.get(learned.normalized);
    if (fromSettings) {
      merged.push(fromSettings);
      byNormalized.delete(learned.normalized);
    } else {
      merged.push(learned);
    }
  }
  // Remaining settings-only answers (no learned counterpart) come last.
  for (const a of byNormalized.values()) merged.push(a);
  return merged;
}

export class SettingsStore {
  private db: Database;
  private dbPath: string;

  constructor(_dbPath: string) {
    throw new Error('use SettingsStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<SettingsStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(SettingsStore.prototype) as SettingsStore;
    store.dbPath = dbPath;
    let data: Uint8Array | null = null;
    try {
      const fs = await import('node:fs');
      if (fs.existsSync(dbPath)) data = new Uint8Array(fs.readFileSync(dbPath));
    } catch {
      // fresh db
    }
    store.db = data ? new SQL.Database(data) : new SQL.Database();
    store.migrate();
    return store;
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS settings_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS settings_answers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question TEXT NOT NULL,
        normalized TEXT NOT NULL UNIQUE,
        answer TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS settings_email (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        host TEXT NOT NULL,
        port INTEGER NOT NULL,
        user TEXT NOT NULL,
        password TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings_cq (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question TEXT NOT NULL,
        normalized TEXT NOT NULL UNIQUE,
        answer TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS settings_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // Fresh installs: seed the single-row tables.
    this.db.run('INSERT OR IGNORE INTO settings_profile (id) VALUES (1)');
    // Issue #128 (H1) migration: scrub any plaintext IMAP password left by a
    // pre-#128 build. The safeStorage-encrypted copy is already in
    // EmailCredentialStore, so the plaintext row is dropped, not re-encrypted.
    this.db.run('UPDATE settings_email SET password = ? WHERE password <> ? AND password IS NOT NULL', ['', '']);
    // Issue #169/#159 (CRITICAL) migration: a pre-fix build could store a
    // MASKED phone ('+155****4567') into settings_profile.phone — every
    // application then carried a dead number. The mask is unrecoverable
    // (middle digits gone), so the value is cleared for re-entry.
    const stored = this.getProfile();
    if (containsMaskedPhone(stored.phone ?? '')) {
      this.db.run('UPDATE settings_profile SET phone = ? WHERE id = 1', ['']);
    }
  }

  private flush(): void {
    const fs = require('node:fs');
    const data = this.db.export();
    fs.mkdirSync(require('node:path').dirname(this.dbPath), { recursive: true });
    fs.writeFileSync(this.dbPath, Buffer.from(data));
  }

  private all<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    stmt.free();
    return rows;
  }

  private kvGet(key: string): string | null {
    const row = this.all<{ value: string }>(
      'SELECT value FROM settings_kv WHERE key = ?',
      [key]
    )[0];
    return row ? row.value : null;
  }

  private kvSet(key: string, value: string): void {
    this.db.run(
      'INSERT INTO settings_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value]
    );
    this.flush();
  }

  // ── Profile ───────────────────────────────────────────────────────────

  getProfile(): ProfileFields {
    const row = this.all<ProfileFields>(
      'SELECT name, email, phone, location FROM settings_profile WHERE id = 1'
    )[0];
    return row ?? { name: '', email: '', phone: '', location: '' };
  }

  /** Merge-set: only the provided fields change; others keep their value.
   * Issue #169/#159: a MASKED phone value is never written — the display
   * mask must be presentation-only. A masked incoming value is dropped
   * (the previous stored value survives). */
  setProfile(fields: ProfileFields): ProfileFields {
    const current = this.getProfile();
    const next = { ...current, ...fields };
    if (containsMaskedPhone(next.phone ?? '')) {
      next.phone = current.phone && !containsMaskedPhone(current.phone) ? current.phone : '';
    }
    this.db.run(
      `UPDATE settings_profile SET name = ?, email = ?, phone = ?, location = ? WHERE id = 1`,
      [next.name ?? '', next.email ?? '', next.phone ?? '', next.location ?? '']
    );
    this.flush();
    return next;
  }

  /** Applications require name + email (user decision: NEVER guess). */
  hasProfileRequirements(): boolean {
    const p = this.getProfile();
    return (p.name ?? '').trim().length > 0 && (p.email ?? '').trim().length > 0;
  }

  // ── Answers library ───────────────────────────────────────────────────

  saveAnswer(question: string, answer: string): SettingsAnswerRow {
    const normalized = normalizeQuestion(question);
    this.db.run(
      `INSERT INTO settings_answers (question, normalized, answer) VALUES (?, ?, ?)
       ON CONFLICT(normalized) DO UPDATE SET answer = excluded.answer, question = excluded.question`,
      [question, normalized, answer]
    );
    this.flush();
    return this.listAnswers().find((r) => r.normalized === normalized)!;
  }

  listAnswers(): SettingsAnswerRow[] {
    return this.all<SettingsAnswerRow>('SELECT * FROM settings_answers ORDER BY id ASC');
  }

  deleteAnswer(id: number): void {
    this.db.run('DELETE FROM settings_answers WHERE id = ?', [id]);
    this.flush();
  }

  /**
   * Lookup with settings-wins semantics: settings answer first, then the
   * learned answer (via lookupBest fuzzy matching).
   */
  lookupAnswer(question: string, learnedLookup: (q: string) => string | null): string | null {
    const normalized = normalizeQuestion(question);
    const settingsRow = this.listAnswers().find((r) => r.normalized === normalized);
    if (settingsRow) return settingsRow.answer;
    return learnedLookup(question);
  }

  // ── C.Q (Commonly Asked Questions) ────────────────────────────────────

  /** Save (or update) a C.Q pair. Blank questions/answers are ignored. */
  saveCqPair(question: string, answer: string): CqPairRow {
    const q = String(question ?? '').trim();
    const a = String(answer ?? '').trim();
    if (!q || !a) {
      throw new Error('C.Q question and answer are required');
    }
    const normalized = normalizeQuestion(q);
    this.db.run(
      `INSERT INTO settings_cq (question, normalized, answer) VALUES (?, ?, ?)
       ON CONFLICT(normalized) DO UPDATE SET answer = excluded.answer, question = excluded.question`,
      [q, normalized, a]
    );
    this.flush();
    return this.listCqPairs().find((r) => r.normalized === normalized)!;
  }

  listCqPairs(): CqPairRow[] {
    return this.all<CqPairRow>('SELECT * FROM settings_cq ORDER BY id ASC');
  }

  deleteCqPair(id: number): void {
    this.db.run('DELETE FROM settings_cq WHERE id = ?', [id]);
    this.flush();
  }

  /** Normalized-question lookup over the C.Q pairs. Null when absent. */
  lookupCqAnswer(question: string): string | null {
    const normalized = normalizeQuestion(question);
    const row = this.listCqPairs().find((r) => r.normalized === normalized);
    return row ? row.answer : null;
  }

  // ── Email access (IMAP) ───────────────────────────────────────────────
  // Issue #128 (H1): the IMAP password must never be written to SQLite.
  // The only at-rest copy lives in EmailCredentialStore (safeStorage-
  // encrypted). settings_email keeps connection metadata only.
  setEmailConfig(config: EmailConfig): void {
    this.db.run(
      'INSERT INTO settings_email (id, host, port, user, password) VALUES (1, ?, ?, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET host = excluded.host, port = excluded.port, user = excluded.user, password = excluded.password',
      [config.host, config.port, config.user, '']
    );
    this.flush();
  }

  /** Test/audit hook: the raw settings_email row as it exists in SQLite. */
  rawEmailRow(): EmailConfig | null {
    return this.getEmailConfig();
  }

  getEmailConfig(): EmailConfig | null {
    const row = this.all<EmailConfig>('SELECT host, port, user, password FROM settings_email WHERE id = 1')[0];
    return row ?? null;
  }

  /** Applications require email access configured (same gate as profile). */
  emailConfigured(): boolean {
    const c = this.getEmailConfig();
    // Password presence is not tracked in SQLite anymore (H1): the encrypted
    // copy lives in EmailCredentialStore, so host/user/port gate here.
    return !!c && c.host.trim() !== '' && c.user.trim() !== '' && c.port > 0;
  }

  clearEmailConfig(): void {
    this.db.run('DELETE FROM settings_email WHERE id = 1');
    this.flush();
  }

  // ── Onboarding state ──────────────────────────────────────────────────

  getOnboardingStatus(): OnboardingStatus {
    const v = this.kvGet('onboarding_status');
    return v === 'completed' || v === 'skipped' ? v : 'not_started';
  }

  setOnboardingStatus(status: OnboardingStatus): void {
    this.kvSet('onboarding_status', status);
  }

  /** Seeded answers from onboarding common questions land in the library. */
  seedOnboardingAnswers(answers: Array<{ question: string; answer: string }>): void {
    for (const a of answers) {
      if (a.question.trim() && a.answer.trim()) this.saveAnswer(a.question, a.answer);
    }
  }

  // ── Preferences ───────────────────────────────────────────────────────

  setPreference(key: string, value: unknown): void {
    this.kvSet(`pref_${key}`, JSON.stringify(value ?? null));
  }

  getPreference<T = unknown>(key: string): T | null {
    const v = this.kvGet(`pref_${key}`);
    if (v === null) return null;
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }

  getAutonomyMode(): AutonomyMode {
    return normalizeAutonomyMode(this.getPreference('autonomyMode'));
  }

  setAutonomyMode(mode: AutonomyMode): void {
    this.setPreference('autonomyMode', mode);
  }

  /**
   * C-Hybrid Q4: "Review before submitting" — default FALSE (auto-submit
   * on). When ON, each job pauses at the review gate as today; when OFF,
   * only the strengthened gate (unanswered required / forbidden ASK_USER)
   * still pauses.
   */
  getReviewBeforeSubmit(): boolean {
    return this.getPreference<boolean>('reviewBeforeSubmit') === true;
  }

  setReviewBeforeSubmit(value: boolean): void {
    this.setPreference('reviewBeforeSubmit', value);
  }

  /** Preferences tab "data reset": wipe everything this store owns. */
  resetAll(): void {
    this.db.run(
      'DELETE FROM settings_answers; DELETE FROM settings_cq; DELETE FROM settings_email; DELETE FROM settings_kv; ' +
        "UPDATE settings_profile SET name = '', email = '', phone = '', location = '' WHERE id = 1"
    );
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
