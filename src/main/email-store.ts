import initSqlJs, { Database } from 'sql.js';
import type { EmailCategory } from './email-classify';

/**
 * Email feed store (issue #114): one SQLite db (sql.js, same pattern as
 * SettingsStore) holding classified inbox messages per IMAP account, plus a
 * per-account last-seen UID watermark for incremental polling.
 */

export interface EmailRow {
  id: number;
  accountId: string;
  uid: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  category: EmailCategory;
  seen: number;
}

export interface EmailUpsert {
  accountId: string;
  uid: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  category: EmailCategory;
}

export class EmailStore {
  private db: Database;
  private dbPath: string;

  constructor(_dbPath: string) {
    throw new Error('use EmailStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<EmailStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(EmailStore.prototype) as EmailStore;
    store.dbPath = dbPath;
    let data: Uint8Array | null = null;
    try {
      const fs = await import('node:fs');
      if (fs.existsSync(dbPath)) data = new Uint8Array(fs.readFileSync(dbPath));
    } catch {
      // fresh db
    }
    store.db = data ? new SQL.Database(data) : new SQL.Database();
    store.db.run(`
      CREATE TABLE IF NOT EXISTS email_feed (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        uid INTEGER NOT NULL,
        from_addr TEXT NOT NULL DEFAULT '',
        subject TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL DEFAULT '',
        snippet TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'other',
        seen INTEGER NOT NULL DEFAULT 0,
        UNIQUE(account_id, uid)
      );
    `);
    return store;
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

  upsertMessage(msg: EmailUpsert): void {
    this.db.run(
      `INSERT INTO email_feed (account_id, uid, from_addr, subject, date, snippet, category)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, uid) DO UPDATE SET
         from_addr = excluded.from_addr,
         subject = excluded.subject,
         date = excluded.date,
         snippet = excluded.snippet,
         category = excluded.category`,
      [msg.accountId, msg.uid, msg.from, msg.subject, msg.date, msg.snippet, msg.category]
    );
    this.flush();
  }

  listMessages(accountId: string): EmailRow[] {
    return this.all<EmailRow>(
      'SELECT id, account_id AS accountId, uid, from_addr AS "from", subject, date, snippet, category, seen ' +
        'FROM email_feed WHERE account_id = ? ORDER BY date DESC, uid DESC',
      [accountId]
    );
  }

  unreadCount(accountId: string): number {
    return this.all<{ n: number }>(
      'SELECT COUNT(*) AS n FROM email_feed WHERE account_id = ? AND seen = 0',
      [accountId]
    )[0].n;
  }

  markSeen(id: number): void {
    this.db.run('UPDATE email_feed SET seen = 1 WHERE id = ?', [id]);
    this.flush();
  }

  lastSeenUid(accountId: string): number {
    return (
      this.all<{ m: number | null }>(
        'SELECT MAX(uid) AS m FROM email_feed WHERE account_id = ?',
        [accountId]
      )[0].m ?? 0
    );
  }

  removeAccount(accountId: string): void {
    this.db.run('DELETE FROM email_feed WHERE account_id = ?', [accountId]);
    this.flush();
  }

  /** Issue #264 complete reset: drop every feed row and reset the UID watermark. */
  clearAll(): void {
    this.db.run('DELETE FROM email_feed');
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
