import { useEffect, useState } from "react";

/**
 * Returns `value` once it has stopped changing for `delayMs`. While `active` is
 * false the value passes straight through, and becoming active never starts
 * with a stale value: a route that opens with a new search asks for it at once.
 */
export function useDebouncedValue<T>(value: T, delayMs: number, active = true): T {
  const [debounced, setDebounced] = useState(value);
  const [wasActive, setWasActive] = useState(active);

  if (wasActive !== active) {
    setWasActive(active);
    if (active) setDebounced(value);
  }

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [active, delayMs, value]);

  return active ? debounced : value;
}
