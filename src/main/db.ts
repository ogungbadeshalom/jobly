import initSqlJs, { Database } from 'sql.js';

export interface ConversationRow {
  id: number;
  title: string;
  created_at: string;
  /** Timestamp of the newest message (falls back to created_at) — drives the sidebar's date grouping. */
  updated_at: string;
  /**
   * Snippet of the first user message (truncated to ~120 chars, '…'-suffixed)
   * for the chat-history strip. Empty when the conversation has no user message.
   */
  preview: string;
}

/** Truncate a preview snippet to a single line-ish length. */
function truncatePreview(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? t.slice(0, 120) + '…' : t;
}

export interface MessageRow {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
}

/**
 * SQLite chat persistence via sql.js (WASM, zero native deps — better-sqlite3's
 * native module crashes Electron 33's runtime). The whole db lives in memory
 * and is flushed to `dbPath` after every write, so state survives restarts.
 */
export class ChatStore {
  private db: Database;
  private dbPath: string;
  private nextConvId = 1;
  private nextMsgId = 1;

  constructor(dbPath: string, sqlJsDistPath?: string) {
    this.dbPath = dbPath;
    // synchronous constructor workaround: initSqlJs is async, so callers use
    // the static `create` factory; this ctor is only used via that path.
    throw new Error('use ChatStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<ChatStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(ChatStore.prototype) as ChatStore;
    store.dbPath = dbPath;
    let data: Uint8Array | null = null;
    try {
      const fs = await import('node:fs');
      if (fs.existsSync(dbPath)) {
        data = new Uint8Array(fs.readFileSync(dbPath));
      }
    } catch {
      // fresh db
    }
    store.db = data ? new SQL.Database(data) : new SQL.Database();
    store.migrate();
    return store;
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL DEFAULT 'New chat',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id),
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  private flush(): void {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('node:fs');
    const data = this.db.export();
    fs.mkdirSync(require('node:path').dirname(this.dbPath), { recursive: true });
    fs.writeFileSync(this.dbPath, Buffer.from(data));
  }

  private all<T>(sql: string, params: (string | number)[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const rows: T[] = [];
    while (stmt.step()) rows.push(stmt.getAsObject() as T);
    stmt.free();
    return rows;
  }

  private run(sql: string, params: (string | number)[] = []): number {
    this.db.run(sql, params);
    return this.all<{ id: number }>(
      'SELECT last_insert_rowid() AS id'
    )[0].id;
  }

  listConversations(): ConversationRow[] {
    // updated_at = newest message time (else creation time) so the sidebar can
    // group chats under Today / Yesterday / Last 7 days / … headings.
    // preview = first user message (issue #124 chat-history strip).
    const rows = this.all<Omit<ConversationRow, 'preview'> & { preview: string | null }>(
      `SELECT c.id, c.title, c.created_at,
              COALESCE(MAX(m.created_at), c.created_at) AS updated_at,
              (SELECT m2.content FROM messages m2
               WHERE m2.conversation_id = c.id AND m2.role = 'user'
               ORDER BY m2.id ASC LIMIT 1) AS preview
       FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
       GROUP BY c.id ORDER BY updated_at DESC, c.id DESC`
    );
    return rows.map((r) => ({ ...r, preview: truncatePreview(r.preview ?? '') }));
  }

  createConversation(title?: string): ConversationRow {
    const t = title?.trim() || 'New chat';
    const id = this.run('INSERT INTO conversations (title) VALUES (?)', [t]);
    this.flush();
    return this.getConversation(id)!;
  }

  getConversation(id: number): ConversationRow | undefined {
    return this.all<ConversationRow>(
      `SELECT c.id, c.title, c.created_at,
              COALESCE(MAX(m.created_at), c.created_at) AS updated_at
       FROM conversations c LEFT JOIN messages m ON m.conversation_id = c.id
       WHERE c.id = ? GROUP BY c.id`,
      [id]
    )[0];
  }

  /** Sidebar right-click → Rename: set the conversation title explicitly. */
  renameConversation(id: number, title: string): ConversationRow | undefined {
    const t = title.trim().slice(0, 120) || 'New chat';
    this.db.run('UPDATE conversations SET title = ? WHERE id = ?', [t, id]);
    this.flush();
    return this.getConversation(id);
  }

  loadMessages(conversationId: number): MessageRow[] {
    return this.all<MessageRow>(
      'SELECT id, conversation_id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC',
      [conversationId]
    );
  }

  appendMessage(conversationId: number, role: 'user' | 'assistant', content: string): MessageRow {
    const id = this.run(
      'INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)',
      [conversationId, role, content]
    );
    this.flush();
    return this.loadMessages(conversationId).find((m) => m.id === id)!;
  }

  /** Delete a conversation and all of its messages (right-click → Delete chat). */
  deleteConversation(id: number): void {
    this.db.run('DELETE FROM messages WHERE conversation_id = ?', [id]);
    this.db.run('DELETE FROM conversations WHERE id = ?', [id]);
    this.flush();
  }

  /**
   * Issue #264 complete reset: drop every conversation and message. Schema
   * stays intact — the store remains usable (new conversations work).
   */
  clearAll(): void {
    this.db.run('DELETE FROM messages');
    this.db.run('DELETE FROM conversations');
    this.flush();
  }

  /** Set the conversation title from its first user message if still default. */
  maybeAutoTitle(conversationId: number, firstUserMessage: string): void {
    const conv = this.getConversation(conversationId);
    if (!conv || conv.title !== 'New chat') return;
    const title = firstUserMessage.trim().slice(0, 60) || 'New chat';
    this.db.run('UPDATE conversations SET title = ? WHERE id = ?', [title, conversationId]);
    this.flush();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
