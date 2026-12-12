/**
 * Issue #112 defect 1: staged search progress narration.
 *
 * The JobPond search can take minutes; the chat used to show only
 * "Searching job feeds…" for the whole wait. These helpers turn per-source
 * progress events ("greenhouse:anthropic" + running count) into the short
 * status lines streamed to the chat while the search runs.
 */

/** Shorten a wire source tag to what a user recognizes: "stapply:adp" -> "adp", "greenhouse:x" -> "x". */
function shortSource(source: string | null): string {
  if (!source) return 'job feeds';
  return source.replace(/^stapply:/, '').replace(/^greenhouse:/, '');
}

/** One chat status line for a progress event: source + running job count. */
export function progressNarration(source: string | null, countSoFar: number): string {
  return `checking ${shortSource(source)}… ${countSoFar} jobs so far`;
}

/** All status lines for a sequence of progress events, in order. */
export function searchStatusLines(events: Array<[string | null, number]>): string[] {
  return events.map(([source, count]) => progressNarration(source, count));
}
