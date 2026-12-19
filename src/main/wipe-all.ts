import fs from 'node:fs';
import path from 'node:path';
import type { ChatStore } from './db';
import type { ApplyStore } from './apply-queue';
import type { ApprovalStore } from './approvals';
import type { LearnedAnswerStore } from './learned-answers';
import type { SettingsStore } from './settings-store';
import type { ResumeStore } from './resume-store';
import type { EmailStore } from './email-store';
import type { EmailCredentialStore } from './email-credentials';
import type { OutstandingBlockerRegistry } from './apply-blockers';

/**
 * Issue #264: single-click complete reset — wipe ALL chat + user/application
 * data in one confirmed step.
 *
 * "Reset all data" (#189) only cleared the settings store (settings.db); chat
 * history, the apply queue + application history, approvals, learned answers,
 * the resume, email feed + IMAP credentials and the apply-state/memory files
 * all survived. This module orchestrates the full wipe so the existing
 * two-step confirm button becomes a true complete reset.
 *
 * Order matters:
 *  1. Cancel live apply work first (filling/awaiting-review rows) — deleting
 *     rows under a running agent is the one thing that must not happen. Same
 *     cancel rule as `apply:cancel-all` (issue #172).
 *  2. Clear every SQLite store (schema stays intact — each store remains
 *     usable immediately afterwards).
 *  3. Remove durable state files (blocker registry, failed-search snapshot,
 *     run-outcomes ledger, job logs, local memory fallback) — best-effort,
 *     a missing/corrupt file never fails the wipe.
 *
 * NOT touched (deliberately): the Chrome automation profile and its site
 * logins (chrome-profile/) — not user PII, and future apply runs need it.
 * Nothing here leaves the device (local-first principle).
 */

export interface WipeAllDeps {
  chat: ChatStore;
  apply: ApplyStore;
  approvals: ApprovalStore;
  learned: LearnedAnswerStore;
  settings: SettingsStore;
  resume: ResumeStore;
  email: EmailStore;
  creds: EmailCredentialStore;
  blockerRegistry: OutstandingBlockerRegistry | null;
  /** Cancel a live run row (filling/awaiting-review) — agent.cancel + log. */
  cancelRunning: (jobId: string) => void;
  /** userData dir; apply-state/, memory/, run-outcomes and job-log files live here. */
  userDataDir: string;
}

/** Best-effort file removal inside the wipe — never fails the reset. */
function removeFileBestEffort(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // nothing to clear / permission quirk — the wipe continues
  }
}

export async function wipeAllUserData(deps: WipeAllDeps): Promise<{ ok: true; cancelled: number }> {
  // 1. Cancel live work before any row disappears.
  let cancelled = 0;
  for (const row of deps.apply.list()) {
    if (row.state === 'filling' || row.state === 'awaiting-review') {
      try {
        deps.cancelRunning(row.job_id);
        cancelled++;
      } catch {
        // already terminal — nothing live to cancel
      }
      if (deps.blockerRegistry) {
        try {
          deps.blockerRegistry.clear(row.job_id);
        } catch {
          // best-effort; the registry file is removed wholesale below
        }
      }
    }
  }

  // 2. Clear every store. Each clearAll keeps the schema intact, so every
  // store is immediately usable again (enqueue/createConversation/…).
  deps.approvals.clearAll();
  deps.learned.clearAll();
  deps.email.clearAll();
  deps.creds.clearAll();
  deps.resume.clear();
  deps.settings.resetAll();
  deps.apply.clearAll();
  deps.chat.clearAll();

  // 3. Durable state files: apply-state/ (blocker registry, failed-search
  // snapshot, run-outcomes ledger, job logs) + local memory fallback.
  const applyStateDir = path.join(deps.userDataDir, 'apply-state');
  removeFileBestEffort(path.join(applyStateDir, 'outstanding_blockers.json'));
  removeFileBestEffort(path.join(applyStateDir, 'search_error.json'));
  removeFileBestEffort(path.join(applyStateDir, 'run_outcomes.jsonl'));
  removeFileBestEffort(path.join(applyStateDir, 'job_logs.jsonl'));
  removeFileBestEffort(path.join(deps.userDataDir, 'memory', 'memory.json'));

  return { ok: true, cancelled };
}
