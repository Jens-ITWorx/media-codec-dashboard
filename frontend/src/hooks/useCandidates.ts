import { useCallback, useEffect, useRef, useState } from "react";

import { apiFetch, readApiJson } from "../lib/auth";
import { useVisiblePolling } from "./useVisiblePolling";

/** The next files the automatic selection would pick (`/api/operations/tdarr/automation/candidates`), before Tdarr's own check. */
export type CandidatePreview = {
  checkedAt: string;
  totalEligible: number;
  excludedUncertain: number;
  items: Array<{ mediaId: number; title: string; secondaryTitle?: string | null; codec: string; sourceTier: string; sizeBytes: number | null; rank: number; reason: string; posterUrl?: string | null }>;
};

export type CandidatesState = { data: CandidatePreview | null; loading: boolean; error: boolean; stale: boolean; refresh: () => void };

/**
 * Reads the candidates once and then every minute while the tab is visible. An explicit refresh shows the busy state
 * and, on failure, removes the candidates (the preview must not pass for current after the operator asked for a fresh
 * one). A background tick is silent: it does not toggle the busy state, does not cancel a running request and keeps
 * the last candidates, marked stale, when it fails.
 */
export function useCandidates(enabled: boolean): CandidatesState {
  const [data, setData] = useState<CandidatePreview | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(false);
  const [stale, setStale] = useState(false);
  const currentRequest = useRef<AbortController | null>(null);
  const hasData = useRef(false);
  const load = useCallback(async (mode: "user" | "background" = "user"): Promise<boolean> => {
    const background = mode === "background";
    if (background && currentRequest.current) return true;
    currentRequest.current?.abort();
    const controller = new AbortController();
    currentRequest.current = controller;
    if (!background || !hasData.current) setLoading(true);
    try {
      const response = await apiFetch("/api/operations/tdarr/automation/candidates", { signal: controller.signal });
      if (!response.ok) throw new Error("Kandidaten niet beschikbaar");
      const next = await readApiJson<CandidatePreview>(response, "Kandidaten niet beschikbaar");
      if (!Array.isArray(next.items) || !Number.isFinite(next.totalEligible) || !Number.isFinite(next.excludedUncertain)
        || !Number.isFinite(Date.parse(next.checkedAt))) throw new Error("Kandidatenantwoord is onvolledig");
      if (!controller.signal.aborted) { hasData.current = true; setData(next); setError(false); setStale(false); }
      return true;
    } catch {
      if (controller.signal.aborted) return true;
      if (background && hasData.current) setStale(true);
      else { hasData.current = false; setData(null); setError(true); setStale(false); }
      return false;
    } finally {
      if (currentRequest.current === controller) currentRequest.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    void load();
    return () => { currentRequest.current?.abort(); currentRequest.current = null; };
  }, [enabled, load]);
  // A failed tick rethrows to the poll, so an unreachable backend is asked less often (up to every two minutes).
  const poll = useCallback(async () => { if (!(await load("background"))) throw new Error("Kandidaten niet beschikbaar"); }, [load]);
  useVisiblePolling(poll, { enabled, intervalMs: 60000, maxIntervalMs: 120000 });
  const refresh = useCallback(() => { void load("user"); }, [load]);
  return { data, loading, error, stale, refresh };
}
