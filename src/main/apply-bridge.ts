import { validateApprovalJob } from './approvals';
import { parseJobScope } from './intent-router';

/**
 * Issue #379: the bridge from DISPLAYED chat-search results into the apply
 * queue. A chat-initiated search is display-only (#375 — no auto-enqueue),
 * but an APPLY intent over those displayed results is user-initiated: the
 * user is explicitly asking to apply, so selecting the referenced results at
 * that moment honors #375's rule (nothing is queued without apply intent)
 * while making "apply to the best ones" actually work — including on a fresh
 * profile whose apply queue is empty.
 *
 * This module is PURE selection: it validates each displayed job with the
 * same gate `jobs:approve` uses (validateApprovalJob) and returns the ones
 * the message references. The caller (index.ts applyIntent) does the actual
 * approve + enqueue through the exact jobs:approve mechanics.
 */

export interface BridgeDisplayJob {
  id?: unknown;
  title?: unknown;
  company?: unknown;
  url?: unknown;
  source?: unknown;
  fit?: { score?: unknown };
  fitScore?: unknown;
}

export interface BridgeScope {
  companies: string[];
  excluded: string[];
  /** Issue #397: role/title exclusion terms, matched against job titles. */
  excludedTitles?: string[];
}

export interface SelectDisplayedOpts {
  /** The user's apply-intent message (used for per-job references). */
  message: string;
  /** Explicit count ("the 2 best ones") — top-N of the ranked selection. */
  count?: number | null;
  /** Issue #340 company scope, applied to the displayed results. */
  scope?: BridgeScope | null;
}

/**
 * Select the displayed jobs an apply-intent message refers to.
 *  - invalid rows (missing id/title/company/url, non-http(s) url) are dropped;
 *  - scope include/exclude filters apply (case-insensitive, like buildPlanCard);
 *  - if the message names a displayed job (title or company match), ONLY the
 *    matched rows are selected ("apply to that one");
 *  - otherwise the whole (filtered) set is selected, best-fit first;
 *  - an explicit count takes the top-N of the ranked selection.
 */
/**
 * Issue #385: a demonstrative reference ("apply to that one", "this role")
 * points at a SPECIFIC job even when no company/title is named. After a
 * best-fit plan the natural antecedent of "that one" is the top-fit job.
 */
const DEMONSTRATIVE_RE = /\b(?:that|this)\s+(?:one|job|role|position|listing|opening)\b/i;

/**
 * Capitalized word sequences that may name a job/company ("Pixel Works",
 * "Data Scientist"). Stopwords strip chatter like "I" / "Apply" so a bare
 * demonstrative ("apply to that one") yields no false candidates.
 */
const CAP_SEQ_RE = /\b[A-Z][a-zA-Z&.'’-]+(?:\s+[A-Z][a-zA-Z&.'’-]+)*/g;
const REF_STOPWORDS = new Set([
  'i', 'the', 'a', 'an', 'apply', 'please', 'hey', 'jobly', 'best', 'one',
  'ones', 'fit', 'jobs', 'job', 'role', 'roles', 'that', 'this', 'it', 'its',
  'my', 'queue', 'search', 'results', 'result', 'them', 'all'
]);

function properNounCandidates(message: string): string[] {
  const out: string[] = [];
  for (const m of message.match(CAP_SEQ_RE) ?? []) {
    const t = m.trim();
    if (!t) continue;
    const words = t.toLowerCase().split(/\s+/);
    if (words.every((w) => REF_STOPWORDS.has(w))) continue;
    out.push(t);
  }
  return out;
}

const mentionsAnyRow = (
  candidates: string[],
  rows: Array<{ title: string; company: string }>
): boolean => {
  for (const c of candidates) {
    const lc = c.toLowerCase();
    for (const j of rows) {
      if (j.company.toLowerCase().includes(lc) || lc.includes(j.company.toLowerCase())) return true;
      if (j.title.toLowerCase().includes(lc) || lc.includes(j.title.toLowerCase())) return true;
    }
  }
  return false;
};

export interface DisplayReferenceMatch {
  /** Validated rows the message specifically refers to (may be empty). */
  matched: Array<ReturnType<typeof validateApprovalJob>>;
  /** True when the message references a SPECIFIC job (named or demonstrative). */
  referenced: boolean;
  /**
   * True when the message is a specific reference that matched NO displayed
   * row — the caller must say so plainly instead of planning everything.
   */
  unmatched: boolean;
}

/**
 * Issue #423 fallback ordering ("local wins, server breaks ties"). The local
 * resume fit (0-100) is the primary key; the server's ce_fit_score (0-1)
 * orders rows only where the local fit is null (the no-resume case); rows
 * with neither keep arrival order (stable sort). The tiers are kept strictly
 * separate — a ce-only row never outranks a locally-scored row, and the
 * 0-100 and 0-1 scales are never mixed in one comparison.
 */
function compareByFit(
  a: { fitScore?: unknown; ceFitScore?: unknown },
  b: { fitScore?: unknown; ceFitScore?: unknown }
): number {
  const aLocal = typeof a.fitScore === 'number' ? (a.fitScore as number) : null;
  const bLocal = typeof b.fitScore === 'number' ? (b.fitScore as number) : null;
  if (aLocal !== null && bLocal !== null) {
    if (aLocal !== bLocal) return bLocal - aLocal;
  } else if (aLocal !== null || bLocal !== null) {
    return aLocal !== null ? -1 : 1;
  }
  const aCe = typeof a.ceFitScore === 'number' ? (a.ceFitScore as number) : null;
  const bCe = typeof b.ceFitScore === 'number' ? (b.ceFitScore as number) : null;
  if (aCe !== null && bCe !== null && aCe !== bCe) return bCe - aCe;
  return 0;
}

/**
 * Detect whether an apply-intent message references a specific displayed job
 * and, if so, which rows it names. Pure detection — no queue side effects.
 *  - a named title/company substring match wins (exact rows);
 *  - otherwise a demonstrative ("that one") picks the top-fit row;
 *  - a demonstrative with no displayed row to point at is `unmatched`;
 *  - no specific reference at all ("the best ones") → referenced: false.
 */
export function matchDisplayedReference(
  displayed: unknown,
  message: string
): DisplayReferenceMatch {
  if (!Array.isArray(displayed)) return { matched: [], referenced: false, unmatched: false };
  const lower = typeof message === 'string' ? message.toLowerCase() : '';

  // Issue #390: an exclusion-clause apply ("apply to the queued jobs except
  // Acme Corp") is NOT a specific-reference lookup. The exclusion noun is a
  // company to LEAVE OUT — treating it as a named reference either scopes the
  // plan to the excluded job itself (when the company is displayed) or flags
  // the message as an unmatched specific reference (when it is not), both of
  // which killed #381/#383's exclusion scoping. An exclusion list means the
  // plan = the set minus the exclusions, never a named-job lookup. Inclusion
  // scopes ("only: Acme Corp") still are specific references.
  if (
    (parseJobScope(typeof message === 'string' ? message : '')?.excluded.length ?? 0) > 0 ||
    // Issue #397: role/title exclusions ("except the barista role") are also
    // things to LEAVE OUT — never a named-reference lookup. Without this, the
    // excluded role's TITLE would "match" the displayed row and scope the
    // plan to the excluded job itself.
    (parseJobScope(typeof message === 'string' ? message : '')?.excludedTitles.length ?? 0) > 0
  ) {
    return { matched: [], referenced: false, unmatched: false };
  }

  const valid: Array<ReturnType<typeof validateApprovalJob>> = [];
  for (const raw of displayed) {
    try {
      valid.push(validateApprovalJob(raw));
    } catch {
      // Not a real job row (or a hostile payload) — never bridge it.
    }
  }
  // Issue #423: local fit primary; server ce_fit_score only where local fit
  // is null; arrival order last.
  const ranked = [...valid].sort(compareByFit);

  // Named reference: title and/or company substring (same rule as #382).
  const named = ranked.filter(
    (j) =>
      (j.title.length > 2 && lower.includes(j.title.toLowerCase())) ||
      (j.company.length > 2 && lower.includes(j.company.toLowerCase()))
  );
  if (named.length > 0) return { matched: named, referenced: true, unmatched: false };

  // Issue #385: a message that NAMES a job/company which matches no displayed
  // row is a specific reference that matched nothing — say so plainly, never
  // fall back to the whole set. Detected via capitalized candidates ("the
  // Data Scientist at Initech") that don't overlap any displayed title/company.
  const candidates = properNounCandidates(typeof message === 'string' ? message : '');
  if (candidates.length > 0 && !mentionsAnyRow(candidates, ranked)) {
    return { matched: [], referenced: true, unmatched: true };
  }

  // Demonstrative without a name: "that one" points at a specific job — the
  // top-fit displayed row after a best-fit plan. Nothing displayed to point
  // at → a specific reference that matched nothing.
  if (DEMONSTRATIVE_RE.test(lower)) {
    if (ranked.length > 0) return { matched: [ranked[0]], referenced: true, unmatched: false };
    return { matched: [], referenced: true, unmatched: true };
  }

  return { matched: [], referenced: false, unmatched: false };
}

/**
 * Issue #417: the same specific-reference detection as matchDisplayedReference,
 * resolved against the CURRENT apply queue instead of displayed chat results.
 * Round 13: a real 19-job queue + resume present, no chatInitiated displayed
 * results → the named pick ("the FrontEnd Developer at Robin Radar") fell
 * through the displayed-only bridge and planned the WHOLE queue. The queue is
 * the authoritative place a named target can live: the user queued it.
 *
 * Pure detection — returns the matched job ids; the caller scopes the plan.
 * Shares the #390/#397 exclusion guard: an exclusion clause is a set-minus
 * scope, never a named lookup. The "only … nothing else" quantifier
 * HARD-SCOPES: with it present and no resolvable target, the message is
 * unmatched (fail-closed clarification), never queue-wide.
 */
export interface QueueRefRow {
  job_id?: unknown;
  title?: unknown;
  company?: unknown;
  fitScore?: unknown;
  /** Issue #423: server cross-encoder fit (0-1), the fallback when fitScore is null. */
  ceFitScore?: unknown;
}

export interface QueueReferenceMatch {
  matchedIds: string[];
  /** True when the message references a SPECIFIC queued job. */
  referenced: boolean;
  /** True when that reference matched NO queue row — clarify, never queue-wide. */
  unmatched: boolean;
}

export function matchQueueReference(
  rows: unknown,
  message: string
): QueueReferenceMatch {
  if (!Array.isArray(rows)) return { matchedIds: [], referenced: false, unmatched: false };
  const text = typeof message === 'string' ? message : '';
  const lower = text.toLowerCase();

  // #390/#397 guard (shared with matchDisplayedReference): exclusion clauses
  // are never a named-reference lookup.
  if (
    (parseJobScope(text)?.excluded.length ?? 0) > 0 ||
    (parseJobScope(text)?.excludedTitles.length ?? 0) > 0
  ) {
    return { matchedIds: [], referenced: false, unmatched: false };
  }

  const typed = rows as QueueRefRow[];
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  const titleMatches = (r: QueueRefRow): boolean => {
    const t = str(r.title);
    return t.length > 2 && lower.includes(t.toLowerCase());
  };
  const companyMatches = (r: QueueRefRow): boolean => {
    const c = str(r.company);
    return c.length > 2 && lower.includes(c.toLowerCase());
  };

  // Named reference: rows matching the named title and/or company. When the
  // message names BOTH, prefer rows matching both (company + title) — a
  // message like "the FrontEnd Developer at Robin Radar" must not widen to
  // every similarly-titled row.
  const both = typed.filter((r) => titleMatches(r) && companyMatches(r));
  const named = both.length > 0 ? both : typed.filter((r) => titleMatches(r) || companyMatches(r));
  if (named.length > 0) {
    return { matchedIds: named.map((r) => String(r.job_id)), referenced: true, unmatched: false };
  }

  // A capitalized candidate that matches no queue row is a specific reference
  // that matched nothing (#385 semantics, queue side) — fail closed.
  const candidates = properNounCandidates(text);
  const mentionsAny = candidates.some((c) => {
    const lc = c.toLowerCase();
    return typed.some(
      (r) =>
        (str(r.company) && (str(r.company).toLowerCase().includes(lc) || lc.includes(str(r.company).toLowerCase()))) ||
        (str(r.title) && (str(r.title).toLowerCase().includes(lc) || lc.includes(str(r.title).toLowerCase())))
    );
  });
  if (candidates.length > 0 && !mentionsAny) {
    return { matchedIds: [], referenced: true, unmatched: true };
  }

  // Bare demonstrative ("apply to that one") with no named target: the top-fit
  // queued row is the antecedent (same rule as the displayed bridge).
  // Issue #423: ce_fit_score is the fallback when the local fit is null.
  if (DEMONSTRATIVE_RE.test(lower) && typed.length > 0) {
    const ranked = [...typed].sort(compareByFit);
    return { matchedIds: [String(ranked[0].job_id)], referenced: true, unmatched: false };
  }

  return { matchedIds: [], referenced: false, unmatched: false };
}

/**
 * Issue #385: scope a plan card to a set of referenced job ids. Returns a NEW
 * plan (the prior card is never mutated) whose jobs are only the referenced
 * ones — a single-job apply intent must replace, not reuse, the full plan.
 */
export function scopePlanToJobIds<T extends { jobs: Array<{ jobId: string }> }>(
  plan: T,
  jobIds: Set<string>
): T {
  return { ...plan, jobs: plan.jobs.filter((j) => jobIds.has(j.jobId)) };
}

/**
 * Issue #420: an apply intent naming a job that lives in the Applications
 * ledger must be STATE-AWARE, not a generic how-to. Pure detection over the
 * ledger rows (any state): the same named title/company substring rule as
 * #382/#387, with the row's queue state attached so the caller can deflect
 * (failed/terminal), plan exactly the named queued row, or re-queue a failed
 * row on request — and never narrate that a job is included in a run it
 * isn't queued for.
 */
export interface LedgerRefRow {
  job_id: string;
  title: string;
  company: string;
  state?: string;
  excluded?: number;
}

export interface LedgerReferenceMatch {
  /** Ledger rows the message names (may be empty). */
  matched: LedgerRefRow[];
  /** True when at least one ledger row is named. */
  referenced: boolean;
}

export function matchLedgerReference(
  rows: unknown,
  message: string
): LedgerReferenceMatch {
  if (!Array.isArray(rows)) return { matched: [], referenced: false };
  const msg = typeof message === 'string' ? message : '';
  const lower = msg.toLowerCase();
  // Issue #390/#397 (mirrors matchDisplayedReference): an exclusion clause is
  // a set of things to LEAVE OUT — never a named-reference lookup.
  const scope = parseJobScope(msg);
  if ((scope?.excluded.length ?? 0) > 0 || (scope?.excludedTitles.length ?? 0) > 0) {
    return { matched: [], referenced: false };
  }
  const named = (rows as unknown[]).filter((raw) => {
    const j = raw as LedgerRefRow;
    const title = typeof j?.title === 'string' ? j.title : '';
    const company = typeof j?.company === 'string' ? j.company : '';
    return (
      (title.length > 2 && lower.includes(title.toLowerCase())) ||
      (company.length > 2 && lower.includes(company.toLowerCase()))
    );
  }) as LedgerRefRow[];
  return { matched: named, referenced: named.length > 0 };
}

export function selectDisplayedJobsForApply(
  displayed: unknown,
  opts: SelectDisplayedOpts
): Array<ReturnType<typeof validateApprovalJob>> {
  if (!Array.isArray(displayed)) return [];
  const message = typeof opts.message === 'string' ? opts.message : '';

  // 1. Validate each row with the jobs:approve gate; drop anything invalid.
  const valid: Array<ReturnType<typeof validateApprovalJob>> = [];
  for (const raw of displayed) {
    try {
      valid.push(validateApprovalJob(raw));
    } catch {
      // Not a real job row (or a hostile payload) — never bridge it.
    }
  }

  // 2. Company scope (same matching rules as buildPlanCard).
  const scope = opts.scope;
  const scoped = valid.filter((j) => {
    if (Array.isArray(scope?.companies) && scope!.companies.length > 0) {
      const wanted = new Set(scope!.companies.map((c) => c.toLowerCase()));
      if (!wanted.has(j.company.toLowerCase())) return false;
    }
    if (Array.isArray(scope?.excluded) && scope!.excluded.length > 0) {
      const banned = new Set(scope!.excluded.map((c) => c.toLowerCase()));
      if (banned.has(j.company.toLowerCase())) return false;
    }
    // Issue #397: role/title exclusions — case-insensitive title substring.
    if (Array.isArray(scope?.excludedTitles) && scope!.excludedTitles.length > 0) {
      const titleLower = j.title.toLowerCase();
      if (scope!.excludedTitles.some((t) => t.length > 1 && titleLower.includes(t.toLowerCase()))) {
        return false;
      }
    }
    return true;
  });

  // 3. Best-fit first (fit.score or the flattened fitScore; unknowns last).
  //    Issue #423: unknown-local rows fall back to the server ce_fit_score
  //    (top-N slicing must not hand arrival order to a no-resume user).
  const ranked = [...scoped].sort(compareByFit);

  // 4. Per-job reference (#385): a named title/company or a demonstrative
  //    ("that one") selects exactly the referenced rows; an unscoped apply
  //    intent ("the best ones") selects the whole set.
  const ref = matchDisplayedReference(ranked, message);
  const selected = ref.matched.length > 0 ? ref.matched : ranked;

  // 5. Explicit count → top-N of the selection.
  const count =
    typeof opts.count === 'number' && Number.isFinite(opts.count) && opts.count >= 1
      ? Math.floor(opts.count)
      : null;
  return count !== null ? selected.slice(0, count) : selected;
}
