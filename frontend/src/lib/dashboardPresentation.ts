import { activeLibraryRefinements } from "./libraryRefinements";
import type { PlatformHealth } from "../components/AppShell";
import { getDisplayTitle } from "./display";
import { formatBytes, formatCount, formatDateTime } from "./formatters";
import { DEFAULT_FILTERS } from "./dashboardDefaults";
import type {
  DashboardFilters,
  DashboardItem,
  DashboardRoute,
  DashboardSyncState,
  SeriesLibraryItem,
  SeriesLibrarySummary,
} from "./types";

type LibraryPresentationEntry = {
  added?: string;
  codec?: string;
  id: number | string;
  imageUrl?: string | null;
  kind?: string;
  resolution?: string;
  score?: number | null;
  scoreBand?: string | null;
  size?: string;
  status: DashboardItem["status"];
  title: string;
};

export function formatNavCount(value: number): string {
  if (value < 1_000) {
    return formatCount(value);
  }

  const digits = value < 10_000 ? 1 : 0;
  return `${(value / 1_000).toFixed(digits).replace(".", ",")}k`;
}

export function hasActiveFilters(filters: DashboardFilters): boolean {
  return (
    activeLibraryRefinements(filters).length > 0 ||
    filters.search.trim().length > 0 ||
    filters.status !== DEFAULT_FILTERS.status ||
    filters.codec !== DEFAULT_FILTERS.codec ||
    filters.source !== DEFAULT_FILTERS.source ||
    filters.mediaType !== DEFAULT_FILTERS.mediaType ||
    filters.minSizeBytes !== DEFAULT_FILTERS.minSizeBytes ||
    filters.sort !== DEFAULT_FILTERS.sort ||
    filters.direction !== DEFAULT_FILTERS.direction
  );
}

/**
 * The source status (Sonarr, Radarr and their sync). `shellError` is a failed read of that status: then it is not
 * confirmed, which is not the same as a source warning. Read errors of the dashboard's own data are not passed here;
 * each workspace names them once.
 */
export function getPlatformHealth(
  loading: boolean,
  shellError: string | null,
  syncState: DashboardSyncState,
  warnings: string[],
): PlatformHealth {
  if (shellError) return "unknown";
  if (syncState.status === "error" || syncState.status === "degraded" || warnings.length > 0) {
    return "attention";
  }

  if (loading || syncState.status === "running") {
    return "syncing";
  }

  return syncState.lastSuccessfulUpdateAt ? "ready" : "unknown";
}

export function getScopedFilters(route: DashboardRoute, filters: DashboardFilters): DashboardFilters {
  if (route === "series") {
    return {
      ...filters,
      mediaType: "episode",
      source: "sonarr",
    };
  }

  if (route === "films") {
    return {
      ...filters,
      mediaType: "movie",
      source: "radarr",
    };
  }

  return filters;
}

export function buildMetaCopy(route: DashboardRoute, visibleCount: number, totalCount: number): string {
  if (route === "series") {
    return `${formatCount(visibleCount)} zichtbaar van ${formatCount(totalCount)} gevolgde series`;
  }

  if (route === "films") {
    return `${formatCount(visibleCount)} zichtbaar van ${formatCount(totalCount)} gevolgde films`;
  }

  if (route === "priorities") {
    return `${formatCount(visibleCount)} zichtbaar van ${formatCount(totalCount)} codeckandidaten`;
  }

  return `${formatCount(visibleCount)} zichtbaar van ${formatCount(totalCount)} gevolgde bestanden`;
}

export function buildPageMetaCopy(
  route: DashboardRoute,
  loadedCount: number,
  visibleCount: number,
  totalCount: number,
  pageLimit?: number,
): string {
  if (loadedCount > 0 && (loadedCount < visibleCount || (pageLimit != null && visibleCount > pageLimit))) {
    const entityLabel =
      route === "series" ? "gevolgde series" : route === "films" ? "gevolgde films" : route === "priorities" ? "codeckandidaten" : "gevolgde bestanden";

    return `1-${formatCount(loadedCount)} van ${formatCount(visibleCount)} ${entityLabel} getoond`;
  }

  return buildMetaCopy(route, visibleCount, totalCount);
}

export function buildLoadMoreLabel(loadedCount: number, visibleCount: number): string {
  const remainingCount = Math.max(visibleCount - loadedCount, 0);
  const nextCount = Math.min(100, remainingCount);

  return `Nog ${formatCount(nextCount)} laden`;
}

/** The codec as a cell reads it: the backend's own words for "no codec known" and "another codec" in Dutch, never raw. */
function codecCell(codec: string | null | undefined): string {
  if (!codec || codec === "unknown") return "Onbekend";
  return codec === "other" ? "Andere" : codec.toUpperCase();
}

export function buildFilmEntries(items: DashboardItem[]): LibraryPresentationEntry[] {
  return items.map((item) => ({
    added: formatDateTime(item.lastImportedAt),
    codec: codecCell(item.codecNormalized),
    id: item.id,
    imageUrl: item.posterUrl,
    kind: "Film",
    resolution: item.resolution ?? "Onbekend",
    size: item.sizeBytes && item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : "Onbekend",
    status: item.status,
    title: getDisplayTitle(item),
  }));
}

export function buildPriorityEntries(items: DashboardItem[]): LibraryPresentationEntry[] {
  return items.map((item) => ({
    added: formatDateTime(item.lastImportedAt),
    codec: codecCell(item.codecNormalized),
    id: item.id,
    imageUrl: item.posterUrl,
    kind: item.mediaType === "movie" ? "Film" : "Aflevering",
    resolution: item.resolution ?? "Onbekend",
    score: item.priorityScore,
    scoreBand: item.priorityBand,
    size: item.sizeBytes && item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : "Onbekend",
    status: item.status,
    title: item.mediaType === "movie" ? getDisplayTitle(item) : item.secondaryTitle ? `${item.title} ${item.secondaryTitle}` : item.title,
  }));
}

/** A counter cell of a series: the text when every count in it is a finite number, otherwise a dash. A real zero is a count. */
function countCell(text: string, ...counts: unknown[]): string {
  return counts.every((count) => typeof count === "number" && Number.isFinite(count)) ? text : "—";
}

export function buildSeriesEntries(items: SeriesLibrarySummary[]): LibraryPresentationEntry[] {
  return items.map((item) => ({
    added: formatDateTime(item.latestImportedAt),
    codec: countCell(`${item.av1Count}/${item.episodeCount} AV1`, item.av1Count, item.episodeCount),
    id: item.id,
    imageUrl: item.posterUrl,
    kind: "Serie",
    resolution: countCell(`${item.backlogCount} niet-AV1`, item.backlogCount),
    size: countCell(`${item.episodeCount} afl.`, item.episodeCount),
    status: item.status,
    title: item.title,
  }));
}

export function isSeriesLibraryItem(
  item: SeriesLibraryItem | SeriesLibrarySummary | null,
): item is SeriesLibraryItem {
  return Array.isArray((item as SeriesLibraryItem | null)?.items);
}
