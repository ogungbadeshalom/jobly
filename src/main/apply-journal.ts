/**
 * PR-J §Apply journal: append-only, human-readable JSONL — one line per step,
 * one application's story readable back for the chat agent (PR-K).
 * Lives in apply-state/ next to the durable ledger.
 */
import { mkdirSync, appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FailureTaxonomy } from './failure-taxonomy';

export interface JournalEntry {
  timestamp: string;
  jobId: string;
  title: string;
  company: string;
  step: string;
  result: string;
  taxonomy: FailureTaxonomy | null;
  detail?: string;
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

  /** Append one entry. Never throws into the caller's apply flow. */
  append(e: Omit<JournalEntry, 'timestamp'> & { timestamp?: string }): void {
    const entry: JournalEntry = {
      timestamp: e.timestamp ?? new Date().toISOString(),
      jobId: e.jobId,
      title: e.title,
      company: e.company,
      step: e.step,
      result: e.result,
      taxonomy: e.taxonomy,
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

/**
 * Issue #457 (r21): the journal entry for a submitted-row correction. The
 * audit trail must show the ORIGINAL claim (the earlier SUBMITTED entry
 * stays on record) AND this correction beside it — silent deletion is not
 * acceptable. The detail carries the owner's reason and points back at the
 * listing so the correction is traceable to the opportunity.
 */
export function correctionJournalEntry(
  claim: { jobId: string; title: string; company: string; url: string },
  reason: string
): Omit<JournalEntry, 'timestamp'> {
  return {
    jobId: claim.jobId,
    title: claim.title,
    company: claim.company,
    step: 'CORRECTED',
    result: 'corrected — not submitted',
    taxonomy: null,
    detail: `owner correction: ${reason.trim()} — the recorded submission was corrected; the original claim above remains on record and the listing is re-queueable (${claim.url})`
  };
}
