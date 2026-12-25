import { startTransition, useEffect, useRef, useState } from "react";

import { useVisiblePolling } from "./useVisiblePolling";
import { fetchSettingsShell } from "../lib/api";
import { persistShell, readCachedShell } from "../lib/shellCache";
import type { DashboardShellSnapshot } from "../lib/types";

const POLL_INTERVAL_MS = 15_000;
/** Ceiling of the backoff while the backend keeps failing (same order as the Tdarr poll). */
const POLL_MAX_INTERVAL_MS = 60_000;

type UseSettingsShellOptions = {
  enabled?: boolean;
  pollIntervalMs?: number;
};

type UseSettingsShellResult = {
  shell: DashboardShellSnapshot | null;
  error: string | null;
  loading: boolean;
  refreshing: boolean;
  refresh: () => Promise<void>;
};

export function useSettingsShell({ enabled = false, pollIntervalMs = POLL_INTERVAL_MS }: UseSettingsShellOptions = {}): UseSettingsShellResult {
  const [shell, setShell] = useState<DashboardShellSnapshot | null>(() => readCachedShell());
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const shellRef = useRef<DashboardShellSnapshot | null>(shell);
  const activeControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);
  const requestRunningRef = useRef(false);
  /** The message of the last load that failed, or null after a success; the poll rethrows it to back off. */
  const loadFailureRef = useRef<string | null>(null);
  /** The serialized shell on screen; an unchanged poll result then neither re-renders nor rewrites sessionStorage. */
  const serializedShellRef = useRef<string | null>(null);

  useEffect(() => {
    shellRef.current = shell;
  }, [shell]);

  async function loadSettingsShell(options: { background?: boolean } = {}): Promise<void> {
    if (!enabled) {
      return;
    }

    if (options.background === true && requestRunningRef.current) {
      return;
    }

    activeControllerRef.current?.abort();
    const controller = new AbortController();
    const requestId = activeRequestIdRef.current + 1;
    activeControllerRef.current = controller;
    activeRequestIdRef.current = requestId;
    requestRunningRef.current = true;

    const hasSnapshot = shellRef.current !== null;

    startTransition(() => {
      if (options.background === true && hasSnapshot) {
        setLoading(false);
      } else if (hasSnapshot) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
    });

    try {
      const payload = await fetchSettingsShell({ signal: controller.signal });

      if (controller.signal.aborted || activeRequestIdRef.current !== requestId) {
        return;
      }

      const serialized = JSON.stringify(payload);
      const unchanged = shellRef.current !== null && serializedShellRef.current === serialized;
      if (!unchanged) {
        serializedShellRef.current = serialized;
        try {
          persistShell(payload);
        } catch {
          // Storage quota should never block a successful lightweight refresh.
        }
      }

      loadFailureRef.current = null;
      startTransition(() => {
        if (!unchanged) setShell(payload);
        setError(null);
        setLoading(false);
        setRefreshing(false);
      });
    } catch (caughtError) {
      if (controller.signal.aborted || activeRequestIdRef.current !== requestId) {
        return;
      }

      const message = caughtError instanceof Error ? caughtError.message : "De instellingen konden niet worden geladen.";
      loadFailureRef.current = message;

      startTransition(() => {
        setError(message);
        setLoading(false);
        setRefreshing(false);
      });
    } finally {
      if (activeRequestIdRef.current === requestId) {
        requestRunningRef.current = false;
      }
    }
  }

  useEffect(() => {
    if (!enabled) {
      activeControllerRef.current?.abort();
      requestRunningRef.current = false;
      startTransition(() => {
        setLoading(false);
        setRefreshing(false);
      });
      return;
    }

    void loadSettingsShell();

    return () => {
      activeControllerRef.current?.abort();
      requestRunningRef.current = false;
    };
  }, [enabled]);

  // A failing backend is polled less often: the tick rethrows after the error state is set.
  useVisiblePolling(async () => {
    await loadSettingsShell({ background: true });
    if (loadFailureRef.current) throw new Error(loadFailureRef.current);
  }, { enabled, intervalMs: pollIntervalMs, maxIntervalMs: POLL_MAX_INTERVAL_MS });

  return {
    shell,
    error,
    loading,
    refreshing,
    refresh: loadSettingsShell,
  };
}
