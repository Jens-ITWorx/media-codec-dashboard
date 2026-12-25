import { useCallback, useEffect, useRef, useState } from "react";

import { fetchLedger } from "../lib/api";
import type { LedgerItem, LedgerPayload } from "../lib/types";
import { useCandidates, type CandidatePreview } from "./useCandidates";
import { useVisiblePolling } from "./useVisiblePolling";

/** The finished half of the Overzicht shelf: the eight most recent proven conversions. */
export const OVERVIEW_LEDGER_QUERY = { outcome: "converted", sort: "completed", direction: "desc", limit: 48, offset: 0 } as const;
const POLL_INTERVAL_MS = 60_000;

export type OverviewShelfSources = {
  /** The last ledger answer, newest first; null until the first answer. */
  ledger: LedgerItem[] | null;
  /** The last ledger read failed; the last answer (if any) stays. */
  ledgerFailed: boolean;
  /** The ledger's totals over every proven conversion (the query filters on outcome only); null until known. */
  ledgerSummary: NonNullable<LedgerPayload["summary"]> | null;
  retryLedger: () => void;
  candidates: CandidatePreview | null;
  /** No candidates answer yet, the read failed, or only the last (stale) answer is left: what follows the queue is unknown. */
  candidatesUnknown: boolean;
};

/**
 * What the Overzicht shelf reads besides the live Tdarr state: the finished conversions from the ledger and the
 * candidates that follow the queue. Both are read only while Overzicht is open and the tab is visible.
 */
export function useOverviewShelf(enabled: boolean): OverviewShelfSources {
  const [ledger, setLedger] = useState<LedgerItem[] | null>(null);
  const [ledgerFailed, setLedgerFailed] = useState(false);
  const [ledgerSummary, setLedgerSummary] = useState<OverviewShelfSources["ledgerSummary"]>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const candidates = useCandidates(enabled);

  const load = useCallback(async (mode: "user" | "poll"): Promise<boolean> => {
    // A background tick never cancels a running read.
    if (mode === "poll" && controllerRef.current) return true;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const payload = await fetchLedger({ ...OVERVIEW_LEDGER_QUERY }, controller.signal);
      if (controller.signal.aborted) return true;
      setLedger(Array.isArray(payload.items) ? payload.items : []);
      const summary = payload.summary;
      setLedgerSummary(summary && Number.isFinite(summary.savedBytes) && Number.isFinite(summary.verifiedConversions) ? summary : null);
      setLedgerFailed(false);
      return true;
    } catch {
      if (controller.signal.aborted) return true;
      setLedgerFailed(true);
      return false;
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    void load("user");
    return () => { controllerRef.current?.abort(); controllerRef.current = null; };
  }, [enabled, load]);
  const poll = useCallback(async () => { if (!(await load("poll"))) throw new Error("Afgeronde omzettingen niet beschikbaar"); }, [load]);
  useVisiblePolling(poll, { enabled, intervalMs: POLL_INTERVAL_MS, maxIntervalMs: 2 * POLL_INTERVAL_MS });
  const retryLedger = useCallback(() => { void load("user"); }, [load]);

  const candidatesUnknown = candidates.data === null || candidates.error || candidates.stale;
  return { ledger, ledgerFailed, ledgerSummary, retryLedger, candidates: candidates.data, candidatesUnknown };
}
