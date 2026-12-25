import { useCallback, useState } from "react";

import { LIBRARY_VIEW_KEY, type LibraryView } from "../lib/libraryRegiePresentation";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(LIBRARY_VIEW_KEY);
  } catch {
    return null;
  }
}

/**
 * The library view the operator chose last, as stored (old values included): every route reads it with
 * `normalizeLibraryView`. Storage that is full or unavailable never stops the switch.
 */
export function useLibraryView(): [string | null, (view: LibraryView) => void] {
  const [stored, setStored] = useState(readStored);
  const choose = useCallback((view: LibraryView) => {
    setStored(view);
    try {
      window.localStorage.setItem(LIBRARY_VIEW_KEY, view);
    } catch {
      /* The view remains usable when browser storage is unavailable. */
    }
  }, []);
  return [stored, choose];
}
