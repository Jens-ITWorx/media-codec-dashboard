import { appendLibraryRefinements, parseLibraryRefinements } from "./libraryRefinements";
import type { Codec, DashboardFilters, DashboardStatus, LedgerFilters, LedgerOrigin, LedgerOutcome, MediaSource, MediaType } from "./types";

const CODECS = new Set<Codec | "all">(["all", "av1", "h264", "h265", "other", "unknown"]);
const STATUSES = new Set<DashboardStatus | "all">(["all", "av1", "non-av1", "unknown"]);
const SOURCES = new Set<MediaSource | "all">(["all", "radarr", "sonarr"]);
const MEDIA_TYPES = new Set<MediaType | "all">(["all", "episode", "movie"]);
const SORTS = new Set<DashboardFilters["sort"]>(["default", "title", "size", "updated", "codec", "priority"]);
const DIRECTIONS = new Set<DashboardFilters["direction"]>(["asc", "desc"]);
const LEDGER_ORIGINS = new Set<LedgerOrigin>(["converted", "native-av1", "not-converted"]);
const LEDGER_OUTCOMES = new Set<LedgerOutcome>(["converted", "retained", "failed", "processing", "not-submitted"]);
const LEDGER_CODECS = new Set<Codec>(["av1", "h264", "h265", "unknown"]);

function parseEnum<T extends string>(params: URLSearchParams, key: string, validValues: Set<T>, fallback: T): T {
  const value = params.get(key);

  if (value && validValues.has(value as T)) {
    return value as T;
  }

  return fallback;
}

function parseMinSizeBytes(params: URLSearchParams): number | null {
  const value = params.get("minSizeBytes");

  if (!value) {
    return null;
  }

  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function parseFiltersFromSearch(search: string, defaults: DashboardFilters): DashboardFilters {
  const params = new URLSearchParams(search);

  return {
    ...parseLibraryRefinements(params),
    codec: parseEnum(params, "codec", CODECS, defaults.codec),
    mediaType: parseEnum(params, "mediaType", MEDIA_TYPES, defaults.mediaType),
    minSizeBytes: parseMinSizeBytes(params) ?? defaults.minSizeBytes,
    search: params.get("search")?.trim() ?? defaults.search,
    source: parseEnum(params, "source", SOURCES, defaults.source),
    status: parseEnum(params, "status", STATUSES, defaults.status),
    sort: parseEnum(params, "sort", SORTS, defaults.sort),
    direction: parseEnum(params, "direction", DIRECTIONS, defaults.direction),
  };
}

export function toFilterSearchParams(filters: DashboardFilters): URLSearchParams {
  const params = new URLSearchParams();
  appendLibraryRefinements(params, filters);
  const search = filters.search.trim();

  if (search.length > 0) {
    params.set("search", search);
  }

  if (filters.status !== "all") {
    params.set("status", filters.status);
  }

  if (filters.codec !== "all") {
    params.set("codec", filters.codec);
  }

  if (filters.source !== "all") {
    params.set("source", filters.source);
  }

  if (filters.mediaType !== "all") {
    params.set("mediaType", filters.mediaType);
  }

  if (filters.minSizeBytes !== null) {
    params.set("minSizeBytes", String(filters.minSizeBytes));
  }
  if (filters.sort !== "default") params.set("sort", filters.sort);
  if (filters.direction !== "asc") params.set("direction", filters.direction);

  return params;
}

export function toRouteUrl(pathname: string, filters: DashboardFilters): string {
  const query = toFilterSearchParams(filters).toString();

  return query.length > 0 ? `${pathname}?${query}` : pathname;
}

export function parseLedgerFiltersFromSearch(search: string): LedgerFilters {
  const params = new URLSearchParams(search);
  const origin = params.get("origin");
  const outcome = params.get("outcome");
  const sourceCodec = params.get("sourceCodec");
  const currentCodec = params.get("currentCodec");
  const query = params.get("search")?.trim();

  const sort = params.get("sort");
  const direction = params.get("direction");
  const attemptOutcome = params.get("attemptOutcome");
  return {
    ...(params.get("view") === "attempts" ? { view: "attempts" as const } : {}),
    ...(attemptOutcome && ["completed", "retained", "failed", "processing", "queued"].includes(attemptOutcome) ? { attemptOutcome: attemptOutcome as LedgerFilters["attemptOutcome"] } : {}),
    ...(params.get("failureCode")?.trim() ? { failureCode: params.get("failureCode")!.trim().slice(0, 200) } : {}),
    ...(sort && ["completed", "title", "size", "saving", "saving-percent"].includes(sort) ? { sort: sort as LedgerFilters["sort"] } : {}),
    ...(direction === "asc" || direction === "desc" ? { direction } : {}),
    ...(params.get("completedFrom") && Number.isFinite(Date.parse(params.get("completedFrom")!)) ? { completedFrom: new Date(params.get("completedFrom")!).toISOString() } : {}),
    ...(params.get("completedBefore") && Number.isFinite(Date.parse(params.get("completedBefore")!)) ? { completedBefore: new Date(params.get("completedBefore")!).toISOString() } : {}),
    origin: origin && LEDGER_ORIGINS.has(origin as LedgerOrigin) ? origin as LedgerOrigin : undefined,
    outcome: outcome && LEDGER_OUTCOMES.has(outcome as LedgerOutcome) ? outcome as LedgerOutcome : undefined,
    sourceCodec: sourceCodec && LEDGER_CODECS.has(sourceCodec as Codec) ? sourceCodec : undefined,
    currentCodec: currentCodec && LEDGER_CODECS.has(currentCodec as Codec) ? currentCodec : undefined,
    search: query || undefined,
  };
}

export function toLedgerRouteUrl(pathname: string, filters: LedgerFilters): string {
  const params = new URLSearchParams();
  if (filters.view) params.set("view", filters.view);
  if (filters.attemptOutcome) params.set("attemptOutcome", filters.attemptOutcome);
  if (filters.failureCode) params.set("failureCode", filters.failureCode);
  if (filters.completedFrom) params.set("completedFrom", filters.completedFrom);
  if (filters.completedBefore) params.set("completedBefore", filters.completedBefore);
  if (filters.origin) params.set("origin", filters.origin);
  if (filters.outcome) params.set("outcome", filters.outcome);
  if (filters.sourceCodec) params.set("sourceCodec", filters.sourceCodec);
  if (filters.currentCodec) params.set("currentCodec", filters.currentCodec);
  if (filters.search?.trim()) params.set("search", filters.search.trim());
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.direction) params.set("direction", filters.direction);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}
