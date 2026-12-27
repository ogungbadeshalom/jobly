import initSqlJs, { Database } from 'sql.js';
import { assertHttpUrl } from '../jobpond/client.js';

/**
 * security-2 (issue #25): the approval payload crosses the IPC boundary from
 * the renderer — the less-trusted side. Validate required string fields, an
 * http(s) url, and persist only known fields (extra/smuggled fields are
 * dropped, not trusted).
 *
 * Issue #282 D2: accepts BOTH payload shapes —
 *   - the renderer's raw shape  { ..., fit: { score, matchedKeywords } }
 *   - the already-flattened shape { ..., fitScore, matchedKeywords } produced
 *     by this function itself (index.ts validates once at the IPC gate and
 *     hands the result to ApprovalStore.approve, which validates again — the
 *     second pass used to read only j.fit and drop the score to null, which
 *     is the exact QA observation: fit_score null in approvals.db despite
 *     fit:{score:77} in the payload).
 */
export function validateApprovalJob(job: unknown): {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  fitScore: number | null;
  /**
   * Issue #423: the server's cross-encoder fit (0-1, null when unscored),
   * accepted in both payload shapes (ce_fit_score raw / ceFitScore
   * flattened). FALLBACK ranking hint only — never a substitute for the
   * local fit score.
   */
  ceFitScore: number | null;
  matchedKeywords: string[];
  /** r42 resume tailoring: the job description (the tailoring input). */
  description: string;
} {
  if (!job || typeof job !== 'object') {
    throw new Error('jobs:approve: payload must be an object');
  }
  const j = job as Record<string, unknown>;
  // Issue #259: `source` is informational — it is never used for URL loading —
  // so a missing/null/empty source falls back to "unknown" instead of
  // rejecting. Security-relevant fields (id, title, company, url) stay
  // strictly required and the http(s)-only URL check is unchanged.
  for (const field of ['id', 'title', 'company', 'url'] as const) {
    if (typeof j[field] !== 'string' || (j[field] as string).length === 0) {
      throw new Error(`jobs:approve: missing or non-string field "${field}"`);
    }
  }
  assertHttpUrl(j.url as string);
  // Fit data: the raw nested shape wins when present; else the flattened
  // shape (already-validated payload) is honored. Neither → null/[].
  const fit =
    j.fit && typeof j.fit === 'object'
      ? (j.fit as { score?: unknown; matchedKeywords?: unknown })
      : null;
  const rawScore = fit && typeof fit.score === 'number' ? fit.score : j.fitScore;
  const rawKeywords = fit
    ? fit.matchedKeywords
    : (j.matchedKeywords as unknown);
  // Issue #423: server cross-encoder fit — same dual-shape handling as
  // fitScore (raw ce_fit_score / flattened ceFitScore). Carried through at
  // its native 0-1 scale (never rescaled or rounded): it is a fallback
  // ordering hint, kept strictly separate from the 0-100 local fit.
  const rawCe = typeof j.ceFitScore === 'number' ? j.ceFitScore : j.ce_fit_score;
  return {
    // r42 resume tailoring: the description rides the approval (the
    // tailoring input downstream); missing/non-string → ''.
    description: typeof j.description === 'string' ? j.description : '',
    id: j.id as string,
    title: j.title as string,
    company: j.company as string,
    location: typeof j.location === 'string' ? j.location : '',
    url: j.url as string,
    source:
      typeof j.source === 'string' && (j.source as string).length > 0
        ? (j.source as string)
        : 'unknown',
    fitScore: typeof rawScore === 'number' && Number.isFinite(rawScore) ? Math.round(rawScore) : null,
    ceFitScore:
      typeof rawCe === 'number' && Number.isFinite(rawCe) ? rawCe : null,
    matchedKeywords:
      Array.isArray(rawKeywords)
        ? rawKeywords.filter((k): k is string => typeof k === 'string')
        : []
  };
}

export interface ApprovalRow {
  id: number;
  job_id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  source: string;
  fit_score: number | null;
  /** Issue #423: server cross-encoder fit (0-1), null when unscored. */
  ce_fit_score: number | null;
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
        ce_fit_score INTEGER,
        matched_keywords TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    this.ensureCeFitScoreColumn();
    this.ensureDescriptionColumn();
  }

  /**
   * Issue #423: dbs created before the ce_fit_score fallback carry no such
   * column. SQLite can ADD COLUMN — simple in-place add, no-op when present.
   */
  private ensureCeFitScoreColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('approvals')");
    if (cols.length === 0 || cols.some((c) => c.name === 'ce_fit_score')) return;
    this.db.run('ALTER TABLE approvals ADD COLUMN ce_fit_score INTEGER');
  }

  /** r42 resume tailoring: the job description rides the approval (the
   * tailoring input downstream). ADD COLUMN — no-op when present. */
  private ensureDescriptionColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('approvals')");
    if (cols.length === 0 || cols.some((c) => c.name === 'description')) return;
    this.db.run("ALTER TABLE approvals ADD COLUMN description TEXT NOT NULL DEFAULT ''");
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
    /** r42 resume tailoring: the job description (the tailoring input). */
    description?: string;
  }): void {
    const safe = validateApprovalJob(job);
    this.db.run(
      `INSERT INTO approvals (job_id, title, company, location, url, source, fit_score, ce_fit_score, matched_keywords, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO NOTHING`,
      [
        safe.id,
        safe.title,
        safe.company,
        safe.location,
        safe.url,
        safe.source,
        safe.fitScore,
        safe.ceFitScore,
        JSON.stringify(safe.matchedKeywords),
        safe.description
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

  /** Issue #264 complete reset: drop every approval. */
  clearAll(): void {
    this.db.run('DELETE FROM approvals');
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
