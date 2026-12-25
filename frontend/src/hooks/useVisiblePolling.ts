import { useEffect, useRef } from "react";

type VisiblePollingOptions = {
  enabled: boolean;
  intervalMs: number;
  /**
   * When set, consecutive failures double the wait up to this ceiling. A
   * backend that is merely slow then stops being hammered at full rate.
   */
  maxIntervalMs?: number;
};

/**
 * Polls only while the document is visible, so a forgotten background tab stops
 * generating load, and refreshes immediately when the tab is opened again.
 */
export function useVisiblePolling(
  onTick: () => Promise<unknown> | unknown,
  { enabled, intervalMs, maxIntervalMs }: VisiblePollingOptions,
): void {
  const onTickRef = useRef(onTick);

  useEffect(() => {
    onTickRef.current = onTick;
  }, [onTick]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;
    let running = false;

    const wait = () => {
      if (maxIntervalMs == null || failures === 0) return intervalMs;
      return Math.min(maxIntervalMs, intervalMs * 2 ** failures);
    };

    const schedule = () => {
      if (cancelled || document.hidden) return;
      timer = window.setTimeout(run, wait());
    };

    const run = async () => {
      if (cancelled || running || document.hidden) return;
      running = true;
      try {
        await onTickRef.current();
        failures = 0;
      } catch {
        failures += 1;
      } finally {
        running = false;
        schedule();
      }
    };

    const onVisibilityChange = () => {
      if (timer != null) window.clearTimeout(timer);
      if (!document.hidden) void run();
    };

    schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      if (timer != null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, intervalMs, maxIntervalMs]);
}
