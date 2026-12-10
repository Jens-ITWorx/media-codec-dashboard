import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fetchLiveActivity, fetchTdarrWorkspace } from "../lib/api";
import type { LiveOperations, TdarrWorkspace } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";

const ACTIVITY_POLL_MS = 5_000;
// Between audit runs the activity has nothing new to show, and every read costs
// the backend a FUSE lookup (~1 s under load). A new run shows within 30 s.
const ACTIVITY_IDLE_POLL_MS = 30_000;
const TDARR_POLL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 12_000;

type ActivityPayload = Pick<LiveOperations, "generatedAt" | "audit">;

type LiveOperationsOptions = {
  /**
   * Whether the Tdarr workspace is polled as well. Only the routes that show it (Overzicht, Verwerking) need it;
   * Kwaliteit and Inzichten read the audit activity only. Defaults to `enabled`.
   */
  tdarr?: boolean;
};

export function useLiveOperations(enabled: boolean, { tdarr: tdarrWanted = true }: LiveOperationsOptions = {}) {
  const tdarrActive = enabled && tdarrWanted;
  const [activity, setActivity] = useState<ActivityPayload | null>(null);
  const [tdarr, setTdarr] = useState<TdarrWorkspace | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [tdarrError, setTdarrError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [lastSuccessfulAt, setLastSuccessfulAt] = useState<number | null>(null);
  const activityControllerRef = useRef<AbortController | null>(null);
  const tdarrControllerRef = useRef<AbortController | null>(null);
  const activityFlightRef = useRef<Promise<void> | null>(null);
  const tdarrFlightRef = useRef<Promise<void> | null>(null);
  const activityErrorRef = useRef<string | null>(null);
  const tdarrErrorRef = useRef<string | null>(null);

  const refreshActivity = useCallback(async () => {
    if (!enabled) return;
    if (activityFlightRef.current) return activityFlightRef.current;
    const controller = new AbortController();
    activityControllerRef.current = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    const request = fetchLiveActivity(controller.signal)
      .then((payload) => {
        if (controller.signal.aborted) return;
        setActivity(payload);
        activityErrorRef.current = null;
        setActivityError(null);
        setLastSuccessfulAt(Date.now());
      })
      .catch((caught) => {
        if (!controller.signal.aborted || timedOut) {
          const message = timedOut
            ? `Live activiteit reageert niet binnen ${REQUEST_TIMEOUT_MS / 1_000} seconden`
            : caught instanceof Error ? caught.message : "Live activiteit is niet beschikbaar";
          activityErrorRef.current = message;
          setActivityError(message);
        }
      })
      .finally(() => {
        window.clearTimeout(timeout);
        if (activityControllerRef.current === controller) {
          activityControllerRef.current = null;
          activityFlightRef.current = null;
          setLoading(false);
        }
      });
    activityFlightRef.current = request;
    return request;
  }, [enabled]);

  const refreshTdarr = useCallback(async () => {
    if (!tdarrActive) return;
    if (tdarrFlightRef.current) return tdarrFlightRef.current;
    const controller = new AbortController();
    tdarrControllerRef.current = controller;
    const request = fetchTdarrWorkspace(controller.signal)
      .then((payload) => {
        if (controller.signal.aborted) return;
        setTdarr(payload);
        tdarrErrorRef.current = null;
        setTdarrError(null);
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          const message = caught instanceof Error ? caught.message : "De Tdarr-status is niet beschikbaar";
          tdarrErrorRef.current = message;
          setTdarrError(message);
        }
      })
      .finally(() => {
        if (tdarrControllerRef.current === controller) {
          tdarrControllerRef.current = null;
          tdarrFlightRef.current = null;
        }
      });
    tdarrFlightRef.current = request;
    return request;
  }, [tdarrActive]);

  const refresh = useCallback(async () => {
    await Promise.all([refreshActivity(), refreshTdarr()]);
  }, [refreshActivity, refreshTdarr]);

  useEffect(() => {
    if (!enabled) {
      activityControllerRef.current?.abort();
      activityFlightRef.current = null;
      setLoading(false);
      return;
    }
    setLoading(activity === null);
    void refreshActivity();
    return () => {
      activityControllerRef.current?.abort();
    };
  }, [enabled, refreshActivity]);

  // Tdarr has its own lifecycle, so moving between Overzicht and Kwaliteit starts or stops only the Tdarr reads and
  // does not restart the activity request.
  useEffect(() => {
    if (!tdarrActive) {
      tdarrControllerRef.current?.abort();
      tdarrControllerRef.current = null;
      tdarrFlightRef.current = null;
      return;
    }
    void refreshTdarr();
    return () => {
      tdarrControllerRef.current?.abort();
      tdarrControllerRef.current = null;
      tdarrFlightRef.current = null;
    };
  }, [tdarrActive, refreshTdarr]);

  const pollActivity = useCallback(async () => {
    await refreshActivity();
    if (activityErrorRef.current) throw new Error(activityErrorRef.current);
  }, [refreshActivity]);
  const pollTdarr = useCallback(async () => {
    await refreshTdarr();
    if (tdarrErrorRef.current) throw new Error(tdarrErrorRef.current);
  }, [refreshTdarr]);

  const auditRunning = activity?.audit?.status === "running";
  useVisiblePolling(pollActivity, { enabled, intervalMs: auditRunning ? ACTIVITY_POLL_MS : ACTIVITY_IDLE_POLL_MS, maxIntervalMs: 40_000 });
  useVisiblePolling(pollTdarr, { enabled: tdarrActive, intervalMs: TDARR_POLL_MS, maxIntervalMs: 60_000 });

  // A stable object between renders, so consumers memoising on `live` do not recompute on unrelated state changes.
  const data = useMemo<LiveOperations | null>(() => (activity ? { ...activity, tdarr } : null), [activity, tdarr]);
  // Where Tdarr is not read, an old Tdarr error is not current and does not colour the page-header health.
  const error = activityError ?? (tdarrActive ? tdarrError : null);
  const stale = enabled && !loading && (lastSuccessfulAt === null || activityError !== null);
  return { data, error, loading, lastSuccessfulAt, stale, refresh };
}
