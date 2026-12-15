import initSqlJs, { Database } from 'sql.js';

/** States of an application in the apply queue (issue #17 scope item 6). */
export type QueueState =
  | 'queued'
  | 'filling'
  | 'awaiting-review'
  | 'submitted'
  | 'failed'
  | 'cancelled';

export const QUEUE_STATES: QueueState[] = [
  'queued',
  'filling',
  'awaiting-review',
  'submitted',
  'failed',
  'cancelled'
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
 */
const TRANSITIONS: Record<QueueState, QueueState[]> = {
  queued: ['filling', 'failed'],
  // v12 D3: `cancelled` from filling — a hung fill (auth wall, dead page) must
  // be cancellable by the user. The agent's apply loop checks for the cancel
  // at its safe points and never reaches the form submit afterwards.
  filling: ['awaiting-review', 'failed', 'cancelled'],
  'awaiting-review': ['submitted', 'failed', 'cancelled'],
  submitted: [],
  failed: ['queued'],
  cancelled: []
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
  /** Issue #155: 0-100 fit score vs the profile (null = not scored yet). */
  fit_percent: number | null;
  /** Issue #155: 1 = user pinned this row to run first. */
  pinned: number;
  created_at: string;
  updated_at: string;
}

export interface ReviewPayload {
  jobId: string;
  fields: { key: string; label: string; value: string }[];
  unmapped: { id: string; label: string }[];
  screenshot: string | null;
}

/**
 * Apply queue persistence — sql.js (WASM, zero native modules) like every
 * other store. Enqueued from the slice #4 approvals table; the agent loop
 * walks it one job at a time.
 */
export class ApplyStore {
  private db: Database;
  private dbPath: string;
  /**
   * Issue #129 H3: job_ids recovery marked 'failed' this session. Assigned in
   * create() — instances are built via Object.create(prototype), so field
   * initializers on the class body never run.
   */
  private recoveredJobIds: Set<string>;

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
    store.recoveredJobIds = new Set<string>();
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
    this.db.run(`
      CREATE TABLE IF NOT EXISTS applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','failed','cancelled')),
        error TEXT NOT NULL DEFAULT '',
        excluded INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS apply_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.ensureFitColumns();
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
          CHECK (state IN ('queued','filling','awaiting-review','submitted','failed','cancelled')),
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

  /**
   * Issue #155: fit ranking columns — `fit_percent` (0-100, null = unscored)
   * and `pinned` (1 = user pinned this row to run first). Simple in-place
   * adds; no-op when present.
   */
  private ensureFitColumns(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0) return;
    if (!cols.some((c) => c.name === 'fit_percent')) {
      this.db.run('ALTER TABLE applications ADD COLUMN fit_percent INTEGER');
    }
    if (!cols.some((c) => c.name === 'pinned')) {
      this.db.run('ALTER TABLE applications ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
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
  enqueue(job: { id: string; title: string; company: string; url: string; source: string }): void {
    this.db.run(
      `INSERT INTO applications (job_id, title, company, url, source, state)
       VALUES (?, ?, ?, ?, ?, 'queued')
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
         updated_at = datetime('now')`,
      [job.id, job.title, job.company, job.url, job.source]
    );
    this.flush();
  }

  list(): ApplicationRow[] {
    return this.all<ApplicationRow>(
      'SELECT * FROM applications ORDER BY id ASC'
    ) as ApplicationRow[];
  }

  getByJobId(jobId: string): ApplicationRow | undefined {
    return this.all<ApplicationRow>('SELECT * FROM applications WHERE job_id = ?', [jobId])[0];
  }

  /** Jobs still waiting to be worked, oldest first. Excluded rows are skipped. */
  queued(): ApplicationRow[] {
    return this.all<ApplicationRow>(
      "SELECT * FROM applications WHERE state = 'queued' AND excluded = 0 ORDER BY id ASC"
    );
  }

  /**
   * Issue #155: the RUN ORDER — pinned first (user override), then best-fit
   * (fit_percent DESC), then arrival order (id ASC) for unscored/tied rows.
   * Excluded rows are skipped. Falls back to pure arrival order when nothing
   * has been scored yet — byte-for-byte today's behavior.
   */
  queuedBestFirst(): ApplicationRow[] {
    return this.all<ApplicationRow>(
      `SELECT * FROM applications
       WHERE state = 'queued' AND excluded = 0
       ORDER BY pinned DESC,
                CASE WHEN fit_percent IS NULL THEN -1 ELSE fit_percent END DESC,
                id ASC`
    );
  }

  /** Issue #155: persist a fit score (0-100) for a queued row. */
  setFitPercent(jobId: string, fitPercent: number | null): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    const clamped =
      fitPercent === null ? null : Math.max(0, Math.min(100, Math.round(fitPercent)));
    this.db.run(
      "UPDATE applications SET fit_percent = ?, updated_at = datetime('now') WHERE job_id = ?",
      [clamped, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /** Issue #155: manual override — pin (run first) or unpin a row. */
  setPinned(jobId: string, pinned: boolean): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    this.db.run(
      "UPDATE applications SET pinned = ?, updated_at = datetime('now') WHERE job_id = ?",
      [pinned ? 1 : 0, jobId]
    );
    this.flush();
    return this.getByJobId(jobId)!;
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
      // Issue #129 H3: remember these rows so clearStaleFailures() (called
      // later in the same startup, after us in main/index.ts) does not
      // delete what recovery just made retryable — that erased quit-mid-fill
      // applications entirely.
      this.recoveredJobIds.add(row.job_id);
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
   * Issue #112 defect 4: failed/cancelled rows from a previous session
   * persist forever and mix into new runs. Called once at startup (before the
   * user can start anything new): drop stale failed/cancelled rows. Submitted
   * rows are history and stay; active queued rows are untouched.
   * Returns the job_ids removed.
   */
  clearStaleFailures(): string[] {
    const stale = this.all<ApplicationRow>(
      "SELECT job_id FROM applications WHERE state IN ('failed','cancelled')"
    )
      .map((r) => r.job_id)
      // Issue #129 H3: rows recovery just marked 'failed — retryable' in this
      // same startup session survive the cleanup; only pre-existing failures
      // from a previous session are dropped.
      .filter((jobId) => !this.recoveredJobIds.has(jobId));
    for (const jobId of stale) {
      this.db.run('DELETE FROM applications WHERE job_id = ?', [jobId]);
    }
    if (stale.length > 0) this.flush();
    return stale;
  }

  setMeta(key: string, value: string): void {
    this.db.run(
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
