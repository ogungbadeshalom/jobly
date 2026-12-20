/**
 * PR-C — UNKNOWN_SUBMIT verification helpers
 * (docs/control-plane-safety-design.md §3, resolution path 1+2).
 *
 * Pure, dependency-free (same pattern as apply-otp.ts): everything takes its
 * data via parameters so it is testable without a live page or mail server.
 *
 * PRIVACY (hard rule carried over from apply-otp): the IMAP inbox is read
 * via the user's own connection, read-only, locally. The RESULT (found /
 * not found) is the only thing that leaves this module — message content
 * never appears in return values, logs, or IPC payloads beyond the small
 * extracted confirmation detail the UI shows.
 */

/** Confidence markers that the post-click page reached a confirmation. */
const CONFIRMATION_URL_RE = /(thank|confirm|submitted|application.*(received|complete)|success)/i;
const CONFIRMATION_SUBJECT_RE =
  /(application.*received|received.*application|we received your application|application.*was (?:submitted|received)|thanks? for (?:applying|your application)|application confirmation)/i;

/**
 * Recipe-normalized req id used as the dedupe key's third component.
 * Deliberately coarse: scheme, query, trailing slashes and common tracking
 * params are stripped so the same req posted twice (or shared with a ?src=
 * param) dedupes. NOT yet per-recipe deep normalization — recipes land the
 * deeper per-ATS ids in PR-J; the (user, ats, this-id) key already blocks
 * the exact-URL re-apply case.
 */
export function canonicalReqId(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

export interface OtpMailLike {
  uid: number;
  from: string;
  subject: string;
  date: string;
  body: string;
}

export interface ResolveDeps {
  /** Re-open the app page in the gated browser and return its URL (or the page HTML marker). Null = no confirmation. */
  pageProbe?: () => Promise<string | null>;
  /** Fetch recent inbox messages (existing IMAP stack, read-only). */
  fetchMessages?: () => Promise<OtpMailLike[]>;
  /** The job/company the application was for. */
  company?: string;
  /** Test seam. */
  now?: () => number;
}

export type ResolveOutcome = 'submitted' | 'not-found';

export interface ResolveResult {
  outcome: ResolveOutcome;
  /** Human-readable resolution note ("no confirmation found" when not found). */
  note: string;
}

/**
 * Resolve an UNKNOWN_SUBMIT item: (1) confirmation URL/text on the app page,
 * then (2) an ATS confirmation email in the user's inbox (generous 7-day
 * window — confirmation emails can lag minutes or days). Neither → stays
 * UNKNOWN_SUBMIT.
 */
export async function resolveUnknownSubmit(deps: ResolveDeps): Promise<ResolveResult> {
  // 1. Page confirmation
  if (deps.pageProbe) {
    try {
      const marker = await deps.pageProbe();
      if (marker && CONFIRMATION_URL_RE.test(marker)) {
        return { outcome: 'submitted', note: 'confirmation found on the application page' };
      }
    } catch {
      // probe failure falls through to the inbox check
    }
  }
  // 2. IMAP inbox search — generous 7-day window
  if (deps.fetchMessages) {
    const cutoff = (deps.now ?? Date.now)() - 7 * 24 * 60 * 60 * 1000;
    try {
      const messages = await deps.fetchMessages();
      for (const m of messages) {
        const sentAt = Date.parse(m.date);
        if (Number.isFinite(sentAt) && sentAt < cutoff) continue;
        if (CONFIRMATION_SUBJECT_RE.test(m.subject)) {
          return {
            outcome: 'submitted',
            note: 'confirmation email found in the inbox'
          };
        }
      }
    } catch {
      // inbox unreachable — treat as not-found; the user can retry
    }
  }
  return { outcome: 'not-found', note: 'no confirmation found — verify manually' };
}
