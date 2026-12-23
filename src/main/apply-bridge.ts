import { validateApprovalJob } from './approvals';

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
    return true;
  });

  // 3. Best-fit first (fit.score or the flattened fitScore; unknowns last).
  const scoreOf = (j: { fitScore: number | null }): number =>
    typeof j.fitScore === 'number' ? j.fitScore : -1;
  const ranked = [...scoped].sort((a, b) => scoreOf(b) - scoreOf(a));

  // 4. Per-job reference: the message names a displayed job by title and/or
  //    company ("I like the Frontend Engineer at Pixel Works — apply to that
  //    one"). Only the named rows are bridged. A bare reference with NO match
  //    falls through to the whole set ("apply to the best ones" names nothing).
  const lower = message.toLowerCase();
  const named = ranked.filter(
    (j) =>
      (j.title.length > 2 && lower.includes(j.title.toLowerCase())) ||
      (j.company.length > 2 && lower.includes(j.company.toLowerCase()))
  );
  const selected = named.length > 0 ? named : ranked;

  // 5. Explicit count → top-N of the selection.
  const count =
    typeof opts.count === 'number' && Number.isFinite(opts.count) && opts.count >= 1
      ? Math.floor(opts.count)
      : null;
  return count !== null ? selected.slice(0, count) : selected;
}
