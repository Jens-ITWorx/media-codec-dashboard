import { useCallback, useEffect, useRef, useState } from "react";

/** After this long without a new snapshot the control shows the signal as it is, also when the refresh failed. */
const AWAIT_MAX_MS = 20_000;

/**
 * A short pending state for a control that changed the system: from a confirmed action until the next snapshot of
 * the signal arrives. The control keeps no copy of the new state; it waits and then shows what the signal says.
 * `begin(key)` starts the wait for one control (a node id, for instance); `pendingKey` names it while it lasts.
 */
export function useAwaitingSignal(snapshot: unknown): { pendingKey: string | null; begin: (key?: string) => void } {
  const [waiting, setWaiting] = useState<{ key: string; snapshot: unknown } | null>(null);
  // The snapshot at the moment the action is confirmed, not when it was clicked: a poll may land in between.
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; }, [snapshot]);
  const pendingKey = waiting !== null && waiting.snapshot === snapshot ? waiting.key : null;
  useEffect(() => {
    if (pendingKey === null) return;
    const timer = window.setTimeout(() => setWaiting(null), AWAIT_MAX_MS);
    return () => window.clearTimeout(timer);
  }, [pendingKey]);
  const begin = useCallback((key = "") => setWaiting({ key, snapshot: latest.current }), []);
  return { pendingKey, begin };
}
