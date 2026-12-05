import initSqlJs, { Database } from 'sql.js';
import { ResumeProfile } from './resume-parse';

/**
 * Local profile store on top of the slice #1 sql.js (WASM) pattern.
 * Everything stays on-device in userData; nothing syncs anywhere.
 */
export class ResumeStore {
  private db: Database;
  private dbPath: string;

  constructor(dbPath: string) {
    throw new Error('use ResumeStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<ResumeStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(ResumeStore.prototype) as ResumeStore;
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
      CREATE TABLE IF NOT EXISTS resume_profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        title TEXT NOT NULL DEFAULT '',
        skills TEXT NOT NULL DEFAULT '[]',
        summary TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '',
        file_name TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    // v2 QA defect 4: persist contact fields so name/email/phone survive
    // without re-running extraction at apply time (older dbs get the columns).
    const cols = this.all<{ name: string }>('PRAGMA table_info(resume_profile)').map((c) => c.name);
    if (!cols.includes('contact_name')) this.db.run('ALTER TABLE resume_profile ADD COLUMN contact_name TEXT NOT NULL DEFAULT \'\'');
    if (!cols.includes('contact_email')) this.db.run('ALTER TABLE resume_profile ADD COLUMN contact_email TEXT NOT NULL DEFAULT \'\'');
    if (!cols.includes('contact_phone')) this.db.run('ALTER TABLE resume_profile ADD COLUMN contact_phone TEXT NOT NULL DEFAULT \'\'');
  }

  private all<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    stmt.free();
    return rows;
  }

  private flush(): void {
    const fs = require('node:fs');
    const data = this.db.export();
    fs.mkdirSync(require('node:path').dirname(this.dbPath), { recursive: true });
    fs.writeFileSync(this.dbPath, Buffer.from(data));
  }

  /**
   * The single stored profile, or null if no resume has been uploaded.
   * Contact fields (name/email/phone) come back too when they were persisted
   * via updateContacts (v2 QA defect 4).
   */
  get(): (ResumeProfile & { fileName: string; updatedAt: string; name?: string; email?: string; phone?: string }) | null {
    const stmt = this.db.prepare(
      'SELECT title, skills, summary, text, file_name, updated_at, contact_name, contact_email, contact_phone FROM resume_profile WHERE id = 1'
    );
    let row: Record<string, unknown> | null = null;
    if (stmt.step()) row = stmt.getAsObject();
    stmt.free();
    if (!row) return null;
    let skills: unknown = [];
    try {
      skills = JSON.parse(String(row.skills ?? '[]'));
    } catch {
      skills = [];
    }
    return {
      title: String(row.title ?? ''),
      skills: Array.isArray(skills) ? skills.map(String) : [],
      summary: String(row.summary ?? ''),
      text: String(row.text ?? ''),
      fileName: String(row.file_name ?? ''),
      updatedAt: String(row.updated_at ?? ''),
      name: String(row.contact_name ?? '') || undefined,
      email: String(row.contact_email ?? '') || undefined,
      phone: String(row.contact_phone ?? '') || undefined
    };
  }

  /** Upsert the single profile. Returns the stored row. */
  save(profile: ResumeProfile, fileName = ''): ResumeProfile & { fileName: string; updatedAt: string; name?: string; email?: string; phone?: string } {
    // v2 QA defect 4: derive contacts from the text at save time so the stored
    // profile carries them (no re-extraction needed at apply time).
    this.db.run('DELETE FROM resume_profile');
    this.db.run(
      `INSERT INTO resume_profile (id, title, skills, summary, text, file_name, contact_name, contact_email, contact_phone, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
      [
        profile.title,
        JSON.stringify(profile.skills),
        profile.summary,
        profile.text,
        fileName,
        profile.name ?? '',
        profile.email ?? '',
        profile.phone ?? ''
      ]
    );
    this.flush();
    return this.get()!;
  }

  /**
   * v2 QA defect 4: persist just the contact fields derived from the stored
   * text (used when an older stored profile has empty contacts).
   */
  updateContacts(contacts: { name?: string; email?: string; phone?: string }): void {
    if (!this.get()) return;
    this.db.run(
      "UPDATE resume_profile SET contact_name = ?, contact_email = ?, contact_phone = ?, updated_at = datetime('now') WHERE id = 1",
      [contacts.name ?? '', contacts.email ?? '', contacts.phone ?? '']
    );
    this.flush();
  }

  clear(): void {
    this.db.run('DELETE FROM resume_profile');
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
