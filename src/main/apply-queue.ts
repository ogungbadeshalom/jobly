import initSqlJs, { Database } from 'sql.js';

/** States of an application in the apply queue (issue #17 scope item 6). */
export type QueueState =
  | 'queued'
  | 'filling'
  | 'awaiting-review'
  | 'submitted'
  | 'interview'
  | 'failed'
  | 'cancelled'
  | 'paused';

export const QUEUE_STATES: QueueState[] = [
  'queued',
  'filling',
  'awaiting-review',
  'submitted',
  'interview',
  'failed',
  'cancelled',
  'paused'
];

/**
 * Allowed transitions. `submitted` only ever happens from `awaiting-review` —
 * the core safety property: nothing is submitted without user review.
 * `cancelled` (issue #32, ux-1) is the "don't apply" path: the user saw the
 * filled form and changed their mind. It is a stop state distinct from
 * `failed` — no error semantics, no auto-retry, no retry button — and it
 * never touches the page (only awaiting-review -> submitted does).
 * `failed -> queued` is the retry path (user hits Retry on a failed item);
 * `submitted` and `cancelled` are terminal.
 * Issue #154: `submitted -> interview` — the IMAP interview scan flips a
 * submitted row when a high-confidence interview email matches the job's
 * domain. Only `submitted` can become `interview` (no overreach into
 * queued/filling rows) and `interview` is terminal.
 */
const TRANSITIONS: Record<QueueState, QueueState[]> = {
  queued: ['filling', 'failed', 'paused'],
  // v12 D3: `cancelled` from filling — a hung fill (auth wall, dead page) must
  // be cancellable by the user. The agent's apply loop checks for the cancel
  // at its safe points and never reaches the form submit afterwards.
  filling: ['awaiting-review', 'failed', 'cancelled'],
  'awaiting-review': ['submitted', 'failed', 'cancelled'],
  submitted: ['interview'],
  interview: [],
  failed: ['queued'],
  cancelled: [],
  // Issue #248 circuit breaker: a paused row returns to the queue on user
  // Continue, or is marked stopped (cancelled) by Stop. It survives restarts
  // because it lives in the same sqlite row as every other state.
  paused: ['queued', 'cancelled']
};

export function canTransition(from: QueueState, to: QueueState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** True for http(s) URLs whose host is 127.0.0.1, ::1 or localhost. */
export function isLoopbackUrl(url: string): boolean {
  try {
    const { hostname } = new URL(url);
    return hostname === '127.0.0.1' || hostname === '::1' || hostname === 'localhost';
  } catch {
    return false;
  }
}

export interface ApplicationRow {
  id: number;
  job_id: string;
  title: string;
  company: string;
  url: string;
  source: string;
  state: QueueState;
  error: string;
  /**
   * Approve-inverted queue: 1 = the user said "don't apply" for this job.
   * A boolean flag, NOT a queue state — excluded rows keep their state and
   * can be re-included at any time. The agent skips excluded rows.
   */
  excluded: number;
  /**
   * Issue #154: when state = 'interview', a short preview of the matched
   * email (subject + snippet) shown in the queue badge's expandable list.
   */
  interview_preview: string;
  /**
   * Issue #155: fit score (0-100) from the deterministic keyword-overlap
   * ranker (rankJobs), null when the job was never scored. Drives best-fit-
   * first processing order in queued().
   */
  fitScore: number | null;
  created_at: string;
  updated_at: string;
}

/** Raw sqlite row shape (snake_case columns) before mapping. */
interface RawRow {
  id: number;
  job_id: string;
  title: string;
  company: string;
  url: string;
  source: string;
  state: QueueState;
  error: string;
  excluded: number;
  fit_score: number | null;
  interview_preview: string | null;
  created_at: string;
  updated_at: string;
}

/** Map a raw sqlite row to the camelCase ApplicationRow the app consumes. */
function mapRow(r: RawRow): ApplicationRow {
  return {
    id: r.id,
    job_id: r.job_id,
    title: r.title,
    company: r.company,
    url: r.url,
    source: r.source,
    state: r.state,
    error: r.error,
    excluded: r.excluded,
    fitScore: r.fit_score ?? null,
    interview_preview: r.interview_preview ?? '',
    created_at: r.created_at,
    updated_at: r.updated_at
  };
}

export interface ReviewPayload {
  jobId: string;
  fields: { key: string; label: string; value: string }[];
  unmapped: { id: string; label: string }[];
  screenshot: string | null;
  /**
   * Issue #187: human labels of the REQUIRED fields the agent had no answer
   * for — surfaced before review so the user sees exactly what stays empty.
   */
  unansweredRequired?: string[];
  /**
   * Issue #157: memory-derived company context (prior application/rejection/
   * do-not-apply facts) shown in the review panel. Null when nothing stored.
   */
  companyContext?: string | null;
}

/**
 * Apply queue persistence — sql.js (WASM, zero native modules) like every
 * other store. Enqueued from the slice #4 approvals table; the agent loop
 * walks it one job at a time.
 */
export class ApplyStore {
  private db: Database;
  private dbPath: string;

  constructor(_dbPath: string) {
    throw new Error('use ApplyStore.create()');
  }

  static async create(dbPath: string, sqlJsDistPath?: string): Promise<ApplyStore> {
    const SQL = await initSqlJs({
      locateFile: (file: string) =>
        sqlJsDistPath ? `${sqlJsDistPath}/${file}` : require.resolve('sql.js/dist/' + file)
    });
    const store = Object.create(ApplyStore.prototype) as ApplyStore;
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
    this.ensureCancelledState();
    this.ensureExcludedColumn();
    this.ensureFitScoreColumn();
    this.ensurePausedState();
    this.db.run(`
      CREATE TABLE IF NOT EXISTS applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused')),
        error TEXT NOT NULL DEFAULT '',
        excluded INTEGER NOT NULL DEFAULT 0,
        interview_preview TEXT NOT NULL DEFAULT '',
        fit_score INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS apply_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.ensureInterviewMigration();
  }

  /**
   * Issue #154: dbs created before the 'interview' state carry a CHECK
   * constraint that rejects it, and pre-interview dbs have no
   * interview_preview column. SQLite can't ALTER a CHECK, so rebuild the
   * table when the constraint is stale; ADD COLUMN for the preview. No-ops
   * for fresh dbs.
   */
  private ensureInterviewMigration(): void {
    const ddl = this.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'"
    )[0];
    if (ddl && !ddl.sql.includes('interview')) {
      this.db.run(`
        CREATE TABLE applications_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          company TEXT NOT NULL,
          url TEXT NOT NULL,
          source TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'queued'
            CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused')),
          error TEXT NOT NULL DEFAULT '',
          excluded INTEGER NOT NULL DEFAULT 0,
          interview_preview TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO applications_new (id, job_id, title, company, url, source, state, error, excluded, created_at, updated_at)
          SELECT id, job_id, title, company, url, source, state, error, excluded, created_at, updated_at FROM applications;
        DROP TABLE applications;
        ALTER TABLE applications_new RENAME TO applications;
      `);
    }
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length > 0 && !cols.some((c) => c.name === 'interview_preview')) {
      this.db.run("ALTER TABLE applications ADD COLUMN interview_preview TEXT NOT NULL DEFAULT ''");
    }
    this.flush();
  }

  /**
   * Issue #155: dbs created before fit-ranked queueing carry no fit_score
   * column. SQLite can ADD COLUMN — simple in-place add, no-op when present.
   */
  private ensureFitScoreColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'fit_score')) return;
    this.db.run('ALTER TABLE applications ADD COLUMN fit_score INTEGER');
  }

  /**
   * Issue #155: dbs created before fit-ranked queueing carry no fit_score
   * column. SQLite can ADD COLUMN — simple in-place add, no-op when present.
   */
  private ensureFitScoreColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'fit_score')) return;
    this.db.run('ALTER TABLE applications ADD COLUMN fit_score INTEGER');
  }

  /**
   * Issue #248: dbs created before the 'paused' state carry a CHECK
   * constraint that rejects it. SQLite can't ALTER a CHECK — same table
   * rebuild as ensureCancelledState.
   */
  private ensurePausedState(): void {
    const ddl = this.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'"
    )[0];
    if (!ddl || ddl.sql.includes('paused')) return;
    this.db.run(`
      CREATE TABLE applications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused')),
        error TEXT NOT NULL DEFAULT '',
        excluded INTEGER NOT NULL DEFAULT 0,
        interview_preview TEXT NOT NULL DEFAULT '',
        fit_score INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO applications_new (id, job_id, title, company, url, source, state, error, excluded, fit_score, created_at, updated_at)
        SELECT id, job_id, title, company, url, source, state, error, excluded, fit_score, created_at, updated_at FROM applications;
      DROP TABLE applications;
      ALTER TABLE applications_new RENAME TO applications;
    `);
  }

  /**
   * Issue #32 (ux-1): databases created before the 'cancelled' state carry a
   * CHECK constraint that rejects it. SQLite can't ALTER a CHECK, so rebuild
   * the table when the constraint is stale. No-op for fresh dbs.
   */
  private ensureCancelledState(): void {
    const ddl = this.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'"
    )[0];
    if (!ddl || ddl.sql.includes('cancelled')) return;
    this.db.run(`
      CREATE TABLE applications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','failed','cancelled','paused')),
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO applications_new SELECT * FROM applications;
      DROP TABLE applications;
      ALTER TABLE applications_new RENAME TO applications;
    `);
  }

  /**
   * Approve-inverted queue: dbs created before the `excluded` flag carry no
   * such column. SQLite can ADD COLUMN, so this is a simple in-place add.
   * No-op when the column already exists.
   */
  private ensureExcludedColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'excluded')) return;
    this.db.run('ALTER TABLE applications ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0');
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

  /**
   * Add a job to the apply queue.
   * v2 QA defect 3: re-approving a job UPSERTS — the url, title, company and
   * source are refreshed and a previously non-queued row returns to 'queued',
   * so a re-approval after a restart always points at the current (live)
   * server instead of the first session's dead loopback URL. Re-approving an
   * already-queued job just refreshes its metadata.
   * Lens fix: terminal rows must not be resurrected — a `submitted` or
   * `cancelled` row records something that actually happened (an application
   * was sent, or the user said don't-apply); re-approving the same job must
   * never silently flip history back to 'queued' or re-send it. `failed` is
   * NOT terminal: re-approval is the legal retry path (failed -> queued).
   * Issue #139: re-enqueue CLEARS the exclusion flag — a re-fetched job is
   * renewed intent, so it returns to the working queue. Sticky exclusion made
   * every re-fetched job land pre-excluded ("0 queued" despite pending jobs).
   */
  enqueue(job: {
    id: string;
    title: string;
    company: string;
    url: string;
    source: string;
    /** Issue #155: optional fit score (0-100). Null/absent = unscored. */
    fitScore?: number | null;
  }): void {
    this.db.run(
      `INSERT INTO applications (job_id, title, company, url, source, state, fit_score)
       VALUES (?, ?, ?, ?, ?, 'queued', ?)
       ON CONFLICT(job_id) DO UPDATE SET
         title = excluded.title,
         company = excluded.company,
         url = excluded.url,
         source = excluded.source,
         state = CASE WHEN applications.state IN ('submitted','cancelled')
                      THEN applications.state
                      ELSE 'queued' END,
         error = '',
         excluded = 0,
         fit_score = excluded.fit_score,
         updated_at = datetime('now')`,
      [
        job.id,
        job.title,
        job.company,
        job.url,
        job.source,
        typeof job.fitScore === 'number' && Number.isFinite(job.fitScore)
          ? Math.round(Math.max(0, Math.min(100, job.fitScore)))
          : null
      ]
    );
    this.flush();
  }

  list(): ApplicationRow[] {
    return this.all<ApplicationRow>(
      'SELECT * FROM applications ORDER BY id ASC'
    ).map(mapRow);
  }

  /**
   * Issue #264 complete reset: drop every row in every state — queued,
   * filling, awaiting-review, submitted (history), failed, cancelled. The
   * wipe flow cancels live runs BEFORE calling this. Schema stays intact;
   * enqueue works again afterwards.
   */
  clearAll(): void {
    this.db.run('DELETE FROM applications');
    this.flush();
  }

  getByJobId(jobId: string): ApplicationRow | undefined {
    const r = this.all<RawRow>('SELECT * FROM applications WHERE job_id = ?', [jobId])[0];
    return r ? mapRow(r) : undefined;
  }

  /**
   * Jobs still waiting to be worked. Excluded rows are skipped.
   * Issue #155: BEST-FIT FIRST — scored rows order by fit DESC; unscored
   * rows keep arrival order after them. Same set of pending jobs, only the
   * processing ORDER changes (no cap/do-not-apply/ban-avoidance impact).
   */
  queued(): ApplicationRow[] {
    return this.all<RawRow>(
      `SELECT * FROM applications
       WHERE state = 'queued' AND excluded = 0
       ORDER BY CASE WHEN fit_score IS NULL THEN 0 ELSE 1 END DESC,
                fit_score DESC,
                id ASC`
    ).map(mapRow);
  }

  /**
   * Approve-inverted queue: toggle the user's "don't apply" flag on a row.
   * Works in any state — the flag only affects which queued rows the agent
   * picks up, never the state machine. Re-enqueueing a job later (a new
   * search re-fetching it) clears the exclusion (issue #139).
   */
  setExcluded(jobId: string, excluded: boolean): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    this.db.run(
      "UPDATE applications SET excluded = ?, updated_at = datetime('now') WHERE job_id = ?",
      [excluded ? 1 : 0, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /** Transition an application, enforcing the state machine. Throws on illegal moves. */
  setState(jobId: string, to: QueueState, error = ''): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    if (!canTransition(row.state as QueueState, to)) {
      throw new Error(`illegal transition ${row.state} -> ${to}`);
    }
    this.db.run(
      "UPDATE applications SET state = ?, error = ?, updated_at = datetime('now') WHERE job_id = ?",
      [to, error, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /**
   * Issue #295: a transient, non-terminal note on a queued row ("another
   * application is being processed…"). Writes the `error` column WITHOUT a
   * state transition — the row stays queued and the UI shows why it isn't
   * moving. Cleared automatically when the row's state next changes.
   */
  setNote(jobId: string, note: string): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    this.db.run(
      "UPDATE applications SET error = ?, updated_at = datetime('now') WHERE job_id = ?",
      [note, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /**
   * Startup recovery (issue #23, bugs-8): rows left in a transient state by
   * a previous run (app quit mid-'filling', or an unanswered
   * 'awaiting-review') can never legally reach 'queued' again, so Retry
   * would throw 'illegal transition' at the renderer. Sweep them into
   * 'failed' with a clear error so the normal retry path works.
   * Called once after opening the db.
   */
  recoverInterrupted(): ApplicationRow[] {
    const stuck = this.all<ApplicationRow>(
      "SELECT * FROM applications WHERE state IN ('filling','awaiting-review')"
    );
    const swept: ApplicationRow[] = [];
    for (const row of stuck) {
      // v12 D1 idempotency guard: only sweep rows still in a transient state.
      // A row already 'failed' (e.g. by a navigation timeout) or 'cancelled'
      // must never be re-flipped back to 'filling' by a later sweep.
      swept.push(this.setState(row.job_id, 'failed', 'interrupted — retry'));
    }
    if (swept.length > 0) this.flush();
    return swept;
  }

  /**
   * Loopback URLs (http://127.0.0.1:PORT/..., http://localhost:PORT/...) are
   * always session-scoped: the port belongs to a mock/local server that dies
   * with the app. Rows pointing at one can never be re-applied after a
   * restart, but NSIS upgrades preserve userData — so a stale row from a
   * previous session (possibly a different port) shows up in the queue as a
   * dead entry. Drop non-submitted loopback rows once at startup.
   * Returns the job_ids removed. Submitted rows are history and stay.
   */
  sweepStaleLoopbackRows(): string[] {
    const rows = this.all<ApplicationRow>(
      "SELECT job_id, url FROM applications WHERE state != 'submitted'"
    );
    const stale = rows.filter((r) => isLoopbackUrl(r.url)).map((r) => r.job_id);
    for (const jobId of stale) {
      this.db.run('DELETE FROM applications WHERE job_id = ?', [jobId]);
    }
    if (stale.length > 0) this.flush();
    return stale;
  }

  /**
   * Issue #240: failed/cancelled rows from a previous session are NOT swept
   * at startup — the guide §6/§8 contract is "Failed rows stay in the
   * Applications tab with Retry and Remove buttons" (the recovery loop:
   * fail → see why → Retry). The old issue #112 sweep deleted them and
   * desynced the durable ledger (which still counted the failures) from the
   * UI. The user clears them with Retry / Remove instead.
   */

  /**
   * Issue #188: remove a failed/cancelled row from the queue entirely —
   * dead rows used to clog the list forever with Retry as the only action.
   * Terminal states only: a queued/filling row is live work and must never
   * be removable, and submitted rows are history (same rule as the sweep).
   */
  removeRow(jobId: string): void {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    if (row.state === 'queued' || row.state === 'filling') {
      throw new Error(`cannot remove a ${row.state} row — cancel it first`);
    }
    if (row.state === 'submitted') {
      throw new Error('submitted rows are history and cannot be removed');
    }
    this.db.run('DELETE FROM applications WHERE job_id = ?', [jobId]);
    this.flush();
  }

  /**
   * Issue #154: flip a submitted row to 'interview' with a preview of the
   * matched email. Enforces the transition (only submitted → interview) so
   * the scan can never overreach into queued/filling rows.
   * Returns the updated row, or null when the row is unknown or not in a
   * state that may become 'interview'.
   */
  markInterviewed(jobId: string, preview: string): ApplicationRow | null {
    const row = this.getByJobId(jobId);
    if (!row) return null;
    if (!canTransition(row.state as QueueState, 'interview')) return null;
    this.db.run(
      "UPDATE applications SET state = 'interview', interview_preview = ?, updated_at = datetime('now') WHERE job_id = ?",
      [preview, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /**
   * Issue #248 circuit breaker: move every queued (non-excluded) row to
   * 'paused' with the run-level message. Paused rows survive a restart (plain
   * sqlite state) and are invisible to queued() so the run stops burning jobs.
   * Returns the job_ids paused.
   */
  pauseQueued(message: string): string[] {
    const rows = this.all<RawRow>(
      "SELECT * FROM applications WHERE state = 'queued' AND excluded = 0"
    );
    for (const r of rows) {
      this.db.run(
        "UPDATE applications SET state = 'paused', error = ?, updated_at = datetime('now') WHERE job_id = ?",
        [message, r.job_id]
      );
    }
    this.flush();
    return rows.map((r) => r.job_id);
  }

  /**
   * Issue #248: user pressed Continue — every paused row returns to the queue
   * (error cleared). Returns the job_ids resumed.
   */
  resumePaused(): string[] {
    const rows = this.all<RawRow>("SELECT * FROM applications WHERE state = 'paused'");
    for (const r of rows) {
      this.db.run(
        "UPDATE applications SET state = 'queued', error = '', updated_at = datetime('now') WHERE job_id = ?",
        [r.job_id]
      );
    }
    this.flush();
    return rows.map((r) => r.job_id);
  }

  setMeta(key: string, value: string): void {    this.db.run(
      'INSERT INTO apply_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value]
    );
    this.flush();
  }

  getMeta(key: string): string | null {
    const row = this.all<{ value: string }>('SELECT value FROM apply_meta WHERE key = ?', [key])[0];
    return row ? row.value : null;
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
