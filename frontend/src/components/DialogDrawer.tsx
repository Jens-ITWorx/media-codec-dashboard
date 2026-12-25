import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";

import { DRAWER_HISTORY_KEY, isDrawerHistoryState } from "../lib/drawerHistory";

const FOCUSABLE = [
  "summary",
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

let drawerSequence = 0;

/** True when the current history entry is the one this drawer pushed. */
function ownsHistoryEntry(token: string): boolean {
  return isDrawerHistoryState(window.history.state, token);
}

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((element) => !element.hasAttribute("hidden") && element.getAttribute("aria-hidden") !== "true");
}

export function DialogDrawer({
  children,
  className = "processing-management-drawer",
  id,
  labelledBy,
  onClose,
  open,
  returnFocusRef,
}: {
  children: ReactNode;
  /** The look: a drawer at the right edge by default; the search dialog stands in the middle. */
  className?: string;
  id: string;
  labelledBy: string;
  onClose: () => void;
  open: boolean;
  returnFocusRef: RefObject<HTMLElement>;
}) {
  const drawerRef = useRef<HTMLElement>(null);
  // Callers pass `onClose` inline, so it is a new function on every render of the parent (each poll). The effect
  // below must not run again for that: it would move focus and scroll back to the first control while the operator
  // is reading or typing. Escape reads the latest function from this ref instead.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  useEffect(() => {
    if (!open) return;
    const root = document.getElementById("root");
    const previousOverflow = document.body.style.overflow;
    root?.setAttribute("inert", "");
    document.body.style.overflow = "hidden";
    const initialFocus = drawerRef.current?.querySelector<HTMLElement>("[data-dialog-initial-focus]")
      ?? drawerRef.current;
    initialFocus?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusable = getFocusable(drawerRef.current);
      if (focusable.length === 0) {
        event.preventDefault();
        drawerRef.current.focus();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      root?.removeAttribute("inert");
      document.body.style.overflow = previousOverflow;
      returnFocusRef.current?.focus();
    };
  }, [open, returnFocusRef]);

  // The phone's Back button closes the drawer instead of leaving the page. Opening adds one entry on the same address
  // (the app's own popstate handler then reads the same route and filters); Back pops it and only closes. A normal
  // close takes the entry away again, unless something else (a navigation) already moved on from it.
  useEffect(() => {
    if (!open) return;
    const token = `${id}:${++drawerSequence}`;
    const previousState: unknown = window.history.state;
    const base = typeof previousState === "object" && previousState !== null ? previousState : {};
    window.history.pushState({ ...base, [DRAWER_HISTORY_KEY]: token }, "", window.location.href);
    // A plain link inside the drawer that the app does not handle itself (a page load or an anchor) first takes the
    // drawer's entry away and then goes where it points, so Back afterwards returns to the page in one step.
    let leavingTo: string | null = null;
    const handlePopState = () => {
      if (ownsHistoryEntry(token)) return;
      onCloseRef.current();
      if (leavingTo !== null) {
        const destination = leavingTo;
        leavingTo = null;
        window.location.assign(destination);
      }
    };
    // Listened for on the document, after React: a link whose click handler already navigated is left alone.
    const handleLinkClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!anchor || !drawerRef.current?.contains(anchor) || anchor.hasAttribute("download")) return;
      if (anchor.target && anchor.target !== "_self") return;
      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || !ownsHistoryEntry(token)) return;
      event.preventDefault();
      leavingTo = destination.href;
      window.history.back();
    };
    window.addEventListener("popstate", handlePopState);
    document.addEventListener("click", handleLinkClick);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      document.removeEventListener("click", handleLinkClick);
      // Deferred, so a drawer that re-opens at once (React's development double effect) keeps its new entry.
      window.setTimeout(() => {
        if (ownsHistoryEntry(token)) window.history.back();
      }, 0);
    };
  }, [id, open]);

  if (!open) return null;
  return createPortal(
    <>
      {/* A tap beside the drawer closes it, like Escape; it never confirms or starts anything. */}
      <div aria-hidden="true" className="dialog-drawer-backdrop" onClick={() => onCloseRef.current()} />
      <aside
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={className}
        id={id}
        ref={drawerRef}
        role="dialog"
        tabIndex={-1}
      >
        {children}
      </aside>
    </>,
    document.body,
  );
}
