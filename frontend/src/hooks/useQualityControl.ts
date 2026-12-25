import { useCallback, useEffect, useRef, useState } from "react";

import { fetchQualityControl } from "../lib/api";
import type { QualityControlWorkspace } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";

const QUALITY_REFRESH_MS = 45_000;

export function useQualityControl(enabled: boolean) {
  const [data, setData] = useState<QualityControlWorkspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSuccessfulAt, setLastSuccessfulAt] = useState<number | null>(null);
  const dataRef = useRef<QualityControlWorkspace | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  /** True after the latest request failed; the poll rethrows it so the backoff engages. */
  const failedRef = useRef(false);

  /** `force` starts a new read even when one is under way: that one may have left before a change the operator made. */
  const refresh = useCallback(async (options: { background?: boolean; force?: boolean } = {}) => {
    if (!enabled) return;
    if (inFlightRef.current) {
      if (!options.force) return inFlightRef.current;
      controllerRef.current?.abort();
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    if (!dataRef.current) setLoading(true);
    else if (!options.background) setRefreshing(true);

    const request = fetchQualityControl(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        failedRef.current = false;
        dataRef.current = next;
        setData(next);
        setError(null);
        setLastSuccessfulAt(Date.now());
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        failedRef.current = true;
        setError(caught instanceof Error ? caught.message : "De kwaliteitscontrole kon niet worden geladen");
      })
      .finally(() => {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          inFlightRef.current = null;
          if (!controller.signal.aborted) {
            setLoading(false);
            setRefreshing(false);
          }
        }
      });
    inFlightRef.current = request;
    return request;
  }, [enabled]);

  useEffect(() => {
    if (!enabled) {
      controllerRef.current?.abort();
      controllerRef.current = null;
      inFlightRef.current = null;
      setLoading(false);
      setRefreshing(false);
      return;
    }
    void refresh();
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      inFlightRef.current = null;
    };
  }, [enabled, refresh]);

  // The error stays on screen as before; the tick rethrows it so a failing backend is polled less often.
  useVisiblePolling(async () => {
    await refresh({ background: true });
    if (failedRef.current) throw new Error("De kwaliteitscontrole kon niet worden geladen");
  }, {
    enabled,
    intervalMs: QUALITY_REFRESH_MS,
    maxIntervalMs: 90_000,
  });

  return {
    data,
    error,
    loading,
    refreshing,
    lastSuccessfulAt,
    stale: enabled && data !== null && error !== null,
    refresh,
  };
}
