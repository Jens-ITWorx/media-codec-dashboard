import { useCallback, useEffect, useSyncExternalStore } from "react";
import { neutralSpine, pickSpineColor, shelfSpine, type SpineColor } from "../lib/spineColor";

const STORAGE_KEY = "media-fidelity:spine-colors";
/** More than all films and series on the wall together, so the whole wall keeps its colours. */
const MAX_STORED = 3000;
/** At most this many posters load at a time, over all shelves on the page together. */
const MAX_PARALLEL = 4;
/** A poster that has not answered by then frees its place; it is tried once more at the back of the queue (the
    artwork proxy can be slow under load), and counts as failed after a second time out: neutral, never stored. */
const LOAD_TIMEOUT_MS = 8_000;
/** Colours that came in close together are written to storage in one go. */
const WRITE_DELAY_MS = 500;
const SAMPLE_WIDTH = 16;
const SAMPLE_HEIGHT = 24;
const HEX = /^#[0-9a-f]{6}$/i;

type Entry = [string, string];

function readStored(): Map<string, string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return new Map();
    const entries = parsed.filter(
      (entry): entry is Entry =>
        Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" && HEX.test(entry[1]),
    );
    return new Map(entries.slice(-MAX_STORED));
  } catch {
    return new Map();
  }
}

function sampleColor(image: HTMLImageElement): SpineColor | null {
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_WIDTH;
  canvas.height = SAMPLE_HEIGHT;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT);
  return pickSpineColor(context.getImageData(0, 0, SAMPLE_WIDTH, SAMPLE_HEIGHT).data);
}

type Load = SpineColor | null | "timeout";

function loadColor(url: string): Promise<Load> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (color: Load) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(color);
    };
    try {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        try {
          finish(sampleColor(image));
        } catch {
          finish(null);
        }
      };
      image.onerror = () => finish(null);
      timer = setTimeout(() => {
        image.onload = null;
        image.onerror = null;
        finish("timeout");
      }, LOAD_TIMEOUT_MS);
      image.src = url;
    } catch {
      finish(null);
    }
  });
}

/*
 * One loader for the whole page: one queue, one count of loads in flight, one map of colours in memory and one writer
 * to storage. Every Shelf (Bibliotheek renders many) asks it for the posters it shows; together they never load more
 * than MAX_PARALLEL at a time and never overwrite each other's colours.
 */
let colors: Map<string, string> | null = null;
let version = 0;
let active = 0;
/** Bumped by a reset, so a load that was in flight before it does not count against the fresh state. */
let generation = 0;
const queue: string[] = [];
const queued = new Set<string>();
const loading = new Set<string>();
/** Posters that failed or timed out this session: neutral, not tried again until the page reloads. */
const failed = new Set<string>();
/** Posters that timed out once and were put back in the queue for their one retry. */
const retried = new Set<string>();
/** How many mounted shelves want each poster; a queued poster nobody wants any more is dropped. */
const wanted = new Map<string, number>();
const listeners = new Set<() => void>();
let writeTimer: ReturnType<typeof setTimeout> | null = null;

function memory(): Map<string, string> {
  colors ??= readStored();
  return colors;
}

function flush(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  if (!colors) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...colors.entries()]));
  } catch {
    // Full or blocked storage: the colours simply are not remembered.
  }
}

function scheduleWrite(): void {
  if (writeTimer === null) writeTimer = setTimeout(flush, WRITE_DELAY_MS);
}

if (typeof window !== "undefined") window.addEventListener("pagehide", flush);

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function pump(): void {
  while (active < MAX_PARALLEL && queue.length > 0) {
    const url = queue.shift()!;
    queued.delete(url);
    active += 1;
    loading.add(url);
    const started = generation;
    void loadColor(url).then((color) => {
      if (started !== generation) return;
      active -= 1;
      loading.delete(url);
      if (color === "timeout" && !retried.has(url) && wanted.has(url)) {
        retried.add(url);
        queued.add(url);
        queue.push(url);
      } else if (color && color !== "timeout") {
        const all = memory();
        all.delete(url);
        all.set(url, color.background);
        while (all.size > MAX_STORED) all.delete(all.keys().next().value!);
        scheduleWrite();
        notify();
      } else {
        failed.add(url);
      }
      pump();
    });
  }
}

function want(urls: string[]): void {
  const all = memory();
  for (const url of urls) {
    wanted.set(url, (wanted.get(url) ?? 0) + 1);
    if (all.has(url) || queued.has(url) || loading.has(url) || failed.has(url)) continue;
    queued.add(url);
    queue.push(url);
  }
  pump();
}

function release(urls: string[]): void {
  for (const url of urls) {
    const count = (wanted.get(url) ?? 0) - 1;
    if (count > 0) {
      wanted.set(url, count);
      continue;
    }
    wanted.delete(url);
    if (queued.delete(url)) queue.splice(queue.indexOf(url), 1);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => version;

/** Forgets everything the loader holds in memory (tests start each case from storage). */
export function resetSpineColorsForTests(): void {
  if (writeTimer !== null) clearTimeout(writeTimer);
  writeTimer = null;
  generation += 1;
  colors = null;
  active = 0;
  queue.length = 0;
  queued.clear();
  loading.clear();
  failed.clear();
  retried.clear();
  wanted.clear();
  notify();
}

// Spine colour per poster: read from storage, otherwise sampled from the
// poster (4 at a time over the whole page). Missing, failing, hung or
// not-yet-loaded posters give a neutral tint chosen by the seed (the title);
// a failed load is never stored.
export function useSpineColors(
  posterUrls: (string | null | undefined)[],
): (posterUrl: string | null | undefined, seed?: string) => SpineColor {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  const key = [...new Set(posterUrls.filter((url): url is string => Boolean(url)))].join("\n");

  useEffect(() => {
    const urls = key ? key.split("\n") : [];
    want(urls);
    return () => release(urls);
  }, [key]);

  return useCallback(
    (posterUrl, seed) => {
      const hex = posterUrl ? memory().get(posterUrl) : undefined;
      // Without a colour the seed (the title) picks one of the calm neutral tints.
      return hex ? shelfSpine(hex) : neutralSpine(seed);
    },
    // A new version means new colours in memory, so the lookup is a new function and the shelf renders again.
    [current],
  );
}
