import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";
import { useVisiblePolling } from "./useVisiblePolling";

export type SourceProblem = {
  queueItemId: number; mediaId: number; title: string; sourcePath: string; tdarrPath: string;
  reasonCode: "source-damaged" | "source-irregular"; summary: string; detail: string | null; action: string | null; failedAt: string;
};

export type SourceProblemsState = {
  /** True when the last read failed; the last list that was read stays in `items`. */
  failed: boolean;
  /** null until a list was read (and after the hook was switched off). */
  items: SourceProblem[] | null;
  /** Reads again; resolves false when the read failed. */
  reload: () => Promise<boolean>;
};

/**
 * The files whose problem lies in the source, from the read-only list `/api/operations/tdarr/source-problems`.
 * Polls every minute while visible and enabled, slower after failures. A failed refresh keeps the last list; off,
 * it forgets it and asks nothing. Shared by the Problemen tab of Verwerking and Te doen on Overzicht.
 */
export function useSourceProblems(enabled: boolean): SourceProblemsState {
  const [items, setItems] = useState<SourceProblem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const mounted = useRef(true);
  const latest = useRef(0);
  const reload = useCallback(async (): Promise<boolean> => {
    // A poll and a reload after an action can overlap: only the newest request may set the list.
    const request = ++latest.current;
    try {
      const response = await apiFetch("/api/operations/tdarr/source-problems");
      if (!response.ok) throw new Error("Bronproblemen onbekend");
      const next = await readApiJson<{ items: SourceProblem[] }>(response, "Bronproblemen onbekend");
      if (mounted.current && request === latest.current) { setItems(Array.isArray(next.items) ? next.items : []); setFailed(false); }
      return true;
    } catch {
      if (mounted.current && request === latest.current) setFailed(true);
      return false;
    }
  }, []);
  // A failed read rethrows to the poll, so an unreachable backend is asked less often (up to every two minutes).
  const poll = useCallback(async () => { if (!(await reload())) throw new Error("Bronproblemen onbekend"); }, [reload]);
  useEffect(() => {
    mounted.current = true;
    if (enabled) void reload();
    else { setItems(null); setFailed(false); }
    return () => { mounted.current = false; };
  }, [enabled, reload]);
  useVisiblePolling(poll, { enabled, intervalMs: 60000, maxIntervalMs: 120000 });
  return { failed, items: enabled ? items : null, reload };
}

/**
 * The number of those files: undefined while loading (or off), null when the last read failed, never 0 for unknown.
 * A list kept from an earlier read may stay on screen, but after a failed read its number is not confirmed any more.
 */
export function sourceProblemCount({ failed, items }: Pick<SourceProblemsState, "failed" | "items">): number | null | undefined {
  return failed ? null : items ? items.length : undefined;
}

export function useSourceProblemCount(enabled: boolean): number | null | undefined {
  const state = useSourceProblems(enabled);
  return enabled ? sourceProblemCount(state) : undefined;
}
