import { useEffect, useRef } from "react";

import { readWorkspacePreferences, updateWorkspacePreference } from "../lib/preferences";
import { readMotionAllowed } from "./useMotionAllowed";

const TYPING = "input,textarea,select,[contenteditable=true],[role=textbox]";

const dialogOpen = (): boolean => document.querySelector("dialog[open],[aria-modal=true]") !== null;

/**
 * The shortcuts of the shell (De plank): M motion, C contrast, L light, "/" and Ctrl/Cmd+K search. Nothing happens
 * while a dialog is open, the search dialog included. M, C, L and "/" also wait while typing and with Ctrl, Alt or Cmd
 * held; Shift only counts for "/", which many keyboards (AZERTY) type with it. Ctrl/Cmd+K is a chord, so it also works
 * from a field. Escape is not handled here: the shelf and the dialogs own it. Every key reads the stored state at that
 * moment.
 */
export function useShellKeys(onSearch: () => void): void {
  // The shell passes a new function on every render; the listener reads the latest one.
  const search = useRef(onSearch);
  useEffect(() => { search.current = onSearch; });

  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || dialogOpen()) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        search.current();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.shiftKey && event.key !== "/") return;
      const target = event.target;
      if (target instanceof Element && target.closest(TYPING)) return;
      const key = event.key.toLowerCase();
      const current = readWorkspacePreferences();
      if (key === "m") updateWorkspacePreference("motion", readMotionAllowed() ? "reduced" : "full");
      else if (key === "c") updateWorkspacePreference("contrast", current.contrast === "high" ? "standard" : "high");
      else if (key === "l") updateWorkspacePreference("light", current.light === "off" ? "on" : "off");
      else if (key === "/") search.current();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
}
