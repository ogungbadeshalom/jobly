/**
 * Issue #273: fresh-match sweep — "find me NEW matches for my resume".
 *
 * Pure logic only: splitting a fetched job list into never-seen vs
 * already-seen, and maintaining the bounded seen-id list. The caller (main's
 * sweep flow) wires persistence (a JSON file in userData) and presentation.
 *
 * Presentation contract (act-or-ask): a sweep NEVER enqueues, never starts a
 * run. It returns scored jobs for the user to triage; the Jobs panel shows
 * them with their match score and the same Don't-apply toggles as search.
 */

/** Minimal job shape the sweep logic needs (fit-scored search results). */
export interface FreshJobLike {
  id: string;
  title?: string;
  fit?: { score?: number } | null;
}

export interface SplitResult<T> {
  /** Jobs whose id was never seen in a previous sweep (newest-first order kept). */
  fresh: T[];
  /** Jobs already surfaced by an earlier sweep (skipped this time). */
  seen: T[];
}

/**
 * Split fetched jobs into fresh vs seen against the known seen-id list.
 * Order of the input (newest-first from /pool/fresh) is preserved.
 * Defensive: a non-array input yields empty results — a sweep must never
 * throw over a malformed payload.
 */
export function splitNewAndSeen<T extends FreshJobLike>(jobs: T[] | null | undefined, seenIds: string[]): SplitResult<T> {
  const list = Array.isArray(jobs) ? jobs : [];
  const seenSet = new Set((Array.isArray(seenIds) ? seenIds : []).map(String));
  const fresh: T[] = [];
  const seen: T[] = [];
  for (const job of list) {
    if (job && typeof job.id === 'string' && seenSet.has(job.id)) {
      seen.push(job);
    } else {
      fresh.push(job);
    }
  }
  return { fresh, seen };
}

/**
 * Union new ids into the seen list, newest LAST (so the cap drops the OLDEST
 * entries — the most recent ids are the ones still worth remembering).
 * Dedupes within the batch too.
 */
export function addToSeen(prev: string[], added: string[], opts?: { maxSeen?: number }): string[] {
  const max = typeof opts?.maxSeen === 'number' && opts.maxSeen > 0 ? opts.maxSeen : 2000;
  const out: string[] = [];
  const push = (id: string): void => {
    if (typeof id === 'string' && id && !out.includes(id)) out.push(id);
  };
  for (const id of Array.isArray(prev) ? prev : []) push(id);
  for (const id of Array.isArray(added) ? added : []) push(id);
  return out.slice(Math.max(0, out.length - max));
}
