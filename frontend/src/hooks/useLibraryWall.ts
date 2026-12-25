import { useCallback, useEffect, useRef, useState } from "react";
import { fetchLibraryWall } from "../lib/api";
import type { LibraryWallPayload } from "../lib/types";
import { useVisiblePolling } from "./useVisiblePolling";

/** Same cadence as the shell's frontendPollMs default. */
const POLL_INTERVAL_MS = 15_000;

export function useLibraryWall(): {
  data: LibraryWallPayload | null;
  error: string | null;
  isLoading: boolean;
  retry: () => void;
} {
  const [data, setData] = useState<LibraryWallPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const dataRef = useRef<LibraryWallPayload | null>(null);
  const controller = useRef<AbortController | null>(null);

  // A newer request replaces a running one. On a failure the last good wall stays in `data`.
  const load = useCallback(async () => {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    if (!dataRef.current) setIsLoading(true);
    try {
      const result = await fetchLibraryWall(next.signal);
      if (next.signal.aborted) return;
      dataRef.current = result;
      setData(result);
      setError(null);
    } catch (caught) {
      if (next.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "De wand kon niet worden opgemeten");
    } finally {
      if (controller.current === next) controller.current = null;
      if (!next.signal.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [load]);

  useVisiblePolling(() => {
    if (controller.current) return;
    return load();
  }, { enabled: true, intervalMs: POLL_INTERVAL_MS });

  const retry = useCallback(() => {
    void load();
  }, [load]);

  return { data, error, isLoading, retry };
}
