/**
 * IMAP interview scan (issue #154): read-only INBOX sweep that classifies
 * recent emails for interview-invite signals, matches high-confidence hits
 * back to applied jobs by sender↔job-URL domain, and flips matching
 * submitted queue rows to 'interview' with an email preview attached.
 *
 * - Never writes to the mailbox (same discipline as email-imap.ts).
 * - Borderline/weak signals go to `reviewList` — never auto-claimed.
 * - Emails that don't match any applied job's domain land in reviewList
 *   even when the signal itself is strong (a real invite for a job the
 *   user never applied to is not claimed).
 * - Reuses the settings_email config — zero new setup.
 */

import type { ApplyStore } from './apply-queue';
import { classifyInterviewSignal, senderMatchesJob, type InterviewSignal, type ScanEmail } from './interview-detect';
import type { ImapConfig } from './email-imap';

export type { ScanEmail } from './interview-detect';

export interface ScanDeps {
  config: ImapConfig;
  store: ApplyStore;
  /** Read-only INBOX fetch (injected for tests). */
  fetch: (config: ImapConfig, limit: number) => Promise<
    Array<{ uid: number; from: string; subject: string; date: string; snippet: string; body?: string }>
  >;
  fetchLimit?: number;
}

export interface ClassifiedEmail {
  email: ScanEmail;
  verdict: InterviewSignal;
  /** job_id when the email was matched to an applied job. */
  jobId: string | null;
}

export interface ScanResult {
  /** High-confidence interview emails that matched an applied job. */
  classified: ClassifiedEmail[];
  /** Interview-signal emails NOT claimed: unmatched domain or low confidence. */
  reviewList: ClassifiedEmail[];
  /** job_ids flipped to 'interview'. */
  flipped: string[];
  error?: string;
}

const FETCH_LIMIT = 50;

export async function scanInboxForInterviews(deps: ScanDeps): Promise<ScanResult> {
  try {
    const messages = await deps.fetch(deps.config, deps.fetchLimit ?? FETCH_LIMIT);
    const jobs = deps.store.list().filter((r) => r.state === 'submitted');

    const classified: ClassifiedEmail[] = [];
    const reviewList: ClassifiedEmail[] = [];
    const flipped: string[] = [];

    for (const m of messages) {
      const email: ScanEmail = { uid: m.uid, from: m.from, subject: m.subject, snippet: m.snippet, body: m.body };
      const verdict = classifyInterviewSignal(email);
      if (verdict.signal !== 'interview') {
        // Noise is dropped; borderline (review) is kept for the review list.
        if (verdict.signal === 'review') reviewList.push({ email, verdict, jobId: null });
        continue;
      }
      // Strong signal: claim only when the sender domain matches an
      // applied (submitted) job. Otherwise → review list, never auto-claimed.
      const match = jobs.find((r) => senderMatchesJob(m.from, r.url));
      if (match) {
        const entry: ClassifiedEmail = { email, verdict, jobId: match.job_id };
        classified.push(entry);
        const preview = `${email.subject} — ${email.snippet}`.replace(/\s+/g, ' ').trim().slice(0, 160);
        const row = deps.store.markInterviewed(match.job_id, preview);
        if (row) {
          flipped.push(match.job_id);
          // Claimed: remove the job from the matchable set so two emails
          // for the same job don't double-flip.
          const idx = jobs.findIndex((r) => r.job_id === match.job_id);
          if (idx >= 0) jobs.splice(idx, 1);
        }
      } else {
        reviewList.push({ email, verdict, jobId: null });
      }
    }

    return { classified, reviewList, flipped };
  } catch (err) {
    return { classified: [], reviewList: [], flipped: [], error: String((err as Error).message ?? err) };
  }
}
