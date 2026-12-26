/**
 * PR-J §Apply journal: append-only, human-readable JSONL — one line per step,
 * one application's story readable back for the chat agent (PR-K).
 * Lives in apply-state/ next to the durable ledger.
 */
import { mkdirSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FailureTaxonomy } from './failure-taxonomy';
import { fingerprintAts } from './ats-recipes';

export interface JournalEntry {
  timestamp: string;
  jobId: string;
  title: string;
  company: string;
  step: string;
  result: string;
  taxonomy: FailureTaxonomy | null;
  detail?: string;
  /**
   * Item 1 (ATS evidence baseline): fingerprintAts(url) of the application
   * the entry belongs to — 'workday' | 'greenhouse' | … | 'unknown' — or
   * null when the url was not known at journaling time (legacy lines).
   * The per-ATS report (scripts/apply-ats-report.ts) groups on this.
   */
  ats: string | null;
}

const FILE_REL = join('apply-state', 'apply-journal.jsonl');

export class ApplyJournal {
  private readonly base: string;

  constructor(baseDir: string) {
    this.base = baseDir;
  }

  private get file(): string {
    return join(this.base, FILE_REL);
  }

  /** Append one entry. Never throws into the caller's apply flow.
   * `url` (the application URL) is fingerprinted into `ats` — pass it at
   * every call site so the per-ATS report can group entries. */
  append(
    e: Omit<JournalEntry, 'timestamp' | 'ats'> & {
      timestamp?: string;
      ats?: string | null;
      url?: string;
    }
  ): void {
    const entry: JournalEntry = {
      timestamp: e.timestamp ?? new Date().toISOString(),
      jobId: e.jobId,
      title: e.title,
      company: e.company,
      step: e.step,
      result: e.result,
      taxonomy: e.taxonomy,
      ats: e.url ? fingerprintAts(e.url) : (e.ats ?? null),
      ...(e.detail ? { detail: e.detail } : {})
    };
    try {
      mkdirSync(join(this.base, 'apply-state'), { recursive: true });
      appendFileSync(this.file, JSON.stringify(entry) + '\n', 'utf8');
    } catch (err) {
      console.error('[apply-journal] append failed', err);
    }
  }

  /** Read back oldest-first. */
  read(): JournalEntry[] {
    try {
      if (!existsSync(this.file)) return [];
      return readFileSync(this.file, 'utf8')
        .split('\n')
        .filter((l) => l.trim().length > 0)
        .map((l) => JSON.parse(l) as JournalEntry);
    } catch (err) {
      console.error('[apply-journal] read failed', err);
      return [];
    }
  }
}
