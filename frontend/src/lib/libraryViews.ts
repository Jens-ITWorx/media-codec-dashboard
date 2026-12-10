import type { DashboardItem, DashboardPayload, DashboardStatus, LibraryViews, SeriesLibraryItem } from "./types";

function compareByTitle(left: { title: string }, right: { title: string }): number {
  return left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
}

function compareByContext(left?: string | null, right?: string | null): number {
  return (left ?? "").localeCompare(right ?? "", undefined, { sensitivity: "base" });
}

function rankStatus(status: DashboardStatus): number {
  if (status === "non-av1") {
    return 0;
  }

  if (status === "unknown") {
    return 1;
  }

  return 2;
}

function rankMediaType(item: DashboardItem): number {
  return item.mediaType === "movie" ? 0 : 1;
}

function toSeriesStatus(backlogCount: number, unknownCount: number): DashboardStatus {
  if (backlogCount > 0) {
    return "non-av1";
  }

  if (unknownCount > 0) {
    return "unknown";
  }

  return "av1";
}

function getSeriesGroupKey(item: DashboardItem): string {
  const instanceId = item.instanceId ?? "default";
  const identity = item.seriesExternalId?.trim()
    ? item.seriesExternalId.trim()
    : `legacy-media-${item.id}`;

  return `v1:sonarr:${instanceId}:${identity}`;
}

function groupSeries(items: DashboardItem[]): SeriesLibraryItem[] {
  const grouped = new Map<string, SeriesLibraryItem>();

  for (const item of items) {
    const groupKey = getSeriesGroupKey(item);
    const existing = grouped.get(groupKey);

    if (existing) {
      existing.items.push(item);
      existing.episodeCount += 1;
      existing.av1Count += item.status === "av1" ? 1 : 0;
      existing.backlogCount += item.status === "non-av1" ? 1 : 0;
      existing.unknownCount += item.status === "unknown" ? 1 : 0;

      if (!existing.latestImportedAt || (item.lastImportedAt && item.lastImportedAt > existing.latestImportedAt)) {
        existing.latestImportedAt = item.lastImportedAt ?? existing.latestImportedAt;
      }

      if (!existing.posterUrl && item.posterUrl) {
        existing.posterUrl = item.posterUrl;
      }

      if (!existing.backdropUrl && item.backdropUrl) {
        existing.backdropUrl = item.backdropUrl;
      }

      existing.status = toSeriesStatus(existing.backlogCount, existing.unknownCount);
      continue;
    }

    grouped.set(groupKey, {
      id: `series:${groupKey}`,
      av1Count: item.status === "av1" ? 1 : 0,
      backlogCount: item.status === "non-av1" ? 1 : 0,
      episodeCount: 1,
      items: [item],
      latestImportedAt: item.lastImportedAt ?? null,
      posterUrl: item.posterUrl ?? null,
      backdropUrl: item.backdropUrl ?? null,
      status: toSeriesStatus(item.status === "non-av1" ? 1 : 0, item.status === "unknown" ? 1 : 0),
      title: item.title,
      unknownCount: item.status === "unknown" ? 1 : 0,
    });
  }

  return [...grouped.values()].sort((left, right) => {
    const titleCompare = compareByTitle(left, right);

    if (titleCompare !== 0) {
      return titleCompare;
    }

    return left.id.localeCompare(right.id, undefined, { sensitivity: "base" });
  });
}

function sortPriorities(left: DashboardItem, right: DashboardItem): number {
  const mediaRank = rankMediaType(left) - rankMediaType(right);

  if (mediaRank !== 0) {
    return mediaRank;
  }

  const statusRank = rankStatus(left.status) - rankStatus(right.status);

  if (statusRank !== 0) {
    return statusRank;
  }

  const titleRank = compareByTitle(left, right);

  if (titleRank !== 0) {
    return titleRank;
  }

  return compareByContext(left.secondaryTitle, right.secondaryTitle);
}

export function buildLibraryViews(payload: DashboardPayload): LibraryViews {
  const films = payload.items
    .filter((item) => item.mediaType === "movie")
    .sort((left, right) => {
      const titleRank = compareByTitle(left, right);

      if (titleRank !== 0) {
        return titleRank;
      }

      return compareByContext(left.secondaryTitle, right.secondaryTitle);
    });
  const series = groupSeries(payload.items.filter((item) => item.mediaType === "episode"));
  const priorities = payload.items
    .filter((item) => item.status !== "av1")
    .sort(sortPriorities);

  return {
    films,
    overview: {
      filmCount: films.length,
      priorityCount: priorities.length,
      seriesCount: series.length,
    },
    priorities,
    series,
  };
}
