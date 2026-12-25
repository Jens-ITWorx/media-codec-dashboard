import { useEffect, type RefObject } from "react";

/** A confirmation or other dialog that is open on the page: Escape belongs to it first. The one copy of this check. */
export function dialogOpen(): boolean {
  return document.querySelector('dialog[open], [role="dialog"]:not(dialog:not([open])), [role="alertdialog"]:not(dialog:not([open]))') !== null;
}

/** A field that uses Escape itself. */
function editable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches("input, textarea, select"));
}

/**
 * Escape closes a detail that is open in place. A dialog keeps its own Escape, and so does a field outside the detail
 * (a search clears itself); inside the detail Escape lets go.
 */
export function useEscapeClose(open: boolean, close: () => void, inside?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || dialogOpen()) return;
      if (editable(event.target) && !inside?.current?.contains(event.target as Node)) return;
      event.preventDefault();
      close();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, close, inside]);
}
