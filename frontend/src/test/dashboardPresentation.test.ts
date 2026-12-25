import { describe, expect, it } from "vitest";

import {
  DEFAULT_FILTERS,
  DEFAULT_QUALITY_FILTERS,
  EMPTY_CONVERSION_INSIGHTS,
  EMPTY_PAYLOAD,
  EMPTY_SHELL,
} from "../lib/dashboardDefaults";
import {
  buildFilmEntries,
  buildLoadMoreLabel,
  buildMetaCopy,
  buildPageMetaCopy,
  buildPriorityEntries,
  buildSeriesEntries,
  formatNavCount,
  getPlatformHealth,
  getScopedFilters,
  hasActiveFilters,
  isSeriesLibraryItem,
} from "../lib/dashboardPresentation";
import { formatCount, formatDateTime } from "../lib/formatters";
import type { DashboardItem, DashboardSyncState, SeriesLibrarySummary } from "../lib/types";

describe("dashboard defaults", () => {
  it("keeps the library and quality filters at their established defaults", () => {
    expect(DEFAULT_FILTERS).toEqual({
      codec: "all",
      mediaType: "all",
      search: "",
      source: "all",
      status: "all",
      minSizeBytes: null,
      sort: "default",
      direction: "asc",
    });
    expect(DEFAULT_QUALITY_FILTERS).toEqual({
      codec: "all",
      collection: null,
      deep: "all",
      direction: "desc",
      hdr: "all",
      minPriority: 0,
      mediaKind: "all",
      search: "",
      sort: "priority",
      workflow: "replace",
      playback: "all",
      decision: "all",
      av1Health: "all",
      evidence: "all",
    });
  });

  it("provides an empty dashboard payload and shell with the established operational defaults", () => {
    expect(EMPTY_CONVERSION_INSIGHTS).toEqual({
      av1SizeBytes: 0,
      h264BacklogSizeBytes: 0,
      h265BacklogSizeBytes: 0,
      nonAv1SizeBytes: 0,
      prioritySizeBytes: 0,
      topCandidate: null,
      totalSizeBytes: 0,
      unknownSizeBytes: 0,
    });
    expect(EMPTY_PAYLOAD).toMatchObject({
      fetchedAt: null,
      items: [],
      summary: { av1: 0, nonAv1: 0, total: 0, unknown: 0 },
      syncState: { status: "idle", lastFullSyncAt: null, lastSuccessfulUpdateAt: null, lastError: null },
      operations: {
        runtime: {
          frontendPollMs: 15000,
          fullResyncIntervalMs: 300000,
          webhookPaths: { radarr: "/api/webhooks/radarr", sonarr: "/api/webhooks/sonarr" },
        },
        sources: { radarr: { trackedFiles: 0 }, sonarr: { trackedFiles: 0 } },
        webhooks: { total: 0, pending: 0, processed: 0, failed: 0, recent: [] },
      },
      savedViews: [],
      warnings: [],
    });
    expect(EMPTY_SHELL).toMatchObject({
      fetchedAt: null,
      libraryCounts: { films: 0, priorities: 0, series: 0 },
      sourceCounts: { radarr: 0, sonarr: 0 },
      recentImports: [],
      warnings: [],
    });
    expect(EMPTY_SHELL.summary).toBe(EMPTY_PAYLOAD.summary);
    expect(EMPTY_SHELL.syncState).toBe(EMPTY_PAYLOAD.syncState);
    expect(EMPTY_SHELL.operations).toBe(EMPTY_PAYLOAD.operations);
  });
});

describe("dashboard presentation helpers", () => {
  it("formats navigation counts without changing the locale count below one thousand", () => {
    expect(formatNavCount(999)).toBe(formatCount(999));
    expect(formatNavCount(1_000)).toBe("1,0k");
    expect(formatNavCount(10_000)).toBe(`${formatCount(10)}k`);
  });

  it("detects non-default filters while ignoring whitespace-only search", () => {
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, search: "   " })).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, direction: "desc" })).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, sort: "title" })).toBe(true);
  });

  it("maps platform health with blockers taking precedence over loading", () => {
    const healthySync: DashboardSyncState = {
      status: "idle",
      lastFullSyncAt: null,
      lastSuccessfulUpdateAt: "2026-09-23T10:00:00.000Z",
      lastError: null,
    };
    expect(getPlatformHealth(true, null, { ...healthySync, status: "running" }, [])).toBe("syncing");
    // A source-status read that failed is not a source warning: the status is simply not confirmed.
    expect(getPlatformHealth(true, "API error", healthySync, [])).toBe("unknown");
    expect(getPlatformHealth(false, "API error", { ...healthySync, status: "degraded" }, ["warning"])).toBe("unknown");
    expect(getPlatformHealth(false, null, healthySync, ["warning"])).toBe("attention");
    expect(getPlatformHealth(false, null, healthySync, [])).toBe("ready");
    expect(getPlatformHealth(false, null, { ...healthySync, lastSuccessfulUpdateAt: null }, [])).toBe("unknown");
  });

  it("applies source and media-type scope only to film and series routes", () => {
    const filters = { ...DEFAULT_FILTERS, search: "night" };
    expect(getScopedFilters("series", filters)).toEqual({ ...filters, mediaType: "episode", source: "sonarr" });
    expect(getScopedFilters("films", filters)).toEqual({ ...filters, mediaType: "movie", source: "radarr" });
    expect(getScopedFilters("priorities", filters)).toBe(filters);
  });

  it("keeps route-specific Dutch metadata and pagination copy", () => {
    expect(buildMetaCopy("series", 2, 5)).toBe("2 zichtbaar van 5 gevolgde series");
    expect(buildMetaCopy("films", 2, 5)).toBe("2 zichtbaar van 5 gevolgde films");
    expect(buildMetaCopy("priorities", 2, 5)).toBe("2 zichtbaar van 5 codeckandidaten");
    expect(buildMetaCopy("overview", 2, 5)).toBe("2 zichtbaar van 5 gevolgde bestanden");
    expect(buildPageMetaCopy("series", 100, 250, 600, 100)).toBe("1-100 van 250 gevolgde series getoond");
    expect(buildPageMetaCopy("films", 0, 0, 0)).toBe("0 zichtbaar van 0 gevolgde films");
    expect(buildLoadMoreLabel(25, 300)).toBe(`Nog ${formatCount(100)} laden`);
    expect(buildLoadMoreLabel(25, 60)).toBe(`Nog ${formatCount(35)} laden`);
  });

  it("projects film and priority rows with the existing display copy and evidence", () => {
    const movie: DashboardItem = {
      id: 7,
      source: "radarr",
      mediaType: "movie",
      title: "Arrival",
      secondaryTitle: "Aankomst",
      status: "non-av1",
      codecNormalized: "h264",
      resolution: "2160p",
      sizeBytes: 2_000_000,
      lastImportedAt: "2026-09-23T10:00:00.000Z",
      posterUrl: "/poster.jpg",
      priorityScore: 84,
      priorityBand: "high",
    };
    const episode: DashboardItem = {
      id: 8,
      source: "sonarr",
      mediaType: "episode",
      title: "The Expanse",
      secondaryTitle: "CQB",
      status: "unknown",
    };

    expect(buildFilmEntries([movie])).toEqual([{
      added: formatDateTime(movie.lastImportedAt),
      codec: "H264",
      id: 7,
      imageUrl: "/poster.jpg",
      kind: "Film",
      resolution: "2160p",
      size: "2 MB",
      status: "non-av1",
      title: "Arrival (Aankomst)",
    }]);
    expect(buildPriorityEntries([movie, episode])).toEqual([
      expect.objectContaining({ kind: "Film", title: "Arrival (Aankomst)", score: 84, scoreBand: "high" }),
      expect.objectContaining({ kind: "Aflevering", title: "The Expanse CQB", codec: "Onbekend", size: "Onbekend" }),
    ]);
  });

  it("shows the codec words of the backend in Dutch, never as a raw value", () => {
    const base: DashboardItem = { id: 1, source: "radarr", mediaType: "movie", title: "X", status: "unknown" };
    expect(buildFilmEntries([{ ...base, codecNormalized: "unknown" }])[0]!.codec).toBe("Onbekend");
    expect(buildFilmEntries([{ ...base, codecNormalized: "other" }])[0]!.codec).toBe("Andere");
    expect(buildPriorityEntries([{ ...base, codecNormalized: "unknown" }])[0]!.codec).toBe("Onbekend");
    expect(buildFilmEntries([{ ...base, codecNormalized: "h265" }])[0]!.codec).toBe("H265");
  });

  it("projects series rows and distinguishes summaries from detail records", () => {
    const summary: SeriesLibrarySummary = {
      id: "series:2",
      av1Count: 4,
      backlogCount: 3,
      episodeCount: 7,
      latestImportedAt: null,
      status: "non-av1",
      title: "The Expanse",
      unknownCount: 0,
    };
    const detail = { ...summary, items: [] as DashboardItem[] };

    expect(buildSeriesEntries([summary])).toEqual([{
      added: "Onbekend",
      codec: "4/7 AV1",
      id: "series:2",
      imageUrl: undefined,
      kind: "Serie",
      resolution: "3 niet-AV1",
      size: "7 afl.",
      status: "non-av1",
      title: "The Expanse",
    }]);
    // A count the payload lacks is a dash, never "undefined afl."; a real zero stays a zero.
    const missing = { ...summary, av1Count: undefined, backlogCount: null, episodeCount: Number.NaN } as unknown as SeriesLibrarySummary;
    expect(buildSeriesEntries([missing])[0]).toMatchObject({ codec: "—", resolution: "—", size: "—" });
    expect(buildSeriesEntries([{ ...summary, av1Count: undefined as unknown as number }])[0]).toMatchObject({ codec: "—", resolution: "3 niet-AV1", size: "7 afl." });
    expect(buildSeriesEntries([{ ...summary, av1Count: 0, backlogCount: 0, episodeCount: 0 }])[0]).toMatchObject({ codec: "0/0 AV1", resolution: "0 niet-AV1", size: "0 afl." });
    expect(isSeriesLibraryItem(detail)).toBe(true);
    expect(isSeriesLibraryItem(summary)).toBe(false);
    expect(isSeriesLibraryItem(null)).toBe(false);
  });
});
