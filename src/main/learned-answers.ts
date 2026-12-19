import initSqlJs, { Database } from 'sql.js';

/**
 * Learning loop v1 (issue #17 scope item 4): questions the user answered once
 * are stored normalized; future forms with the same (or lightly-differing)
 * question text reuse the answer silently.
 */

/** Lowercase, trim, collapse whitespace, strip punctuation and a trailing '?'. */
export function normalizeQuestion(q: string): string {
  return q
    .toLowerCase()
    // dots inside words/acronyms (Node.js, U.S.) vanish rather than splitting
    .replace(/\./g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fuzzy lookup threshold (issue #33): minimum Jaccard token-overlap
 * similarity for a learned answer to be reused on a non-exact question.
 * Boring token overlap, not embeddings.
 */
export const SIMILARITY_THRESHOLD = 0.6;

export interface LearnedAnswerRow {
  id: number;
  question: string;
  normalized: string;
  answer: string;
  created_at: string;
}

export class LearnedAnswerStore {
  private db: Database;
  private dbPath: string;

  constructor(_dbPath: string) {
    throw new Error('use LearnedAnswerStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<LearnedAnswerStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(LearnedAnswerStore.prototype) as LearnedAnswerStore;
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
      CREATE TABLE IF NOT EXISTS learned_answers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question TEXT NOT NULL,
        normalized TEXT NOT NULL UNIQUE,
        answer TEXT NOT NULL,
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

  /** Store (or update) the answer for a question, normalized. */
  save(question: string, answer: string): LearnedAnswerRow {
    const normalized = normalizeQuestion(question);
    this.db.run(
      `INSERT INTO learned_answers (question, normalized, answer) VALUES (?, ?, ?)
       ON CONFLICT(normalized) DO UPDATE SET answer = excluded.answer, question = excluded.question`,
      [question, normalized, answer]
    );
    this.flush();
    return this.list().find((r) => r.normalized === normalized)!;
  }

  /** Exact/normalized lookup. Returns the answer or null. */
  lookup(question: string): string | null {
    const normalized = normalizeQuestion(question);
    const row = this.all<{ answer: string }>(
      'SELECT answer FROM learned_answers WHERE normalized = ?',
      [normalized]
    )[0];
    return row ? row.answer : null;
  }

  /**
   * Best-effort lookup (issue #33 features-7): exact/normalized match first,
   * else the highest token-overlap (Jaccard) question above
   * SIMILARITY_THRESHOLD. Returns the answer or null.
   */
  lookupBest(question: string): string | null {
    const exact = this.lookup(question);
    if (exact !== null) return exact;
    const tokens = new Set(normalizeQuestion(question).split(' ').filter(Boolean));
    if (tokens.size === 0) return null;
    let best: string | null = null;
    let bestScore = 0;
    for (const row of this.list()) {
      const rowTokens = new Set(row.normalized.split(' ').filter(Boolean));
      if (rowTokens.size === 0) continue;
      let intersection = 0;
      for (const t of tokens) if (rowTokens.has(t)) intersection++;
      const union = tokens.size + rowTokens.size - intersection;
      const score = intersection / union;
      if (score > bestScore) {
        bestScore = score;
        best = row.answer;
      }
    }
    return bestScore >= SIMILARITY_THRESHOLD ? best : null;
  }

  list(): LearnedAnswerRow[] {
    return this.all<LearnedAnswerRow>('SELECT * FROM learned_answers ORDER BY id ASC');
  }

  /** Delete a learned answer by id (issue #33 features-10). */
  delete(id: number): void {
    this.db.run('DELETE FROM learned_answers WHERE id = ?', [id]);
    this.flush();
  }

  /** Issue #264 complete reset: drop every learned answer. */
  clearAll(): void {
    this.db.run('DELETE FROM learned_answers');
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
