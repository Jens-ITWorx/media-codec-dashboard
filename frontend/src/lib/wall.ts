import type { LibraryWallPayload, WallFilm, WallSeries } from "./types";

const GB = 1e9;
const TB = 1e12;

export type WallKind = "film" | "serie";

export type WallEntry = {
  key: string;
  kind: WallKind;
  title: string;
  bytes: number;
  posterUrl: string | null;
  /** Bytes not in AV1 yet, per codec. `other` is a known legacy codec (MPEG-2, VC-1…): work to do, not unknown. */
  todo: { hevc: number; h264: number; other: number };
  /** Drawn as an open outline: nothing about its codec is known. */
  unknown: boolean;
  /** Some of it has an unknown codec: the "Onbekend" filter finds it. */
  hasUnknown: boolean;
  source: WallFilm | WallSeries;
};

export type WallSpine = { entry: WallEntry; bytes: number; continued: boolean };

export type WallShelf = {
  number: number;
  kind: WallKind;
  spines: WallSpine[];
  bytes: number;
  titles: number;
  todoCount: number;
  todoBytes: number;
};

export type WallFilters = {
  q: string;
  status: "alle" | "niet" | "av1" | "deels" | "onbekend";
  codec: "alle" | "hevc" | "h264";
  res: "alle" | "4k" | "1080" | "laag";
  grootte: "alle" | "groot" | "mid" | "klein";
};

function filmEntry(film: WallFilm): WallEntry {
  const unknown = film.codec === "unknown";
  return {
    key: `film:${film.id}`,
    kind: "film",
    title: film.title,
    bytes: film.bytes,
    posterUrl: film.posterUrl,
    todo: { hevc: film.codec === "h265" ? film.bytes : 0, h264: film.codec === "h264" ? film.bytes : 0, other: film.codec === "other" ? film.bytes : 0 },
    unknown,
    hasUnknown: unknown,
    source: film,
  };
}

function serieEntry(series: WallSeries): WallEntry {
  return {
    key: `serie:${series.id}`,
    kind: "serie",
    title: series.title,
    bytes: series.bytes,
    posterUrl: series.posterUrl,
    todo: { hevc: series.hevcBytes, h264: series.h264Bytes, other: series.otherBytes },
    unknown: series.av1Bytes + series.hevcBytes + series.h264Bytes + series.otherBytes <= 0,
    hasUnknown: series.unknownBytes > 0,
    source: series,
  };
}

export function toWallEntries(payload: LibraryWallPayload): { films: WallEntry[]; series: WallEntry[] } {
  return { films: payload.films.map(filmEntry), series: payload.series.map(serieEntry) };
}

export const todoTotal = (entry: WallEntry) => entry.todo.hevc + entry.todo.h264 + entry.todo.other;

/** The colour of the striped cap: the largest bucket not in AV1 yet; another codec gets the H.264 colour. */
export function capColor(entry: WallEntry): "hevc" | "h264" | null {
  if (todoTotal(entry) <= 0) return null;
  return Math.max(entry.todo.h264, entry.todo.other) > entry.todo.hevc ? "h264" : "hevc";
}

function newShelf(kind: WallKind, number: number): WallShelf {
  return { number, kind, spines: [], bytes: 0, titles: 0, todoCount: 0, todoBytes: 0 };
}

function addSpine(shelf: WallShelf, entry: WallEntry, bytes: number, continued: boolean) {
  shelf.spines.push({ entry, bytes, continued });
  shelf.bytes += bytes;
  shelf.titles += 1;
  const todo = todoTotal(entry);
  if (todo > 0) {
    shelf.todoCount += 1;
    shelf.todoBytes += entry.bytes > 0 ? (bytes * todo) / entry.bytes : 0;
  }
}

/** Packs one kind onto shelves of `capacity` bytes, largest first, filling gaps. Only an entry larger than a full shelf is split. */
export function packWall(entries: WallEntry[], kind: WallKind, capacity = TB): WallShelf[] {
  const shelves: WallShelf[] = [];
  const open = () => {
    const shelf = newShelf(kind, shelves.length + 1);
    shelves.push(shelf);
    return shelf;
  };
  const sorted = entries.filter((e) => e.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const oversized = sorted.filter((e) => e.bytes > capacity);
  const rest = sorted.filter((e) => e.bytes <= capacity);
  let current: WallShelf | null = null;

  for (const entry of oversized) {
    let left = entry.bytes;
    let continued = false;
    while (left > 0) {
      if (!current || capacity - current.bytes <= 0) current = open();
      const part = Math.min(left, capacity - current.bytes);
      addSpine(current, entry, part, continued);
      left -= part;
      continued = true;
    }
  }

  while (rest.length > 0) {
    if (!current) current = open();
    const free = capacity - current.bytes;
    const index = rest.findIndex((e) => e.bytes <= free);
    if (index < 0) {
      current = open();
      continue;
    }
    const [entry] = rest.splice(index, 1);
    addSpine(current, entry, entry.bytes, false);
  }
  return shelves;
}

function inSeries(entry: WallEntry): entry is WallEntry & { source: WallSeries } {
  return entry.kind === "serie";
}

// Alias lists copied from backend/src/domain/filters.ts (resolutionGroups); frontend and backend share no code.
const RES_4K = ["2160p", "2160", "4k", "uhd", "3840x2160", "4096x2160"];
const RES_1080 = ["1080p", "1080i", "1080", "1920x1080"];
const RES_LOW = ["720p", "720", "1280x720", "480p", "480i", "576p", "576i", "480", "576", "sd", "dvd"];

/** Known resolution band, or null when empty, unknown or unrecognised. */
function resolutionBand(value: string | null): "4k" | "1080" | "laag" | null {
  const v = value?.trim().toLowerCase() ?? "";
  if (RES_4K.includes(v)) return "4k";
  if (RES_1080.includes(v)) return "1080";
  if (RES_LOW.includes(v)) return "laag";
  return null;
}

export function matchesWall(entry: WallEntry, filters: WallFilters): boolean {
  if (filters.q && !entry.title.toLowerCase().includes(filters.q.toLowerCase())) return false;
  const todo = todoTotal(entry);
  if (inSeries(entry)) {
    const av1 = entry.source.av1Bytes;
    if (filters.status === "niet" && todo <= 0) return false;
    if (filters.status === "av1" && (todo > 0 || entry.hasUnknown || av1 <= 0)) return false;
    if (filters.status === "deels" && !(av1 > 0 && todo > 0)) return false;
    if (filters.status === "onbekend" && !entry.hasUnknown) return false;
    if (filters.codec === "hevc" && entry.todo.hevc <= 0) return false;
    if (filters.codec === "h264" && entry.todo.h264 <= 0) return false;
    return true;
  }
  const film = entry.source as WallFilm;
  const av1 = film.codec === "av1";
  if (filters.status === "niet" && todo <= 0) return false;
  if (filters.status === "av1" && !av1) return false;
  if (filters.status === "deels") return false;
  if (filters.status === "onbekend" && !entry.hasUnknown) return false;
  if (filters.codec === "hevc" && entry.todo.hevc <= 0) return false;
  if (filters.codec === "h264" && entry.todo.h264 <= 0) return false;
  if (filters.res !== "alle" && resolutionBand(film.resolution) !== filters.res) return false;
  if (filters.grootte !== "alle") {
    const gb = film.bytes / GB;
    if (filters.grootte === "groot" && gb < 40) return false;
    if (filters.grootte === "mid" && (gb < 10 || gb >= 40)) return false;
    if (filters.grootte === "klein" && gb >= 10) return false;
  }
  return true;
}

const STATUSES: Record<WallKind, WallFilters["status"][]> = {
  film: ["alle", "niet", "av1", "onbekend"],
  serie: ["alle", "niet", "deels", "av1", "onbekend"],
};
const CODECS: WallFilters["codec"][] = ["alle", "hevc", "h264"];
const RESOLUTIONS: WallFilters["res"][] = ["alle", "4k", "1080", "laag"];
const SIZES: WallFilters["grootte"][] = ["alle", "groot", "mid", "klein"];

function pick<T extends string>(value: string | null, allowed: readonly T[]): T {
  return (allowed as readonly string[]).includes(value ?? "") ? (value as T) : ("alle" as T);
}

export function filtersFromQuery(params: URLSearchParams, kind: WallKind): WallFilters {
  const film = kind === "film";
  return {
    q: params.get("q") ?? "",
    status: pick(params.get("status"), STATUSES[kind]),
    codec: pick(params.get("codec"), CODECS),
    res: film ? pick(params.get("res"), RESOLUTIONS) : "alle",
    grootte: film ? pick(params.get("grootte"), SIZES) : "alle",
  };
}

export function filtersToQuery(filters: WallFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  for (const key of ["status", "codec", "res", "grootte"] as const) {
    if (filters[key] !== "alle") params.set(key, filters[key]);
  }
  return params;
}

const ROW_MIN = 36;

export function wallColumns(shelves: number, availableHeight: number, maxColumns: number): { rows: number; columns: number; nicheHeight: number } {
  let columns = maxColumns;
  for (let c = 1; c <= maxColumns; c += 1) {
    if (Math.ceil(shelves / c) * ROW_MIN <= availableHeight) {
      columns = c;
      break;
    }
  }
  const rows = Math.max(1, Math.ceil(shelves / columns));
  const nicheHeight = Math.min(64, Math.max(30, Math.floor(availableHeight / rows) - 8));
  return { rows, columns, nicheHeight };
}

export function wallMaxColumns(width: number): number {
  return Math.max(1, Math.floor((width - 96) / 250));
}

/** Pixels per GB on a zoomed shelf: wide enough to read the median spine, never below one shelf per available width. */
export function zoomScale(shelf: WallShelf, availableWidth: number): number {
  const base = availableWidth / 1000;
  const sizes = shelf.spines.map((s) => s.bytes / GB).sort((a, b) => a - b);
  if (sizes.length === 0) return base;
  const mid = Math.floor(sizes.length / 2);
  const median = sizes.length % 2 ? sizes[mid] : (sizes[mid - 1] + sizes[mid]) / 2;
  return Math.max(base, Math.min(5, 26 / Math.max(median, 0.001)));
}

export function spineWidth(bytes: number, scale: number): number {
  return Math.max(14, Math.round((bytes / GB) * scale));
}
