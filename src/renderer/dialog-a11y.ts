import { useEffect, useRef } from 'react';

/**
 * Shared dialog accessibility helpers (issue #34): move keyboard focus into
 * a dialog when it opens, keep Tab focus-trapped inside it, close it on
 * Escape, and restore focus to the element that had focus before it opened.
 *
 * Used by both JobsModal and the ApplyPanel review dialog so keyboard and
 * screen-reader users are never left wondering where focus went.
 */

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
}

/**
 * Ref hook for a dialog element (the one carrying role="dialog").
 * `open` should be true while the dialog is mounted; `onClose` (usually the
 * Escape/dismiss path) is optional — a dialog without it still traps focus
 * and restores focus on close.
 */
export function useDialogA11y(
  open: boolean,
  onClose?: () => void
): React.RefObject<HTMLDivElement> {
  const ref = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    prevFocus.current = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (!el) return undefined;

    // Initial focus: first focusable control (or the dialog itself).
    const items = focusableIn(el);
    (items[0] ?? el).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
        return;
      }
      if (e.key === 'Tab') {
        const current = focusableIn(el);
        if (current.length === 0) return;
        const first = current[0];
        const last = current[current.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      // Only restore focus if this dialog element still owns focus or a
      // descendant of it; otherwise the user has already moved elsewhere.
      const active = document.activeElement;
      if (prevFocus.current && (active === el || (active instanceof Node && el.contains(active)))) {
        prevFocus.current.focus();
      }
    };
  }, [open, onClose]);

  return ref;
}
