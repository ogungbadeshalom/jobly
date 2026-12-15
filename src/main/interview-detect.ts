/**
 * Interview-detection classifier (issue #154): deterministic signal scoring
 * over read-only INBOX scans. NO LLM call, NO mailbox writes — the same
 * no-flags discipline as email-imap.ts.
 *
 * Philosophy (mirrors the field-confidence gate): only a HIGH-confidence
 * signal flips a queue row to 'interview'. Anything weaker that still smells
 * interview-related goes to the review list — never auto-claimed.
 */

/** A message fetched by the read-only IMAP scan (shape of FetchedMessage). */
export interface ScanEmail {
  uid: number;
  from: string;
  subject: string;
  snippet?: string;
  body?: string;
}

export type InterviewVerdict = 'interview' | 'review' | 'none';
export type Confidence = 'high' | 'low';

export interface InterviewSignal {
  signal: InterviewVerdict;
  confidence: Confidence;
  /** Which signals fired — shown in the review list for transparency. */
  matchedSignals: string[];
}

/** Strong phrases: an invite that asks the candidate to engage. */
const STRONG_SIGNALS: Array<{ id: string; re: RegExp }> = [
  { id: 'interview_invitation', re: /\binterview\s+(invitation|invite)\b/i },
  { id: 'invite_to_interview', re: /\b(invite|invited|inviting)\s+(you\s+)?(to|for)\b[^.!?]{0,60}\binterview\b/i },
  { id: 'schedule_call', re: /\b(schedule|schedul\w+|book|arrange)\b[^.!?]{0,50}\b(call|chat|screen|meeting)\b/i },
  { id: 'call_with', re: /\b(call|chat|conversation)\s+with\b[^.!?]{0,60}\b(team|hiring|manager|engineer|recruiter|our|the)\b/i },
  { id: 'next_steps_schedule', re: /\bnext\s+steps?\b[^.!?]{0,80}\b(schedule|call|chat|meeting|interview|availability)\b/i },
  { id: 'availability_request', re: /\b(your\s+)?availability\b[^.!?]{0,60}\b(schedule|call|chat|interview|times|slots)\b/i }
];

/** Weak phrases: interview-adjacent, but often content marketing. */
const WEAK_SIGNALS: Array<{ id: string; re: RegExp }> = [
  { id: 'mentions_interview', re: /\binterview\b/i },
  { id: 'calendar_invite', re: /\bcalendar\s+invite\b/i },
  { id: 'congrats_next', re: /\bcongratulations\b[^.!?]{0,120}\b(next|move forward|advance)\b/i }
];

/** Senders that are almost never a hiring conversation. */
const NOISE_SENDERS = [
  /notifications?@linkedin\.com/i,
  /newsletter|noreply@jobpond|digest|mailer|no-?reply@(?:linkedin|glassdoor|indeed)\./i
];

/**domains that are content/factory senders even when they mention interviews. */
const NOISE_DOMAINS = ['linkedin.com', 'glassdoor.com', 'indeed.com', 'jobpond.io', 'substack.com', 'medium.com'];

export function domainOf(value: string): string | null {
  if (!value) return null;
  let s = value.trim();
  // URL form
  if (/^https?:\/\//i.test(s)) {
    try {
      s = new URL(s).hostname;
    } catch {
      return null;
    }
  } else if (s.includes('@')) {
    const at = s.lastIndexOf('@');
    s = s.slice(at + 1);
  }
  s = s.toLowerCase().replace(/^www\./, '');
  if (!s || !s.includes('.') || /\s/.test(s)) return null;
  // Registrable domain: drop common subdomain prefixes (jobs., boards.,
  // careers., mail.). A tiny known-public-suffix approximation — enough for
  // sender↔job matching without a PSL dependency. Two-level TLDs like
  // co.uk keep their last three labels.
  const labels = s.split('.');
  if (labels.length > 2) {
    const twoLevelTld = /^(co|com|org|net|gov|ac|edu)\.[a-z]{2}$/.test(labels.slice(-2).join('.'));
    const keep = twoLevelTld ? 3 : 2;
    if (labels.length > keep) s = labels.slice(-keep).join('.');
  }
  return s;
}

/** Registrable-ish suffix match: b matches a when equal or a endsWith ".b". */
function domainSuffixMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`);
}

export function senderMatchesJob(sender: string, jobUrl: string): boolean {
  const senderDomain = domainOf(sender);
  const jobDomain = domainOf(jobUrl);
  // Either direction: an ATS host (boards.greenhouse.io) mailing from the
  // company domain, or the company mailing from the ATS domain.
  return domainSuffixMatch(senderDomain, jobDomain) || domainSuffixMatch(jobDomain, senderDomain);
}

export function classifyInterviewSignal(email: ScanEmail): InterviewSignal {
  const text = `${email.subject}\n${email.snippet ?? ''}\n${email.body ?? ''}`;
  const matched: string[] = [];

  if (NOISE_SENDERS.some((re) => re.test(email.from))) {
    return { signal: 'none', confidence: 'low', matchedSignals: [] };
  }
  const senderDomain = domainOf(email.from);
  if (senderDomain && NOISE_DOMAINS.some((d) => senderDomain === d || senderDomain.endsWith(`.${d}`))) {
    return { signal: 'none', confidence: 'low', matchedSignals: [] };
  }

  for (const s of STRONG_SIGNALS) {
    if (s.re.test(text)) matched.push(s.id);
  }
  const strong = matched.length > 0;

  for (const s of WEAK_SIGNALS) {
    if (s.re.test(text)) matched.push(s.id);
  }

  if (strong) {
    return { signal: 'interview', confidence: 'high', matchedSignals: matched };
  }
  // Weak-only: interview-adjacent but not an engageable invite → review.
  if (matched.length > 0) {
    return { signal: 'review', confidence: 'low', matchedSignals: matched };
  }
  return { signal: 'none', confidence: 'low', matchedSignals: [] };
}
