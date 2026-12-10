import { useCallback, useEffect, useRef, useState } from "react";
import { fetchStatistics } from "../lib/api";
import type { StatisticsPayload } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";
import { useVisibleWarmup } from "./useVisibleWarmup";

const POLL_INTERVAL_MS = 30_000;
/** Ceiling of the backoff while Inzichten keeps failing. */
const POLL_MAX_INTERVAL_MS = 120_000;

export function useStatistics(enabled: boolean) {
  const [data, setData] = useState<StatisticsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const dataRef = useRef<StatisticsPayload | null>(null);
  const controller = useRef<AbortController | null>(null);
  /** True after the latest request failed; the poll rethrows it so the backoff engages. */
  const failedRef = useRef(false);

  // Only an operator's "Vernieuwen" shows `refreshing`; a background tick refreshes silently, so the button does
  // not flicker disabled every 30 s. A tick does not cancel a request that is still running.
  const load = useCallback(async (mode: "user" | "background") => {
    if (!enabled) return;
    if (mode === "background" && controller.current) return;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    if (!dataRef.current) setLoading(true);
    else if (mode === "user") setRefreshing(true);
    try {
      const result = await fetchStatistics(next.signal);
      if (next.signal.aborted) return;
      failedRef.current = false;
      dataRef.current = result;
      setData(result);
      setError(null);
    } catch (caught) {
      if (next.signal.aborted) return;
      failedRef.current = true;
      setError(caught instanceof Error ? caught.message : "Inzichten zijn niet beschikbaar");
    } finally {
      if (controller.current === next) controller.current = null;
      if (!next.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [enabled]);

  const refresh = useCallback(() => load("user"), [load]);

  useEffect(() => {
    if (!enabled) return;
    void load("background");
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [enabled, load]);

  // The backend serves a persisted snapshot immediately and refreshes stale
  // aggregates in a worker. Warm that cheap snapshot shortly after startup so
  // opening Inzichten normally becomes a paint-only route transition instead
  // of a request + render waterfall. Hidden tabs resume through the shared
  // visibility-aware warmup lifecycle without consuming an attempt.
  useVisibleWarmup({
    enabled: !enabled,
    ready: data !== null,
    initialDelayMs: 1_200,
    warm: async (signal) => {
      if (dataRef.current) return true;
      const result = await fetchStatistics(signal);
      if (signal.aborted || dataRef.current) return true;
      dataRef.current = result;
      setData(result);
      return true;
    },
  });

  // The error stays on screen as before; the tick rethrows it so a failing backend is polled less often.
  useVisiblePolling(async () => {
    await load("background");
    if (failedRef.current) throw new Error("Inzichten zijn niet beschikbaar");
  }, { enabled, intervalMs: POLL_INTERVAL_MS, maxIntervalMs: POLL_MAX_INTERVAL_MS });

  // A stale snapshot remains useful while its worker refresh runs. Re-check at
  // a calm cadence so a completed rebuild appears within a few seconds without
  // hammering the API every 1.2 seconds for a potentially 30-second worker.
  // Depending on the payload object (not only its primitive cache flags) makes
  // a still-refreshing response schedule the next bounded join.
  useEffect(() => {
    if (!enabled || !data?.cache?.refreshing) return;
    const timer = window.setTimeout(() => void load("background"), 3_500);
    return () => window.clearTimeout(timer);
  }, [data, enabled, load]);

  return { data, error, loading, refreshing, refresh };
}
