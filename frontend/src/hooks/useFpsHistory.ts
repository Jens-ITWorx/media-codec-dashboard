import { useEffect, useState } from "react";

/** How many reads the sparkline keeps: at a 15 s poll, about a quarter of an hour. */
const SAMPLES = 60;
/** Shared between Overzicht and Verwerking, so switching screens keeps the line that was already drawn. */
const store = new Map<string, number[]>();

/**
 * The frames per second Tdarr reported for one running task, one sample per live read. Only measured values are
 * kept; a read without fps adds nothing. The history belongs to the task (`key`): a new task starts a new line.
 */
export function useFpsHistory(key: string | null, fps: number | null | undefined, readAt: string | null | undefined): number[] {
  const [samples, setSamples] = useState<number[]>(() => (key ? store.get(key) ?? [] : []));
  useEffect(() => {
    if (!key) { setSamples([]); return; }
    const known = store.get(key) ?? [];
    const next = fps != null && Number.isFinite(fps) && fps > 0 ? [...known, fps].slice(-SAMPLES) : known;
    if (store.size > 8 && !store.has(key)) store.clear();
    store.set(key, next);
    setSamples(next);
  }, [key, fps, readAt]);
  return samples;
}
