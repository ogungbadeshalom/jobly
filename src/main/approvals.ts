import initSqlJs, { Database } from 'sql.js';

export interface ApprovalRow {
  id: number;
  job_id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  fit_score: number | null;
  matched_keywords: string;
  created_at: string;
}

/**
 * Approval queue persistence — jobs the user approved for applying.
 * Same sql.js (WASM, zero native modules) pattern as slice #1's ChatStore;
 * flushed to disk after every write. The apply-er (future slice) consumes
 * rows from here.
 */
export class ApprovalStore {
  private db: Database;
  private dbPath: string;

  constructor(_dbPath: string) {
    throw new Error('use ApprovalStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<ApprovalStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(ApprovalStore.prototype) as ApprovalStore;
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
      CREATE TABLE IF NOT EXISTS approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        fit_score INTEGER,
        matched_keywords TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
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

  /** Add a job to the approval queue. Re-approving is a no-op. */
  approve(job: {
    id: string;
    title: string;
    company: string;
    location?: string;
    url: string;
    source: string;
    fit?: { score: number; matchedKeywords: string[] } | null;
  }): void {
    this.db.run(
      `INSERT INTO approvals (job_id, title, company, location, url, source, fit_score, matched_keywords)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO NOTHING`,
      [
        job.id,
        job.title,
        job.company,
        job.location ?? '',
        job.url,
        job.source,
        job.fit ? Math.round(job.fit.score) : null,
        JSON.stringify(job.fit?.matchedKeywords ?? [])
      ]
    );
    this.flush();
  }

  list(): ApprovalRow[] {
    return this.all<ApprovalRow>('SELECT * FROM approvals ORDER BY id DESC');
  }

  has(jobId: string): boolean {
    return this.all<{ id: number }>('SELECT id FROM approvals WHERE job_id = ?', [jobId]).length > 0;
  }

  remove(jobId: string): void {
    this.db.run('DELETE FROM approvals WHERE job_id = ?', [jobId]);
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
