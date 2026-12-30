/**
 * Issue #528 — error-handling audit: named fallbacks for renderer operation errors.
 *
 * The renderer action handlers previously did `(err as Error).message || '<generic>'`
 * where the generic was a hollow "Submit failed" / "Couldn't cancel — try again" /
 * "Couldn't stop the run — try again". Those only fire when the IPC error carries no
 * `.message` (e.g. a rejected promise resolved to a non-Error, or an empty message),
 * but they violated the no-silent-generic rule. This policy returns the specific
 * message when present and a NAMED, action-appropriate line otherwise — never a bare
 * retry. Pure + unit-testable.
 */

export type Operation = 'submit' | 'cancel' | 'stop';

const NAMED: Record<Operation, string> = {
  submit:
    "Couldn't submit this application right now, and I don't have the exact error — your queue and draft are unchanged. Retry, or apply in your browser.",
  cancel:
    "Couldn't cancel that row right now, and I don't have the exact error — the row is still in review. Retry, or re-apply from the queue.",
  stop:
    "Couldn't stop the run right now, and I don't have the exact error — use the Stop button in the run progress modal if it's still visible.",
};

/** Wipe (Settings) fallback, exported for direct use. */
export const WIPE_FAILED_FALLBACK =
  "Couldn't wipe your data right now, and I don't have the exact error — close Settings and try again. Nothing was deleted.";

function messageOf(err: unknown): string | null {
  if (err instanceof Error && err.message && err.message.trim() !== '') return err.message;
  if (typeof err === 'string' && err.trim() !== '') return err;
  return null;
}

/** The specific IPC message when present; a named, action-appropriate default otherwise. */
export function submitFailureText(op: Operation, err: unknown): string {
  return messageOf(err) ?? NAMED[op];
}