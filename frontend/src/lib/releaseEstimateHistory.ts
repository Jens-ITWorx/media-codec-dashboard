/**
 * The last release estimates, kept in this browser only so releases of one title can be compared side by side.
 * Only the derived table values are kept: never the NFO text, and nothing goes to the server.
 */
export type EstimateRowKey = "resolution" | "hdr" | "edition" | "video" | "audio" | "source" | "size";
export type EstimateRows = Record<EstimateRowKey, string>;
export type EstimateHistoryEntry = {
  name: string;
  /** The library match (media:… or season:…), so only estimates against the same version sit side by side. */
  key: string;
  libraryLabel: string;
  verdict: "promising" | "doubtful" | "not-better" | null;
  release: EstimateRows;
  library: EstimateRows | null;
  savedAt: string;
};

export const HISTORY_STORAGE_KEY = "mcd.releaseEstimates.v1";
export const HISTORY_LIMIT = 12;

function storage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/** "audio" came later: an estimate kept before it has none. */
const ROW_KEYS: EstimateRowKey[] = ["resolution", "hdr", "edition", "video", "source", "size"];
export const NOT_STORED = "niet bewaard";
const VERDICTS = new Set(["promising", "doubtful", "not-better"]);

function isRows(value: unknown): value is EstimateRows {
  return Boolean(value) && typeof value === "object" && ROW_KEYS.every((key) => typeof (value as Record<string, unknown>)[key] === "string");
}

/** Stored by an older or damaged page: anything that does not have exactly this shape is dropped. */
function isEntry(value: unknown): value is EstimateHistoryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<EstimateHistoryEntry>;
  return typeof entry.name === "string" && typeof entry.key === "string" && typeof entry.libraryLabel === "string"
    && (entry.verdict === null || VERDICTS.has(String(entry.verdict))) && isRows(entry.release) && (entry.library === null || isRows(entry.library));
}

function rowsWithAudio(rows: EstimateRows): EstimateRows {
  return typeof rows.audio === "string" ? rows : { ...rows, audio: NOT_STORED };
}

function withAudio(entry: EstimateHistoryEntry): EstimateHistoryEntry {
  return { ...entry, release: rowsWithAudio(entry.release), library: entry.library ? rowsWithAudio(entry.library) : null };
}

export function readHistory(): EstimateHistoryEntry[] {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(HISTORY_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isEntry).slice(0, HISTORY_LIMIT).map(withAudio) : [];
  } catch {
    return [];
  }
}

export function writeHistory(entries: EstimateHistoryEntry[]): void {
  try {
    if (entries.length === 0) storage()?.removeItem(HISTORY_STORAGE_KEY);
    else storage()?.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));
  } catch {
    // A full or blocked storage only loses the side-by-side list, never the estimate itself.
  }
}

/** Newest first; the same release against the same version replaces its older estimate. */
export function addToHistory(entries: EstimateHistoryEntry[], entry: EstimateHistoryEntry): EstimateHistoryEntry[] {
  return [entry, ...entries.filter((other) => !(other.name === entry.name && other.key === entry.key))].slice(0, HISTORY_LIMIT);
}

/** Groups per library version, in order of their newest estimate. */
export function groupHistory(entries: EstimateHistoryEntry[]): Array<{ key: string; label: string; entries: EstimateHistoryEntry[] }> {
  const groups = new Map<string, { key: string; label: string; entries: EstimateHistoryEntry[] }>();
  for (const entry of entries) {
    const group = groups.get(entry.key) ?? { key: entry.key, label: entry.libraryLabel, entries: [] };
    group.entries.push(entry);
    groups.set(entry.key, group);
  }
  return [...groups.values()];
}
