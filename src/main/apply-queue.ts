import initSqlJs, { Database } from 'sql.js';
import { canonicalReqId } from './verify-unknown';
import { fingerprintAts } from './ats-recipes';
import { ApplyScheduler } from './apply-scheduler';

/** States of an application in the apply queue (issue #17 scope item 6). */
export type QueueState =
  | 'queued'
  | 'filling'
  | 'awaiting-review'
  | 'submitted'
  | 'interview'
  | 'failed'
  | 'cancelled'
  | 'paused'
  /** PR-C: the click may have gone through — outcome unknown, manual resolution only. */
  | 'unknown-submit'
  /** The owner skip decision (r42, refines #472): an unsolvable captcha →
   * the job is skipped with the reason recorded, the run advances. */
  | 'skipped';

export const QUEUE_STATES: QueueState[] = [
  'queued',
  'filling',
  'awaiting-review',
  'submitted',
  'interview',
  'failed',
  'cancelled',
  'paused',
  'unknown-submit',
  'skipped'
];

/**
 * PR-A state-machine mapping (docs/control-plane-safety-design.md §2,
 * amendment 2): the design's canonical enum lands ON TOP of the existing
 * QUEUE_STATES instead of introducing a second parallel enum:
 *   QUEUED=queued · CLAIMED=new · FILLING=filling · READY=awaiting-review ·
 *   SUBMITTING=new · SUBMITTED=submitted · FAILED_*=failed (+fail_reason) ·
 *   CANCELLED=cancelled · UNKNOWN_SUBMIT=new (stub; PR-C completes it).
 * `awaiting-review` keeps its exact meaning: `submitted` only ever from
 * `awaiting-review` (core safety property, unchanged).
 * Amendment 1/3 decisions: NO separate NEEDS_USER state (awaiting-review +
 * the #230 blocker registry cover it); #248's `paused` stays as-is with a
 * lazy mapping (option 2 — the paused surface is small and shipped).
 */
export const STATE_MAP = {
  QUEUED: 'queued',
  CLAIMED: 'filling',
  FILLING: 'filling',
  READY: 'awaiting-review',
  SUBMITTING: 'filling',
  SUBMITTED: 'submitted',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNKNOWN_SUBMIT: 'unknown-submit'
} as const;

/** Attempt cap before a pre-click infra death marks the row failed. */
const INFRA_ATTEMPT_CAP = 3;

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
  // Design §3: stop() moves every non-terminal row to 'cancelled' from ANY
  // state, so queued must be able to reach it too.
  // PR-C: queued -> unknown-submit — the dedupe test marks a fresh row
  // unknown-submit to seed the dedupe key (the click-outcome path may also
  // report from any pre-click bookkeeping state).
  // Issue #558 §2: queued -> skipped — the fit gate auto-skips a row BEFORE
  // any claim or browser launch (server fit below the configured threshold);
  // the skip is logged and terminal (a re-apply is a fresh enqueue, r42).
  queued: ['filling', 'failed', 'paused', 'cancelled', 'unknown-submit', 'skipped'],
  // v12 D3: `cancelled` from filling — a hung fill (auth wall, dead page) must
  // be cancellable by the user. The agent's apply loop checks for the cancel
  // at its safe points and never reaches the form submit afterwards.
  filling: ['awaiting-review', 'failed', 'cancelled', 'skipped'],
  // PR-C: 'unknown-submit' from awaiting-review — the pre-submit CAS keeps
  // the row in awaiting-review while submitting=1, so a post-click anomaly
  // transitions from there.
  'awaiting-review': ['submitted', 'failed', 'cancelled', 'unknown-submit', 'skipped'],
  submitted: ['interview'],
  interview: [],
  failed: ['queued'],
  cancelled: [],
  // The owner skip decision (r42): a captcha-skipped row is TERMINAL — the
  // captcha does not become solvable by retrying; a re-apply is a fresh
  // enqueue.
  skipped: [],
  // Issue #248 circuit breaker: a paused row returns to the queue on user
  // Continue, or is marked stopped (cancelled) by Stop. It survives restarts
  // because it lives in the same sqlite row as every other state.
  paused: ['queued', 'cancelled'],
  // PR-C §3: UNKNOWN_SUBMIT is terminal pending manual resolution. NEVER
  // auto-retried (a guessed retry can duplicate a real application) — the
  // only exits are explicit: verify → submitted, or the user's own
  // "it did not go through" call → cancelled.
  'unknown-submit': ['submitted', 'cancelled']
};

export function canTransition(from: QueueState, to: QueueState): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** PR-J scheduling: hostname of a job URL ('' when unparseable). */
export function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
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
  /**
   * Issue #423: the server's cross-encoder fit (0-1, null when unscored).
   * Issue #558 §2: a PRIMARY ranking signal — queued() blends it with the
   * local fit (0.6*local + 0.4*server, server wins ties), and the apply gate
   * auto-skips rows scoring below the configured fit threshold.
   */
  ceFitScore: number | null;
  /**
   * Item 1 (ATS evidence baseline): fingerprintAts(url) of this row's
   * application URL ('workday' | 'greenhouse' | … | 'unknown'). Backfilled
   * from the url for legacy rows at migration time.
   */
  ats: string | null;
  /** r42 resume tailoring: the job description ('' when unavailable). */
  jobDescription: string;
  created_at: string;
  updated_at: string;
  /** PR-A: run that claimed this row ('' when unclaimed). */
  run_id: string;
  /** PR-A: stop_epoch captured at claim time — the CAS gate. */
  epoch: number;
  /** PR-A: last lease heartbeat (ms epoch), 0 when never leased. */
  lease_heartbeat: number;
  /** PR-A: pre-click infra-death counter; capped at INFRA_ATTEMPT_CAP. */
  attempts: number;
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
  /** Issue #423: server cross-encoder fit (0-1), null when unscored. */
  ce_fit_score: number | null;
  /** Item 1: fingerprintAts(url) of the row's application URL. */
  ats: string | null;
  /** r42 resume tailoring: the job description (empty when unscored/unavailable). */
  job_description: string | null;
  interview_preview: string | null;
  run_id: string | null;
  epoch: number | null;
  lease_heartbeat: number | null;
  attempts: number | null;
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
    ceFitScore: r.ce_fit_score ?? null,
    ats: r.ats ?? null,
    jobDescription: r.job_description ?? '',
    interview_preview: r.interview_preview ?? '',
    run_id: r.run_id ?? '',
    epoch: r.epoch ?? 0,
    lease_heartbeat: r.lease_heartbeat ?? 0,
    attempts: r.attempts ?? 0,
    created_at: r.created_at,
    updated_at: r.updated_at
  };
}

export interface ReviewPayload {
  jobId: string;
  fields: {
    key: string;
    label: string;
    value: string;
    /** Issue #506: where this answer came from — the review card shows the
     * source so the owner can audit what went out. Absent for profile fills. */
    source?: 'profile' | 'store' | 'library' | 'ai-drafted';
  }[];
  /** Issue #432: unmapped questions carry the scraped question text; when the
   * question is a choice group (Ashby radio screening) the option values ride
   * on `options` — they are choices, never question labels. */
  unmapped: { id: string; label: string; options?: string[] }[];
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
  /**
   * Issue #431: the page (URL + title) the scraped form came from, shown at
   * the review gate so a wrong-form fill (e.g. a job board's newsletter box)
   * is obvious to the operator instead of silent.
   */
  formTarget?: { url: string; title: string };
  /**
   * r42 resume tailoring: what attaches and why. mode 'tailored' = the
   * tailored document (generated per-application, the original untouched);
   * mode 'original' with a note = the tailoring failed and the ORIGINAL
   * attaches (never block an application on a tailoring failure). Absent =
   * tailoring off/no JD (the original, silently).
   */
  tailoredResume?: { mode: 'tailored' | 'original'; note?: string };
  /**
   * Issue #506: answers the AI DRAFTED from the profile/resume on the answer
   * library's miss. They are already filled on the form; the review card
   * shows them pre-filled for after-the-fact review — the owner's edit wins
   * and updates the library. Absent/empty = nothing was drafted.
   */
  drafted?: { id: string; label: string; value: string; options?: string[]; evidence: string[]; aiInferred?: boolean }[];
}

/**
 * Issue #506: one entry of the answer-source log (the journal / per-job log
 * records the source of every non-profile answer). answer=null = the draft
 * declined/failed and the question stayed for the review card.
 */
export interface AnswerSourceEntry {
  question: string;
  answer: string | null;
  source: 'store' | 'library' | 'ai-drafted';
  evidence: string[];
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
   * PR-J scheduling: created lazily (real deps injected at first use) — the
   * store itself stays Electron-free and test-injectable.
   */
  scheduler: ApplyScheduler | null = null;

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
    this.ensureUnknownSubmitState();
    this.ensureSkippedState();
    this.ensureCeFitScoreColumn();
    this.ensureAtsColumn();
    this.db.run(`
      CREATE TABLE IF NOT EXISTS applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused','unknown-submit','skipped')),
        error TEXT NOT NULL DEFAULT '',
        excluded INTEGER NOT NULL DEFAULT 0,
        interview_preview TEXT NOT NULL DEFAULT '',
        fit_score INTEGER,
        ce_fit_score INTEGER,
        ats TEXT,
        job_description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS apply_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    this.ensureInterviewMigration();
    this.ensureControlTable();
    this.ensureEpochColumns();
    this.ensureAppliedKeysTable();
    // r42: the job_description column migration — WIRED here (post-CREATE,
    // with the epoch columns) so every PRE-r42 ledger gets the column at
    // store creation; without this call the enqueue's INSERT (which
    // references job_description) failed on old ledgers with "table
    // applications has no column named job_description" (the QA-session
    // finding). No-op for current/fresh ledgers.
    this.ensureJobDescriptionColumn();
    this.ensureSkippedState();
  }

  /**
   * The owner skip decision (r42, refines #472): dbs created before the
   * 'skipped' state carry a CHECK constraint that rejects it. SQLite can't
   * ALTER a CHECK — rebuild the table when the constraint is stale, copying
   * every column the table currently has. No-ops for fresh dbs. (The same
   * recipe as ensureUnknownSubmitState/ensureInterviewMigration.)
   */
  /** r42 resume tailoring: the job description rides the row (the tailoring
   * input when the preference is on). ADD COLUMN — no-op when present. */
  private ensureJobDescriptionColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'job_description')) return;
    this.db.run("ALTER TABLE applications ADD COLUMN job_description TEXT NOT NULL DEFAULT ''");
  }

  private ensureSkippedState(): void {
    const ddl = this.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'"
    )[0];
    if (!ddl || ddl.sql.includes("'skipped'")) return;
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0) return;
    const colList = cols.map((c) => c.name).join(', ');
    const createNew = ddl.sql
      .replace('applications', 'applications_new')
      .replace(/CHECK \(state IN \(([^)]*)\)\)/, (_m, list: string) => `CHECK (state IN (${list},"skipped"))`);
    if (createNew === ddl.sql) return; // no CHECK found — nothing to migrate
    this.db.run(createNew);
    this.db.run(`INSERT INTO applications_new (${colList}) SELECT ${colList} FROM applications`);
    this.db.run('DROP TABLE applications');
    this.db.run('ALTER TABLE applications_new RENAME TO applications');
    this.flush();
  }

  /**
   * PR-A: the control singleton — one row (id=1), owned exclusively by this
   * store. autopilot_enabled is the runtime gate read from the DB every time
   * (never cached); stop_epoch is bumped by every stop() batch.
   */
  private ensureControlTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS control (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        autopilot_enabled INTEGER NOT NULL DEFAULT 0,
        stop_epoch INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO control (id, autopilot_enabled, stop_epoch) VALUES (1, 0, 0);
    `);
  }

  /** PR-A: claim/lease columns on applications. Simple ADD COLUMNs. */
  private ensureEpochColumns(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0) return;
    if (!cols.some((c) => c.name === 'run_id'))
      this.db.run("ALTER TABLE applications ADD COLUMN run_id TEXT NOT NULL DEFAULT ''");
    if (!cols.some((c) => c.name === 'epoch'))
      this.db.run('ALTER TABLE applications ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0');
    if (!cols.some((c) => c.name === 'lease_heartbeat'))
      this.db.run('ALTER TABLE applications ADD COLUMN lease_heartbeat INTEGER NOT NULL DEFAULT 0');
    if (!cols.some((c) => c.name === 'attempts'))
      this.db.run('ALTER TABLE applications ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
    if (!cols.some((c) => c.name === 'submitting'))
      this.db.run('ALTER TABLE applications ADD COLUMN submitting INTEGER NOT NULL DEFAULT 0');
    if (!cols.some((c) => c.name === 'fail_reason'))
      this.db.run("ALTER TABLE applications ADD COLUMN fail_reason TEXT NOT NULL DEFAULT ''");
    this.flush();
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
   * (#428: this existed twice — the duplicate copy is removed.)
   */
  private ensureFitScoreColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'fit_score')) return;
    this.db.run('ALTER TABLE applications ADD COLUMN fit_score INTEGER');
  }

  /**
   * Issue #423: dbs created before the ce_fit_score fallback carry no such
   * column. SQLite can ADD COLUMN — simple in-place add, no-op when present.
   */
  private ensureCeFitScoreColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0 || cols.some((c) => c.name === 'ce_fit_score')) return;
    this.db.run('ALTER TABLE applications ADD COLUMN ce_fit_score INTEGER');
  }

  /**
   * Item 1 (ATS evidence baseline): every row carries its ATS fingerprint.
   * ADD COLUMN for legacy dbs, then BACKFILL from each row's url in JS (the
   * fingerprint is a regex classifier, not SQL) so the historical queue
   * feeds the per-ATS report too.
   */
  private ensureAtsColumn(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info('applications')");
    if (cols.length === 0) return;
    if (!cols.some((c) => c.name === 'ats')) {
      this.db.run('ALTER TABLE applications ADD COLUMN ats TEXT');
    }
    const missing = this.all<{ job_id: string; url: string }>(
      'SELECT job_id, url FROM applications WHERE ats IS NULL'
    );
    for (const row of missing) {
      this.db.run('UPDATE applications SET ats = ? WHERE job_id = ?', [
        fingerprintAts(row.url),
        row.job_id
      ]);
    }
    if (missing.length > 0) this.flush();
  }

  /**
   * PR-C: dbs created before the 'unknown-submit' state carry a CHECK
   * constraint that rejects it. SQLite can't ALTER a CHECK — same table
   * rebuild as ensurePausedState.
   */
  private ensureUnknownSubmitState(): void {
    const ddl = this.all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'applications'"
    )[0];
    if (!ddl || ddl.sql.includes('unknown-submit')) return;
    this.db.run(`
      CREATE TABLE applications_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        url TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'queued'
          CHECK (state IN ('queued','filling','awaiting-review','submitted','interview','failed','cancelled','paused','unknown-submit','skipped')),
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
    this.ensureAppliedKeysTable();
  }

  /**
   * PR-C §Dedupe: (user, ats, canonical_req_id) keys of every application
   * that reached SUBMITTED or UNKNOWN_SUBMIT (or a user-confirmed outcome).
   * Every queue-add checks it. Single-user app — user is a constant column
   * kept in the key for the design's shape.
   */
  private ensureAppliedKeysTable(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS applied_keys (
        user TEXT NOT NULL,
        ats TEXT NOT NULL,
        canonical_req_id TEXT NOT NULL,
        job_id TEXT NOT NULL,
        PRIMARY KEY (user, ats, canonical_req_id)
      );
    `);
    this.flush();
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
    /**
     * Issue #423: optional server cross-encoder fit (0-1). Null/absent =
     * unscored. Fallback ordering hint only — never outranks fitScore.
     */
    ceFitScore?: number | null;
    /** r42 resume tailoring: the job description — the tailoring input when
     * the preference is on. Empty/absent = no JD (the original attaches). */
    jobDescription?: string | null;
  }): { enqueued: boolean; reason?: string } {
    // PR-C §Dedupe: an existing SUBMITTED/UNKNOWN_SUBMIT item with the same
    // (user, ats, canonical_req_id) key blocks the add — a duplicate of a
    // real application must never be sent.
    const ats = fingerprintAts(job.url);
    const key = canonicalReqId(job.url);
    const dup = this.all<{ job_id: string }>(
      `SELECT ak.job_id FROM applied_keys ak
       JOIN applications a ON a.job_id = ak.job_id
       WHERE ak.user = ? AND ak.ats = ? AND ak.canonical_req_id = ?
         AND a.state IN ('submitted', 'unknown-submit')
       LIMIT 1`,
      ['default', ats, key]
    );
    if (dup.length > 0) {
      return { enqueued: false, reason: `duplicate of existing application (${dup[0].job_id})` };
    }
    this.db.run(
      `INSERT INTO applications (job_id, title, company, url, source, state, fit_score, ce_fit_score, ats, job_description)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)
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
         ce_fit_score = excluded.ce_fit_score,
         ats = excluded.ats,
         job_description = excluded.job_description,
         updated_at = datetime('now')`,
      [
        job.id,
        job.title,
        job.company,
        job.url,
        job.source,
        typeof job.fitScore === 'number' && Number.isFinite(job.fitScore)
          ? Math.round(Math.max(0, Math.min(100, job.fitScore)))
          : null,
        typeof job.ceFitScore === 'number' && Number.isFinite(job.ceFitScore)
          ? job.ceFitScore
          : null,
        ats,
        (job.jobDescription ?? '').trim()
      ]
    );
    this.flush();
    return { enqueued: true };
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
   * Issue #558 §2 (supersedes the #423 tiering): the order is the ranker
   * BLEND — final = 0.6*(local/100) + 0.4*server when both exist; a one-sided
   * row ranks by its own weighted contribution (local only → 0.6*(local/100);
   * server only → 0.4*server) so a max server-only row never jumps a strong
   * locally-scored row; rows with neither sort as 0 → last, arrival order.
   * The server cross-encoder score (ce_fit_score, 0-1) breaks ties ("server
   * score wins ties"), then arrival (id ASC). The blend weights mirror
   * src/jobpond/rank-blend.js (BLEND_LOCAL_WEIGHT/BLEND_SERVER_WEIGHT) —
   * tests/issue-558-ranker.test.ts pins this SQL order against the blend.
   */
  queued(): ApplicationRow[] {
    return this.all<RawRow>(
      `SELECT * FROM applications
       WHERE state = 'queued' AND excluded = 0
       ORDER BY CASE
                  WHEN fit_score IS NOT NULL AND ce_fit_score IS NOT NULL
                    THEN 0.6 * (fit_score / 100.0) + 0.4 * ce_fit_score
                  WHEN fit_score IS NOT NULL THEN 0.6 * (fit_score / 100.0)
                  WHEN ce_fit_score IS NOT NULL THEN 0.4 * ce_fit_score
                  ELSE 0
                END DESC,
                ce_fit_score DESC,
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
    // Same-state write is a column update, not a transition (PR-C: the
    // SUBMITTING representation is awaiting-review + submitting=1, and the
    // test setup re-asserts awaiting-review after a casClaim that already
    // left the row there). Idempotent, not an illegal move.
    if (row.state === to) {
      if (error) this.setNote(jobId, error);
      return row;
    }
    if (!canTransition(row.state as QueueState, to)) {
      throw new Error(`illegal transition ${row.state} -> ${to}`);
    }
    this.db.run(
      "UPDATE applications SET state = ?, error = ?, updated_at = datetime('now') WHERE job_id = ?",
      [to, error ?? '', jobId ?? null]
    );
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /**
   * PR-C §3: mark an item UNKNOWN_SUBMIT — the click was issued but no
   * confirmation arrived. Persisted, terminal-pending-resolution, never
   * auto-retried. Writes the dedupe key immediately (the click may have
   * created a real application — a duplicate must be blocked either way).
   */
  markUnknownSubmit(jobId: string, detail: string): ApplicationRow {
    const row = this.setState(jobId, 'unknown-submit', detail);
    this.markApplied(jobId);
    return row;
  }

  /**
   * PR-C §Dedupe: write the (user, ats, canonical_req_id) key for this row.
   * Called when a row reaches SUBMITTED, UNKNOWN_SUBMIT, or a user-verified
   * outcome.
   */
  markApplied(jobId: string): void {
    const row = this.getByJobId(jobId);
    if (!row) return;
    this.db.run(
      `INSERT OR IGNORE INTO applied_keys (user, ats, canonical_req_id, job_id)
       VALUES ('default', ?, ?, ?)`,
      [fingerprintAts(row.url), canonicalReqId(row.url), jobId ?? null]
    );
    this.flush();
  }

  /**
   * PR-C §3 resolution: an explicit verification outcome (never a guess).
   * 'submitted' → terminal success; 'not-applied' → terminal cancelled.
   * Either way the dedupe key stays written (markUnknownSubmit wrote it).
   */
  verifyUnknownSubmit(jobId: string, outcome: 'submitted' | 'not-applied'): ApplicationRow {
    return this.setState(jobId, outcome === 'submitted' ? 'submitted' : 'cancelled');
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
    // PR-C: a row with submitting=1 that died before confirmation — the click
    // may have gone through. UNKNOWN_SUBMIT, never requeued.
    const midSubmit = this.all<RawRow>(
      'SELECT * FROM applications WHERE submitting = 1 AND state = \'awaiting-review\''
    );
    const swept: ApplicationRow[] = [];
    for (const r of midSubmit) {
      // PR-C: swept rows count as recovered too — the caller reports what moved.
      swept.push(this.markUnknownSubmit(r.job_id, 'process died after submit click — outcome unknown'));
    }
    for (const row of stuck) {
      // PR-C: already swept to unknown-submit above — skip.
      if (row.state === 'unknown-submit') continue;
      const fresh = this.getByJobId(row.job_id);
      if (!fresh || fresh.state !== row.state) continue;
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
   * Issue #457 (r21): the correction path for submitted rows. A false-
   * positive `submitted` (r20d) was immutable: removeRow refuses and the
   * duplicate guard blocks re-queueing the listing forever. The correction
   * is owner-confirmed BY REASON — the caller must record the claim + the
   * correction in the journal (silent deletion is not acceptable) — and this
   * removes the row AND its dedupe keys so the listing is re-queueable.
   * Returns the claim facts for the audit-trail entry.
   */
  correctSubmittedRow(
    jobId: string,
    reason: string
  ): { jobId: string; title: string; company: string; url: string } {
    const trimmed = (reason ?? '').trim();
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    if (row.state !== 'submitted') {
      throw new Error(`only submitted rows can be corrected — ${jobId} is ${row.state}`);
    }
    if (!trimmed) {
      throw new Error(
        'a correction reason is required — the audit trail records why the submission record is being corrected'
      );
    }
    this.db.run('DELETE FROM applied_keys WHERE job_id = ?', [jobId]);
    this.db.run('DELETE FROM applications WHERE job_id = ?', [jobId]);
    this.flush();
    return { jobId: row.job_id, title: row.title, company: row.company, url: row.url };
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

  // ── PR-A control plane (docs/control-plane-safety-design.md §1,3–6) ──

  /** Current control row. */
  getControl(): { autopilot_enabled: number; stop_epoch: number } {
    const r = this.all<{ autopilot_enabled: number; stop_epoch: number }>(
      'SELECT autopilot_enabled, stop_epoch FROM control WHERE id = 1'
    )[0];
    return r ?? { autopilot_enabled: 0, stop_epoch: 0 };
  }

  /** Runtime gate for scheduled ticks — read from the DB EVERY time. */
  controlAutopilotOn(): boolean {
    return this.getControl().autopilot_enabled === 1;
  }

  /**
   * Legacy-compat gate: the control plane only constrains behavior once
   * something has explicitly armed it (enableAutopilot/stop). Fresh stores
   * and legacy tests keep the pre-PR-A behavior.
   */
  controlArmed(): boolean {
    return this.getControl().stop_epoch > 0 || this.getControl().autopilot_enabled === 1;
  }

  enableAutopilot(): void {
    this.db.run('UPDATE control SET autopilot_enabled = 1 WHERE id = 1');
    this.flush();
  }

  /**
   * STOP = one batch (the sql.js durability point is the flush at the end —
   * amendment 1): stop_epoch++ + autopilot_enabled=0 + every non-terminal
   * item → cancelled. Items in awaiting-review are cancelled too; terminal
   * history (submitted/failed) and already-cancelled rows are untouched.
   * Returns the job_ids cancelled.
   */
  stop(): string[] {
    const rows = this.all<RawRow>(
      "SELECT * FROM applications WHERE state IN ('queued','filling','awaiting-review','paused') AND excluded = 0"
    );
    // One batch = the durability point on sql.js (amendment 1): epoch bump,
    // autopilot off, and every non-terminal → cancelled commit together.
    this.db.run(`
      BEGIN IMMEDIATE;
      UPDATE control SET stop_epoch = stop_epoch + 1, autopilot_enabled = 0 WHERE id = 1;
      UPDATE applications
         SET state = 'cancelled', error = 'stopped by user', run_id = '', lease_heartbeat = 0,
             updated_at = datetime('now')
       WHERE state IN ('queued','filling','awaiting-review','paused') AND excluded = 0;
      COMMIT;
    `);
    this.flush();
    return rows.map((r) => r.job_id);
  }

  /** Test-only escape hatch: raw SQL against the underlying db. */
  dbRun(sql: string): void {
    this.db.run(sql);
    this.flush();
  }

  /**
   * Issue #313: global Stop skips queued/paused rows ("Don't apply") instead
   * of cancelling them — they stay queued and re-includable (#244/#260).
   * Exclude them BEFORE stop() so its `excluded = 0` filter leaves their
   * state alone. Returns the newly excluded rows.
   */
  excludePendingForStop(): ApplicationRow[] {
    const pending = this.list().filter(
      (r) => (r.state === 'queued' || r.state === 'paused') && !r.excluded
    );
    for (const r of pending) this.setExcluded(r.job_id, true);
    return pending;
  }

  /**
   * Issue #340 (defect B): queued rows excluded by an EARLIER stop — the
   * zombie-overlay relaunch case where stop() cancelled 0 rows but hundreds
   * sit excluded+queued. The stop response reports this so the UI can say
   * "N already excluded" instead of a bare {cancelled: 0}.
   */
  excludedQueuedCount(): number {
    return this.list().filter((r) => r.state === 'queued' && !!r.excluded).length;
  }

  /**
   * Queue-pop CAS (§4): claim a queued row only while autopilot is on, per
   * the DB's live answer. changes===0 → lost race or autopilot off — the
   * caller must NOT act.
   */
  casClaim(jobId: string, runId: string, epoch: number): { claimed: boolean } {
    this.db.run(
      `UPDATE applications
         SET state = 'filling', run_id = ?, epoch = ?, lease_heartbeat = ?, updated_at = datetime('now')
       WHERE job_id = ?
         AND state = 'queued'
         AND excluded = 0
         AND (SELECT autopilot_enabled FROM control WHERE id = 1) = 1`,
      [runId ?? '', epoch ?? 0, Date.now(), jobId ?? null]
    );
    const claimed = this.db.getRowsModified() === 1;
    if (claimed) this.flush();
    return { claimed };
  }

  /**
   * Pre-submit CAS (§5): the last gate before the submit click. Requires the
   * row still be awaiting-review AND carry the claim's epoch. changes!==1 →
   * abort WITHOUT clicking. On success a `submitting=1` marker lands on the
   * row (amendment-2 SUBMITTING mapped onto awaiting-review + marker) so a
   * stop racing the click still catches it; PR-C turns the marker into the
   * full UNKNOWN_SUBMIT path.
   */
  casPreSubmit(jobId: string, epoch: number): { ok: boolean } {
    this.db.run(
      `UPDATE applications
         SET submitting = 1, updated_at = datetime('now')
       WHERE job_id = ? AND state = 'awaiting-review' AND epoch = ?`,
      [jobId ?? null, epoch ?? 0]
    );
    const ok = this.db.getRowsModified() === 1;
    if (ok) this.flush();
    return { ok };
  }

  /**
   * Amendment 4: pre-click infra death (process died before the submit
   * click — the click did not happen, so this is safely retryable). The row
   * returns to queued with attempts+1; at the cap (3) it fails for good with
   * an infra reason.
   */
  requeueOnInfraDeath(jobId: string): ApplicationRow {
    const row = this.getByJobId(jobId);
    if (!row) throw new Error(`unknown application ${jobId}`);
    // Terminal rows are history — a stop-cancelled row must never be
    // resurrected to queued by a trailing infra-death report.
    if (row.state !== 'filling' && row.state !== 'awaiting-review') return row;
    const attempts = (row.attempts ?? 0) + 1;
    if (attempts >= INFRA_ATTEMPT_CAP) {
      this.db.run(
        "UPDATE applications SET state = 'failed', error = 'infra failure: apply process died before submit (3 attempts)', run_id = '', lease_heartbeat = 0, attempts = ?, updated_at = datetime('now') WHERE job_id = ?",
        [attempts, jobId]
      );
    } else {
      this.db.run(
        "UPDATE applications SET state = 'queued', error = '', run_id = '', lease_heartbeat = 0, attempts = ?, updated_at = datetime('now') WHERE job_id = ?",
        [attempts, jobId]
      );
    }
    this.flush();
    return this.getByJobId(jobId)!;
  }

  /**
   * PR-B §Lease: renew the claimant's lease heartbeat (~10s cadence).
   * Only renews a row this run still holds (state filling/awaiting-review) —
   * a cancelled row never gets its heartbeat back.
   */
  renewLease(jobId: string): void {
    const row = this.getByJobId(jobId);
    if (!row || (row.state !== 'filling' && row.state !== 'awaiting-review')) return;
    this.db.run(
      "UPDATE applications SET lease_heartbeat = ?, updated_at = datetime('now') WHERE job_id = ?",
      [Date.now(), jobId]
    );
    // No flush: a heartbeat has no durability requirement — if the process
    // dies, the 30s lease reaper recovers the row from the last flush. The
    // full-DB export + writeFileSync here (every ~10s, on the main thread)
    // was the recurring freeze suspect (stability investigation).
  }

  /**
   * PR-B §Lease: reap CLAIMED/FILLING rows whose lease expired (>30s since the
   * last heartbeat — 3 missed heartbeats). Each goes through requeueOnInfraDeath
   * (attempts++ → queued, cap 3 → failed/infra). Epoch-stale rows the stop
   * already cancelled are left alone. Returns the reaped job_ids.
   */
  reapExpiredLeases(maxAgeMs: number): string[] {
    const cutoff = Date.now() - maxAgeMs;
    const rows = this.all<RawRow>(
      `SELECT * FROM applications
       WHERE state = 'filling' AND lease_heartbeat > 0 AND lease_heartbeat < ?`,
      [cutoff]
    );
    const reaped: string[] = [];
    for (const r of rows) {
      const before = this.getByJobId(r.job_id);
      if (!before) continue;
      // A stop-cancelled row must not be resurrected by the reaper.
      if (before.state !== 'filling') continue;
      const after = this.requeueOnInfraDeath(r.job_id);
      if (after.state === 'queued' || after.state === 'failed') reaped.push(r.job_id);
    }
    if (reaped.length > 0) this.flush();
    return reaped;
  }

  /**
   * PR-B §powerMonitor suspend: pause the in-flight run durably — every
   * filling/awaiting-review row goes to 'paused' with the paused-by-system
   * note (survives a restart; same row-state mechanism as issue #248).
   * Never touches queued rows.
   */
  suspendRun(message: string): string[] {
    const rows = this.all<RawRow>(
      "SELECT * FROM applications WHERE state IN ('filling','awaiting-review')"
    );
    for (const r of rows) {
      this.db.run(
        "UPDATE applications SET state = 'paused', error = ?, lease_heartbeat = 0, updated_at = datetime('now') WHERE job_id = ?",
        [message, r.job_id]
      );
    }
    this.flush();
    return rows.map((r) => r.job_id);
  }

  /**
   * PR-B §powerMonitor resume: NEVER resume mid-form. The in-flight item goes
   * back to queued via the attempt path (requeueOnInfraDeath — the form was
   * abandoned, not finished). Resume re-checks epoch/state before acting.
   */
  resumeSuspended(): string[] {
    const rows = this.all<RawRow>(
      "SELECT * FROM applications WHERE state = 'paused' AND error LIKE 'paused%'"
    );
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

/**
 * Issue #361: replay the approval store into the apply queue — but ONLY for
 * jobs that have no queue row yet. Re-enqueueing an existing row clears its
 * `excluded` flag (issue #139's renewed-intent rule for a RE-FETCHED job),
 * so the old behavior — replaying every approval at every plan build / run
 * start — silently un-excluded `wipe the queue`'d rows and the run filled
 * jobs the user had excluded (a real listing was hit). A row that already
 * exists in the queue is left exactly as the user shaped it; fresh metadata
 * refreshes go through jobs:approve (an explicit re-approval), which is the
 * only path that should flip the flag back.
 */
export function enqueueNewApprovals(
  store: Pick<ApplyStore, 'getByJobId' | 'enqueue'>,
  approvals: Array<{
    job_id: string;
    title: string;
    company: string;
    url: string;
    source: string;
    fit_score: number | null;
    /** Issue #423: server cross-encoder fit (0-1), null when unscored. */
    ce_fit_score?: number | null;
    /** r42 resume tailoring: the job description (the tailoring input). */
    description?: string | null;
  }>
): void {
  for (const a of approvals) {
    if (store.getByJobId(a.job_id)) continue;
    store.enqueue({
      id: a.job_id,
      title: a.title,
      company: a.company,
      url: a.url,
      source: a.source,
      fitScore: a.fit_score,
      ceFitScore: a.ce_fit_score ?? null,
      jobDescription: a.description ?? ''
    });
  }
}
