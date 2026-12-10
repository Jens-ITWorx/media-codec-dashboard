import { useEffect, useRef } from "react";

const NO_RETRY_DELAYS: readonly number[] = [];

export type VisibleWarmupOptions = {
  enabled: boolean;
  ready?: boolean;
  initialDelayMs: number;
  resetKey?: string;
  retryDelaysMs?: readonly number[];
  warm: (signal: AbortSignal) => Promise<boolean | void> | boolean | void;
};

/**
 * Run bounded, best-effort preload work only while the document is visible.
 *
 * A timer that fires in a background tab is not counted as an attempt. The
 * warmup resumes immediately on the next visibilitychange. Returning `false`
 * requests another attempt using the configured retry delays; any other return
 * value completes the warmup. Errors are treated as retryable while budget
 * remains and are deliberately not surfaced because this hook only performs
 * opportunistic preloading.
 *
 * `resetKey` is part of the lifecycle identity. Changing it aborts an in-flight
 * warmup and restarts the bounded budget, which prevents a late response for an
 * old filter/query from becoming the cached projection for a newer request.
 */
export function useVisibleWarmup({
  enabled,
  ready = false,
  initialDelayMs,
  resetKey = "",
  retryDelaysMs = NO_RETRY_DELAYS,
  warm,
}: VisibleWarmupOptions): void {
  const warmRef = useRef(warm);

  useEffect(() => {
    warmRef.current = warm;
  }, [warm]);

  useEffect(() => {
    if (!enabled || ready) return;

    const controller = new AbortController();
    let active = true;
    let attempt = 0;
    let running = false;
    let timer = 0;
    const maximumAttempts = 1 + retryDelaysMs.length;

    function stop() {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }

    function schedule(delayMs: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), delayMs);
    }

    async function run() {
      if (!active || controller.signal.aborted || ready || running) return;
      if (document.hidden) return;

      running = true;
      attempt += 1;
      let completed: boolean;
      try {
        completed = (await warmRef.current(controller.signal)) !== false;
      } catch {
        completed = false;
      } finally {
        running = false;
      }

      if (!active || controller.signal.aborted) return;
      if (completed || attempt >= maximumAttempts) {
        stop();
        return;
      }

      schedule(retryDelaysMs[attempt - 1] ?? 0);
    }

    function onVisibilityChange() {
      if (!document.hidden) void run();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    schedule(initialDelayMs);

    return () => {
      active = false;
      stop();
      controller.abort();
    };
  }, [enabled, initialDelayMs, ready, resetKey, retryDelaysMs]);
}
