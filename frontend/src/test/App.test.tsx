import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, act, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import App from "../App";
import type { DashboardItem, DashboardPayload, LedgerPayload, LibraryWallPayload, MediaWorkspacePayload, QualityControlWorkspace, WallFilm } from "../lib/types";

function createEmptyLedgerPayload(): LedgerPayload {
  return {
    items: [],
    page: { hasMore: false, limit: 50, offset: 0, returned: 0, total: 0 },
  };
}

function createOperations() {
  return {
    runtime: {
      frontendPollMs: 15000,
      fullResyncIntervalMs: 300000,
      webhookPaths: {
        radarr: "/api/webhooks/radarr",
        sonarr: "/api/webhooks/sonarr",
      },
    },
    sources: {
      radarr: {
        latestWebhookAt: "2026-07-09T10:04:00.000Z",
        latestWebhookEventType: "MovieDelete",
        latestWebhookStatus: "failed" as const,
        latestNaturalWebhookAt: "2026-07-09T10:04:00.000Z",
        latestNaturalWebhookEventType: "MovieDelete",
        latestNaturalWebhookStatus: "failed" as const,
        naturalWebhookProcessed: 0,
        testWebhookProcessed: 1,
        trackedFiles: 2,
        webhookFailed: 1,
        webhookPending: 0,
        webhookProcessed: 1,
        webhookTotal: 2,
      },
      sonarr: {
        latestWebhookAt: "2026-07-09T10:03:00.000Z",
        latestWebhookEventType: "Download",
        latestWebhookStatus: "processed" as const,
        latestNaturalWebhookAt: "2026-07-09T10:03:00.000Z",
        latestNaturalWebhookEventType: "Download",
        latestNaturalWebhookStatus: "processed" as const,
        naturalWebhookProcessed: 1,
        testWebhookProcessed: 0,
        trackedFiles: 1,
        webhookFailed: 0,
        webhookPending: 0,
        webhookProcessed: 1,
        webhookTotal: 1,
      },
    },
    webhooks: {
      failed: 1,
      natural: 2,
      pending: 0,
      processed: 2,
      recent: [
        {
          eventKind: "natural" as const,
          id: 3,
          source: "radarr" as const,
          eventType: "MovieDelete",
          externalId: "movie:203",
          receivedAt: "2026-07-09T10:04:00.000Z",
          processedAt: "2026-07-09T10:04:05.000Z",
          processingDurationMs: 5000,
          status: "failed" as const,
        },
        {
          eventKind: "natural" as const,
          id: 2,
          source: "sonarr" as const,
          eventType: "Download",
          externalId: "episode:202",
          mediaTitle: "Severance · Good News About Hell",
          mediaPath: "/tv/Severance/Season 01/Severance - S01E01.mkv",
          receivedAt: "2026-07-09T10:03:00.000Z",
          processedAt: "2026-07-09T10:03:02.000Z",
          processingDurationMs: 2000,
          status: "processed" as const,
        },
      ],
      test: 1,
      total: 3,
    },
  };
}

function createSavedViews() {
  return [
    {
      count: 1,
      description: "Films that are known conversion candidates.",
      filters: {
        mediaType: "movie" as const,
        source: "radarr" as const,
        status: "non-av1" as const,
      },
      id: "movies-to-convert" as const,
      label: "Non-AV1 movies",
      route: "films" as const,
      tone: "non-av1" as const,
    },
    {
      count: 1,
      description: "Files where codec detection still needs a manual look.",
      filters: {
        status: "unknown" as const,
      },
      id: "unknown-codecs" as const,
      label: "Unknown codecs",
      route: "priorities" as const,
      tone: "unknown" as const,
    },
    {
      count: 1,
      description: "HEVC/H265 files that are not AV1 yet.",
      filters: {
        codec: "h265" as const,
      },
      id: "h265-backlog" as const,
      label: "H265 inventory",
      route: "priorities" as const,
      tone: "non-av1" as const,
    },
    {
      count: 1,
      description: "Large H265 files above 8 GB, ranked as technical storage opportunities.",
      filters: {
        codec: "h265" as const,
        minSizeBytes: 8_000_000_000,
      },
      id: "large-h265" as const,
      label: "Large H265 inventory",
      route: "priorities" as const,
      tone: "non-av1" as const,
    },
  ];
}

function createConversionInsights(items: DashboardItem[]) {
  const sizeOf = (item: DashboardItem) => item.sizeBytes ?? 0;
  const priorityItems = items.filter((item) => item.status !== "av1");

  return {
    av1SizeBytes: items.filter((item) => item.status === "av1").reduce((total, item) => total + sizeOf(item), 0),
    h264BacklogSizeBytes: priorityItems
      .filter((item) => item.codecNormalized === "h264")
      .reduce((total, item) => total + sizeOf(item), 0),
    h265BacklogSizeBytes: priorityItems
      .filter((item) => item.codecNormalized === "h265")
      .reduce((total, item) => total + sizeOf(item), 0),
    nonAv1SizeBytes: items.filter((item) => item.status === "non-av1").reduce((total, item) => total + sizeOf(item), 0),
    prioritySizeBytes: priorityItems.reduce((total, item) => total + sizeOf(item), 0),
    topCandidate: priorityItems[0] ?? null,
    totalSizeBytes: items.reduce((total, item) => total + sizeOf(item), 0),
    unknownSizeBytes: items.filter((item) => item.status === "unknown").reduce((total, item) => total + sizeOf(item), 0),
  };
}

function createDashboardPayload(overrides?: Partial<DashboardPayload>): DashboardPayload {
  const items: DashboardItem[] = [
    {
      id: 101,
      title: "Dune: Part Two",
      secondaryTitle: "2024",
      source: "radarr",
      mediaType: "movie",
      codecRaw: "HEVC",
      codecNormalized: "h265",
      status: "non-av1",
      resolution: "3840x2160",
      sizeBytes: 21474836480,
      path: "/mnt/movies/Dune.Part.Two.2024.mkv",
      qualityProfile: "Main 10",
      lastImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/dune-poster.jpg",
      backdropUrl: "https://images.example.test/dune-backdrop.jpg",
    },
    {
      id: 202,
      title: "Andor",
      secondaryTitle: "S01E01",
      source: "sonarr",
      mediaType: "episode",
      codecRaw: "AV1",
      codecNormalized: "av1",
      status: "av1",
      resolution: "2160p",
      sizeBytes: 11474836480,
      path: "/mnt/series/Andor.S01E01.mkv",
      qualityProfile: "WEBDL-2160p",
      lastImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/andor-poster.jpg",
      backdropUrl: "https://images.example.test/andor-backdrop.jpg",
    },
    {
      id: 203,
      title: "Arrival",
      secondaryTitle: "2016",
      source: "radarr",
      mediaType: "movie",
      codecRaw: "MPEG4",
      codecNormalized: "unknown",
      status: "unknown",
      resolution: "1080p",
      sizeBytes: 674836480,
      path: "/mnt/movies/Arrival.2016.mkv",
      qualityProfile: "WEBDL-1080p",
      lastImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/arrival-poster.jpg",
      backdropUrl: "https://images.example.test/arrival-backdrop.jpg",
    },
  ];

  return {
    summary: {
      total: 3,
      av1: 1,
      nonAv1: 1,
      unknown: 1,
    },
    items,
    conversionInsights: createConversionInsights(items),
    fetchedAt: "2026-07-09T10:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: createOperations(),
    savedViews: createSavedViews(),
    warnings: [],
    ...overrides,
  };
}

function createDeferredResponse() {
  let resolve: ((value: Response) => void) | undefined;

  const promise = new Promise<Response>((innerResolve) => {
    resolve = innerResolve;
  });

  return {
    promise,
    resolve: (payload: DashboardPayload) => {
      resolve?.({
        ok: true,
        json: async () => payload,
      } as Response);
    },
  };
}

function createPriorityHeavyPayload(): DashboardPayload {
  return {
    summary: {
      total: 10,
      av1: 1,
      nonAv1: 9,
      unknown: 0,
    },
    items: [
      {
        id: 901,
        title: "Anchor Series",
        secondaryTitle: "S01E01",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "1080p",
        sizeBytes: 1234,
        path: "/mnt/series/Anchor.Series.S01E01.mkv",
        qualityProfile: "WEBDL-1080p",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
      },
      ...Array.from({ length: 9 }, (_, index) => ({
        id: index + 1,
        title: `Movie ${String(index + 1).padStart(2, "0")}`,
        secondaryTitle: `${2020 + index}`,
        source: "radarr" as const,
        mediaType: "movie" as const,
        codecRaw: "HEVC",
        codecNormalized: "h265" as const,
        status: "non-av1" as const,
        resolution: "2160p",
        sizeBytes: 5000 + index,
        path: `/mnt/movies/Movie.${String(index + 1).padStart(2, "0")}.mkv`,
        qualityProfile: "Bluray-2160p",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
      })),
    ],
    fetchedAt: "2026-07-09T10:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: createOperations(),
    savedViews: createSavedViews(),
    warnings: [],
  };
}

function createLargePriorityPayload(count = 125): DashboardPayload {
  return {
    summary: {
      total: count,
      av1: 0,
      nonAv1: count,
      unknown: 0,
    },
    items: Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      title: `Movie ${String(index + 1).padStart(3, "0")}`,
      secondaryTitle: `${2020 + index}`,
      source: "radarr" as const,
      mediaType: "movie" as const,
      codecRaw: "HEVC",
      codecNormalized: "h265" as const,
      status: "non-av1" as const,
      resolution: "2160p",
      sizeBytes: 5000 + index,
      path: `/mnt/movies/Movie.${String(index + 1).padStart(3, "0")}.mkv`,
      qualityProfile: "Bluray-2160p",
      lastImportedAt: "2026-07-09T10:00:00.000Z",
    })),
    fetchedAt: "2026-07-09T10:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: createOperations(),
    warnings: [],
  };
}

function createDuplicateTitleFilmPayload(): DashboardPayload {
  return {
    summary: {
      total: 2,
      av1: 1,
      nonAv1: 1,
      unknown: 0,
    },
    items: [
      {
        id: 701,
        title: "Scream",
        secondaryTitle: "1996",
        source: "radarr",
        mediaType: "movie",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        sizeBytes: 123456789,
        path: "/mnt/movies/Scream.1996.mkv",
        qualityProfile: "Bluray-2160p",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
        posterUrl: "https://images.example.test/scream-1996-poster.jpg",
      },
      {
        id: 702,
        title: "Scream",
        secondaryTitle: "2022",
        source: "radarr",
        mediaType: "movie",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        sizeBytes: 223456789,
        path: "/mnt/movies/Scream.2022.mkv",
        qualityProfile: "Bluray-2160p",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
        posterUrl: "https://images.example.test/scream-2022-poster.jpg",
      },
    ],
    fetchedAt: "2026-07-09T10:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: createOperations(),
    warnings: [],
  };
}

function createShellSnapshot() {
  const payload = createDashboardPayload();

  return {
    fetchedAt: "2026-07-09T10:00:00.000Z",
    conversionInsights: payload.conversionInsights,
    libraryCounts: {
      films: 2,
      priorities: 2,
      series: 1,
    },
    sourceCounts: {
      radarr: 2,
      sonarr: 1,
    },
    summary: {
      total: 3,
      av1: 1,
      nonAv1: 1,
      unknown: 1,
    },
    syncState: {
      status: "idle" as const,
      lastFullSyncAt: "2026-07-09T10:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      lastError: null,
    },
    operations: createOperations(),
    recentImports: payload.items.slice(0, 3).map((item, index) => index === 0 ? {
      ...item,
      importPipeline: { stage:"analyzed" as const, label:"Geanalyseerd", reason:"Bron geschikt. Wacht op toelating; capaciteit, prioriteit en veiligheidscontroles bepalen de start.", evidenceAt:"2026-07-09T10:00:00.000Z", reportItemId:"arrival-quality", receipt:"unknown" as const },
      lifecycle: {
        detail: "De bron is goedgekeurd; Tdarr wacht op gecontroleerde toelating.",
        label: "Klaar",
        reportItemId: "arrival-quality",
        stage: "ready" as const,
      },
    } : item),
    savedViews: createSavedViews(),
    warnings: [],
  };
}

function createShellSnapshotFromPayload(payload: DashboardPayload) {
  const films = payload.items.filter((item) => item.mediaType === "movie");
  const priorities = payload.items.filter((item) => item.status !== "av1");
  const seriesTitles = new Set(payload.items.filter((item) => item.mediaType === "episode").map((item) => item.title));

  return {
    fetchedAt: payload.fetchedAt,
    conversionInsights: payload.conversionInsights ?? createConversionInsights(payload.items),
    libraryCounts: {
      films: films.length,
      priorities: priorities.length,
      series: seriesTitles.size,
    },
    sourceCounts: payload.items.reduce(
      (counts, item) => {
        counts[item.source] += 1;
        return counts;
      },
      { radarr: 0, sonarr: 0 },
    ),
    summary: payload.summary,
    syncState: payload.syncState,
    operations: payload.operations,
    recentImports: payload.recentImports ?? payload.items
      .filter((item) => item.lastImportedAt !== null)
      .slice(0, 8),
    savedViews: payload.savedViews ?? createSavedViews(),
    warnings: payload.warnings,
  };
}

function createOverviewPayload(payload: DashboardPayload = createDashboardPayload()) {
  const shell = createShellSnapshotFromPayload(payload);
  const priorityPreview = payload.items.filter((item) => item.status !== "av1").slice(0, 8);

  return {
    ...shell,
    totalCount: payload.items.length,
    visibleCount: payload.items.length,
    priorityPreviewTotalCount: payload.items.filter((item) => item.status !== "av1").length,
    priorityPreviewVisibleCount: priorityPreview.length,
    activeItemId: priorityPreview[0]?.id ?? null,
    priorityPreview,
    selectedItem: priorityPreview[0] ?? null,
  };
}

function createQualityControlPayload(overrides: Partial<QualityControlWorkspace> = {}): QualityControlWorkspace {
  return {
    generatedAt: "2026-07-09T10:00:00.000Z",
    summary: {
      total: 4,
      needsAttention: 1,
      unlinkedEvidence: 0,
      assessedPercent: 75,
      verifiedPercent: 50,
      states: { "assessment-pending": 1, "source-review": 1, "ready-to-encode": 0, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 2, preserved: 0, "qc-failed": 0, exception: 0 },
    },
    review: [],
    processing: [],
    ...overrides,
    ready: overrides.ready ?? [],
  };
}

function createSeriesWorkspacePayload() {
  return {
    shell: createShellSnapshot(),
    totalCount: 1,
    visibleCount: 1,
    activeSeriesId: "series:andor::mnt/series/andor",
    page: { hasMore: false, limit: 100, offset: 0, returned: 1, total: 1 },
    collectionPage: { hasMore: false, limit: 60, returned: 1, total: 1 },
    series: [
      {
        id: "series:andor::mnt/series/andor",
        av1Count: 1,
        backlogCount: 1,
        episodeCount: 2,
        latestImportedAt: "2026-07-09T10:00:00.000Z",
        posterUrl: "https://images.example.test/andor-poster.jpg",
        backdropUrl: "https://images.example.test/andor-backdrop.jpg",
        status: "non-av1" as const,
        title: "Andor",
        unknownCount: 0,
      },
    ],
    selectedSeries: {
      id: "series:andor::mnt/series/andor",
      av1Count: 1,
      backlogCount: 1,
      episodeCount: 2,
      latestImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/andor-poster.jpg",
      backdropUrl: "https://images.example.test/andor-backdrop.jpg",
      status: "non-av1" as const,
      title: "Andor",
      unknownCount: 0,
    },
  };
}

function createSeriesDetailPayload() {
  return {
    activeSeriesId: "series:andor::mnt/series/andor",
    selectedSeries: {
      id: "series:andor::mnt/series/andor",
      av1Count: 1,
      backlogCount: 1,
      episodeCount: 2,
      latestImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/andor-poster.jpg",
      backdropUrl: "https://images.example.test/andor-backdrop.jpg",
      status: "non-av1" as const,
      title: "Andor",
      unknownCount: 0,
      items: [
        {
          id: 202,
          title: "Andor",
          secondaryTitle: "S01E01",
          source: "sonarr" as const,
          mediaType: "episode" as const,
          codecRaw: "AV1",
          codecNormalized: "av1" as const,
          status: "av1" as const,
          resolution: "2160p",
          sizeBytes: 11474836480,
          path: "/mnt/series/Andor/Season 01/Andor.S01E01.mkv",
          qualityProfile: "WEBDL-2160p",
          lastImportedAt: "2026-07-09T09:00:00.000Z",
          posterUrl: "https://images.example.test/andor-poster.jpg",
          backdropUrl: "https://images.example.test/andor-backdrop.jpg",
        },
        {
          id: 203,
          title: "Andor",
          secondaryTitle: "S01E02",
          source: "sonarr" as const,
          mediaType: "episode" as const,
          codecRaw: "HEVC",
          codecNormalized: "h265" as const,
          status: "non-av1" as const,
          resolution: "2160p",
          sizeBytes: 12474836480,
          path: "/mnt/series/Andor/Season 01/Andor.S01E02.mkv",
          qualityProfile: "WEBDL-2160p",
          lastImportedAt: "2026-07-09T10:00:00.000Z",
          posterUrl: "https://images.example.test/andor-poster.jpg",
          backdropUrl: "https://images.example.test/andor-backdrop.jpg",
        },
      ],
    },
  };
}

function createKeyboardSeriesWorkspacePayload(selectedId = "series:likeme::mnt/series/likeme") {
  const series = [
    {
      id: "series:likeme::mnt/series/likeme",
      av1Count: 10,
      backlogCount: 2,
      episodeCount: 12,
      latestImportedAt: "2026-07-09T10:00:00.000Z",
      posterUrl: "https://images.example.test/likeme-poster.jpg",
      backdropUrl: "https://images.example.test/likeme-backdrop.jpg",
      status: "non-av1" as const,
      title: "#LikeMe",
      unknownCount: 0,
    },
    {
      id: "series:100-things::mnt/series/100-things",
      av1Count: 0,
      backlogCount: 1,
      episodeCount: 1,
      latestImportedAt: "2026-07-09T11:00:00.000Z",
      posterUrl: "https://images.example.test/100-things-poster.jpg",
      backdropUrl: "https://images.example.test/100-things-backdrop.jpg",
      status: "non-av1" as const,
      title: "100 Things to Do Before High School",
      unknownCount: 0,
    },
  ];
  const activeSeries = series.find((item) => item.id === selectedId) ?? series[0];

  return {
    shell: {
      ...createShellSnapshot(),
      libraryCounts: {
        films: 2,
        priorities: 2,
        series: 2,
      },
    },
    totalCount: 2,
    visibleCount: 2,
    activeSeriesId: activeSeries.id,
    page: { hasMore: false, limit: 100, offset: 0, returned: 2, total: 2 },
    collectionPage: { hasMore: false, limit: 60, returned: 1, total: 1 },
    series,
    selectedSeries: activeSeries,
  };
}

function createKeyboardSeriesDetailPayload(selectedId = "series:likeme::mnt/series/likeme") {
  const isSecondSeries = selectedId === "series:100-things::mnt/series/100-things";
  const title = isSecondSeries ? "100 Things to Do Before High School" : "#LikeMe";

  return {
    activeSeriesId: selectedId,
    selectedSeries: {
      id: selectedId,
      av1Count: isSecondSeries ? 0 : 10,
      backlogCount: isSecondSeries ? 1 : 2,
      episodeCount: isSecondSeries ? 1 : 12,
      latestImportedAt: "2026-07-09T11:00:00.000Z",
      posterUrl: "https://images.example.test/series-poster.jpg",
      backdropUrl: "https://images.example.test/series-backdrop.jpg",
      status: "non-av1" as const,
      title,
      unknownCount: 0,
      items: [
        {
          id: isSecondSeries ? 302 : 301,
          title,
          secondaryTitle: "S01E01",
          source: "sonarr" as const,
          mediaType: "episode" as const,
          codecRaw: "HEVC",
          codecNormalized: "h265" as const,
          status: "non-av1" as const,
          resolution: "1080p",
          sizeBytes: 1247483648,
          path: `/mnt/series/${title}/Season 01/${title}.S01E01.mkv`,
          qualityProfile: "WEBDL-1080p",
          lastImportedAt: "2026-07-09T11:00:00.000Z",
          posterUrl: "https://images.example.test/series-poster.jpg",
          backdropUrl: "https://images.example.test/series-backdrop.jpg",
        },
      ],
    },
  };
}

function createMediaWorkspacePayload(
  payload: DashboardPayload,
  workspace: "films" | "priorities",
  options: { items?: DashboardItem[]; selectedId?: number | null } = {},
): MediaWorkspacePayload {
  const defaultItems =
    workspace === "films"
      ? payload.items.filter((item) => item.mediaType === "movie")
      : payload.items.filter((item) => item.status !== "av1");
  const items = options.items ?? defaultItems;
  const selectedItem = items.find((item) => item.id === options.selectedId) ?? items[0] ?? null;

  return {
    shell: createShellSnapshotFromPayload(payload),
    totalCount: defaultItems.length,
    visibleCount: items.length,
    activeItemId: selectedItem?.id ?? null,
    page: {
      hasMore: false,
      limit: items.length,
      offset: 0,
      returned: items.length,
      total: items.length,
    },
    items,
    selectedItem,
  };
}

function createPagedMediaWorkspacePayload(
  payload: DashboardPayload,
  workspace: "films" | "priorities",
  options: { limit: number; offset: number },
): MediaWorkspacePayload {
  const allItems =
    workspace === "films"
      ? payload.items.filter((item) => item.mediaType === "movie")
      : payload.items.filter((item) => item.status !== "av1");
  const items = allItems.slice(options.offset, options.offset + options.limit);
  const selectedItem = items[0] ?? null;

  return {
    shell: createShellSnapshotFromPayload(payload),
    totalCount: allItems.length,
    visibleCount: allItems.length,
    activeItemId: selectedItem?.id ?? null,
    page: {
      hasMore: options.offset + items.length < allItems.length,
      limit: options.limit,
      offset: options.offset,
      returned: items.length,
      total: allItems.length,
    },
    items,
    selectedItem,
  } as MediaWorkspacePayload;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  // A stubbed matchMedia (narrow screen) must never leak into the next test, also when a test fails halfway.
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

// Every test renders the whole app and loads its route lazily; under a full parallel suite that alone can take
// longer than the default 5 s.
describe("App", { timeout: 30_000 }, () => {
  // The route workspaces are lazy chunks. The first test that opens one would otherwise pay the module transform
  // inside a findBy* window of one second, which a loaded machine exceeds (the Beheer tab of Verwerking was not
  // found in time). Loading them once up front makes those tests depend on the app, not on the machine.
  beforeAll(async () => {
    await Promise.all([
      import("../components/ProcessingWorkspace"),
      import("../components/QualityAuditWorkspace"),
      import("../components/SettingsWorkspace"),
      import("../components/StatisticsWorkspace"),
      import("../components/LedgerWorkspace"),
      import("../components/LibrarySearchResults"),
      import("../components/CodecLabWorkspace"),
      import("../components/LibraryWallRoute"),
    ]);
  }, 120_000);

  it("preserves the selected global search result when the films route already contains another query", async () => {
    window.history.replaceState({}, "", "/films?search=Previous");
    const base = createDashboardPayload();
    const original = { ...base.items.find((item) => item.mediaType === "movie")!, id: 701, title: "Previous film" };
    const target = { ...original, id: 702, title: "Chosen target" };
    const other = { ...original, id: 703, title: "Another matching result" };
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") {
        const targetQuery = url.searchParams.get("search") === "Chosen target";
        if (targetQuery && url.searchParams.get("limit") !== "12") await pending;
        return { ok: true, json: async () => createMediaWorkspacePayload(base, "films", { items: targetQuery ? [other, target] : [original], selectedId: Number(url.searchParams.get("selectedId")) }) } as Response;
      }
      return { ok: true, json: async () => url.pathname === "/api/platform/series" ? { ...createSeriesWorkspacePayload(), series: [], visibleCount: 0 } : createShellSnapshot() } as Response;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Previous film/i }));
    await screen.findByRole("heading", { name: "Previous film" });
    // Search is a dialog (De plank): its control in the bar opens it, the results stand under the form.
    fireEvent.click(within(document.querySelector<HTMLElement>(".rk-top")!).getByRole("button", { name: "Zoeken" }));
    const dialog = await screen.findByRole("dialog", { name: "Zoeken in je bibliotheek" });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { target: { value: "Chosen target" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoeken" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: /Chosen target/ }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([input]) => { const url = new URL(String(input), "http://localhost"); return url.pathname === "/api/platform/films" && url.searchParams.get("search") === "Chosen target" && url.searchParams.get("selectedId") === "702"; })).toBe(true));
    await act(async () => release());
    expect(await screen.findByRole("heading", { name: "Chosen target" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Previous film" })).not.toBeInTheDocument();
    // A search result is a choice: its card is marked and the detail is not labelled as a default.
    expect(screen.getByRole("button", { name: /^Chosen target/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Another matching result/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
  });
  it("forgets the Alle media results when a scoped search closes the dialog", async () => {
    window.history.replaceState({}, "", "/films");
    const base = createDashboardPayload();
    const movie = { ...base.items.find((item) => item.mediaType === "movie")!, id: 901, title: "Stale result" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") return { ok: true, json: async () => createMediaWorkspacePayload(base, "films", { items: [movie] }) } as Response;
      return { ok: true, json: async () => url.pathname === "/api/platform/series" ? { ...createSeriesWorkspacePayload(), series: [], visibleCount: 0 } : createShellSnapshot() } as Response;
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Films" });
    const open = async () => {
      fireEvent.click(within(document.querySelector<HTMLElement>(".rk-top")!).getByRole("button", { name: "Zoeken" }));
      return screen.findByRole("dialog", { name: "Zoeken in je bibliotheek" });
    };
    // A search over all media shows its results under the form.
    let dialog = await open();
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { target: { value: "Stale" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoeken" }));
    expect(await within(dialog).findByRole("button", { name: /Stale result/ })).toBeInTheDocument();
    // The same dialog, scoped to Films: it goes to the films and closes.
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Zoeken in" }), { target: { value: "films" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoeken" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Zoeken in je bibliotheek" })).toBeNull());
    // Opened again, it does not bring back the results of the earlier Alle media search.
    dialog = await open();
    expect(within(dialog).queryByRole("button", { name: /Stale result/ })).toBeNull();
  });
  it("keeps the chosen title of each library route when the operator chooses on another route", async () => {
    window.history.replaceState({}, "", "/films");
    const base = createDashboardPayload();
    const movie = base.items.find((item) => item.mediaType === "movie")!;
    const first = { ...movie, id: 801, title: "First film" };
    const second = { ...movie, id: 802, title: "Second film" };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") {
        return { ok: true, json: async () => createMediaWorkspacePayload(base, "films", { items: [first, second], selectedId: Number(url.searchParams.get("selectedId")) }) } as Response;
      }
      return { ok: true, json: async () => url.pathname === "/api/platform/series" ? createSeriesWorkspacePayload() : createShellSnapshot() } as Response;
    });
    render(<App />);
    // A film that is not the first one.
    fireEvent.click(await screen.findByRole("button", { name: /^Second film/ }));
    expect(screen.getByRole("button", { name: /^Second film/ })).toHaveAttribute("aria-pressed", "true");
    // Another choice on the Series route.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Bibliotheek" })).getByRole("link", { name: "Series" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Andor,/ }));
    expect(screen.getByRole("button", { name: /^Andor,/ })).toHaveAttribute("aria-pressed", "true");
    // Back on Films the earlier film is still the chosen one: marked, in the detail, and not called a default.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Bibliotheek" })).getByRole("link", { name: "Films" }));
    expect(await screen.findByRole("button", { name: /^Second film/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^First film/ })).toHaveAttribute("aria-pressed", "false");
    expect(within(screen.getByLabelText("Mediadetails")).getByRole("heading", { name: "Second film" })).toBeInTheDocument();
    expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    // And the series choice survived as well.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Bibliotheek" })).getByRole("link", { name: "Series" }));
    expect(await screen.findByRole("button", { name: /^Andor,/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
  });
  it("searches the chosen library without retaining unrelated filters and supports the search shortcut", async () => {
    window.history.replaceState({}, "", "/films?codec=av1");
    vi.spyOn(globalThis, "fetch").mockImplementation(async input => ({ ok: true, json: async () => String(input).startsWith("/api/platform/films")
      ? createMediaWorkspacePayload(createDashboardPayload(), "films") : String(input).startsWith("/api/platform/series") ? createSeriesWorkspacePayload() : createShellSnapshot(),
    } as Response));
    render(<App />);
    await screen.findByRole("heading", { name: "Films" });
    const shortcut = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    const handled = vi.spyOn(shortcut, "preventDefault");
    act(() => { window.dispatchEvent(shortcut); });
    // Ctrl/Cmd+K opens the search dialog with its field ready.
    const dialog = screen.getByRole("dialog", { name: "Zoeken in je bibliotheek" });
    const search = within(dialog).getByRole("searchbox", { name: "Zoek in de mediabibliotheek" });
    expect(search).toHaveFocus();
    expect(handled).toHaveBeenCalledTimes(1); // one owner for the shortcut, no duplicate listener
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Zoeken in" }), { target: { value: "series" } });
    fireEvent.change(search, { target: { value: "Andor" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoeken" }));
    expect(window.location.pathname).toBe("/series");
    expect(window.location.search).toContain("search=Andor");
    expect(window.location.search).not.toContain("codec=av1");
    // Searching in one collection goes there and closes the dialog.
    expect(screen.queryByRole("dialog", { name: "Zoeken in je bibliotheek" })).toBeNull();
  });
  it("keeps the Resultaten tabs on their own routes", async () => {
    window.history.replaceState({}, "", "/statistics");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      // Statistics stay pending: the header and the tabs must be usable meanwhile.
      if (url.startsWith("/api/platform/statistics")) return new Promise<Response>(() => undefined);
      if (url === "/api/codec-lab/experiments") return Response.json({ experiments: [] });
      return { ok: true, json: async () => url.startsWith("/api/platform/ledger") ? createEmptyLedgerPayload() : url.startsWith("/api/platform/quality-control") ? createQualityControlPayload() : createShellSnapshot() } as Response;
    });
    render(<App />);
    // One page, one name: the header says Resultaten on both routes; the browser tab names the open tab too.
    expect(await screen.findByRole("heading", { level: 1, name: "Resultaten" })).toBeInTheDocument();
    expect(document.title).toBe("Inzichten · Resultaten · Media Codec");
    const tabs = screen.getByRole("navigation", { name: "Onderdelen van Resultaten" });
    const history = within(tabs).getByRole("link", { name: "Geschiedenis" });
    const insights = within(tabs).getByRole("link", { name: "Inzichten" });
    // Inzichten is the first tab and the landing tab: the primary destination opens it.
    expect(within(tabs).getAllByRole("link").map((link) => link.textContent)).toEqual(["Inzichten", "Geschiedenis", "Codec Lab"]);
    expect(within(tabs).getByRole("link", { name: "Codec Lab" })).toHaveAttribute("href", "/codec-lab");
    expect(insights).toHaveAttribute("href", "/statistics");
    expect(insights).toHaveAttribute("aria-current", "page");
    expect(history).toHaveAttribute("href", "/ledger");
    expect(history).not.toHaveAttribute("aria-current");
    // The top navigation marks Resultaten on the Inzichten tab as well.
    const primary = within(screen.getByRole("navigation", { name: "Hoofdnavigatie" }));
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("aria-current", "page");
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("href", "/statistics");
    // The chunk fallback and the workspace skeleton carry the same words; whichever is up, loading is announced.
    await waitFor(() => expect(screen.getByText("Inzichten laden…")).toBeInTheDocument());

    // A modified click stays native; a plain click navigates in place.
    expect(fireEvent.click(history, { ctrlKey: true })).toBe(true);
    expect(window.location.pathname).toBe("/statistics");
    fireEvent.click(history);
    expect(window.location.pathname).toBe("/ledger");
    expect(await screen.findByRole("group", { name: "Geschiedenisweergave" })).toBeInTheDocument();
    const tabsAfter = within(screen.getByRole("navigation", { name: "Onderdelen van Resultaten" }));
    expect(tabsAfter.getByRole("link", { name: "Geschiedenis" })).toHaveAttribute("aria-current", "page");
    expect(tabsAfter.getByRole("link", { name: "Inzichten" })).not.toHaveAttribute("aria-current");
    expect(document.title).toBe("Geschiedenis · Resultaten · Media Codec");
    expect(screen.getByRole("heading", { level: 1, name: "Resultaten" })).toBeInTheDocument();
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/ledger?"))).toBe(true));

    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/codec-lab/"))).toBe(false);
    fireEvent.click(tabsAfter.getByRole("link", { name: "Codec Lab" }));
    expect(window.location.pathname).toBe("/codec-lab");
    expect(await screen.findByText("Geen geïmporteerde experimenten")).toBeInTheDocument();
    expect(tabsAfter.getByRole("link", { name: "Codec Lab" })).toHaveAttribute("aria-current", "page");
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("aria-current", "page");
    expect(document.title).toBe("Codec Lab · Resultaten · Media Codec");

    fireEvent.click(tabsAfter.getByRole("link", { name: "Inzichten" }));
    expect(window.location.pathname).toBe("/statistics");
  });
  it("opens the Inzichten tab on the /insights alias and restores ledger filters from the URL on the Geschiedenis tab", async () => {
    window.history.replaceState({}, "", "/insights");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/statistics")) return new Promise<Response>(() => undefined);
      return { ok: true, json: async () => url.startsWith("/api/platform/ledger") ? createEmptyLedgerPayload() : url.startsWith("/api/platform/quality-control") ? createQualityControlPayload() : createShellSnapshot() } as Response;
    });
    const { unmount } = render(<App />);
    expect(within(await screen.findByRole("navigation", { name: "Onderdelen van Resultaten" })).getByRole("link", { name: "Inzichten" })).toHaveAttribute("aria-current", "page");
    unmount();

    window.history.replaceState({}, "", "/ledger?outcome=failed&sourceCodec=h264&sort=title&direction=asc");
    render(<App />);
    const tabs = within(await screen.findByRole("navigation", { name: "Onderdelen van Resultaten" }));
    // The tab link carries the filters, so opening it in a new tab restores the same selection.
    expect(tabs.getByRole("link", { name: "Geschiedenis" })).toHaveAttribute("href", "/ledger?outcome=failed&sourceCodec=h264&sort=title&direction=asc");
    expect(await screen.findByRole("button", { name: "Mislukt" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("combobox", { name: "Sorteren" })).toHaveValue("title:asc");
    // A hidden filter that is active through the URL opens "Meer filters" by itself.
    expect(screen.getByText("Meer filters").closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("combobox", { name: "Broncodec bij verwerking" })).toHaveValue("h264");
    expect(window.location.search).toBe("?outcome=failed&sourceCodec=h264&sort=title&direction=asc");
  });
  it("keeps modified navigation native and names and focuses ordinary route changes", async () => {
    window.history.replaceState({}, "", "/films?search=film");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => ({
      ok: true, json: async () => String(input).startsWith("/api/platform/films")
        ? createMediaWorkspacePayload(createDashboardPayload(), "films") : createShellSnapshot(),
    } as Response));
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    expect(document.title).toBe("Films · Media Codec");
    const link = screen.getByRole("link", { name: "Series", hidden: true });
    expect(link).toHaveAttribute("href", "/series?search=film");
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
      expect(fireEvent.click(link, { [modifier]: true })).toBe(true);
      expect(window.location.pathname).toBe("/films");
    }
    fireEvent.click(screen.getByRole("link", { name: /^Overzicht( \(|$)/ }));
    expect(window.location.pathname).toBe("/");
    expect(document.getElementById("main-content")).toHaveFocus();
    expect(document.title).toContain("Media Codec");
  });

  it("has no serious or critical axe violations on the overview", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/quality-control")) {
        return { ok: true, json: async () => createQualityControlPayload() } as Response;
      }
      if (url.startsWith("/api/platform/ledger")) {
        return { ok: true, json: async () => createEmptyLedgerPayload() } as Response;
      }
      return { ok: true, json: async () => createShellSnapshot() } as Response;
    });

    render(<App />);
    // De plank: Overzicht has no page header; its one h1 is the lead.
    expect(await screen.findByRole("heading", { name: "Voor jou" })).toBeInTheDocument();

    const results = await axe.run(document.body, {
      rules: {
        "color-contrast": { enabled: false },
      },
    });
    const blockingViolations = results.violations.filter(
      (violation) => violation.impact === "critical" || violation.impact === "serious",
    );

    expect(blockingViolations).toEqual([]);
  });

  it("loads the control center from dedicated shell and quality lifecycle endpoints", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/settings")) return { ok: true, json: async () => createShellSnapshot() } as Response;
      if (url.startsWith("/api/platform/quality-control")) return { ok: true, json: async () => createQualityControlPayload() } as Response;
      // De plank: the shelf reads the finished conversions and the candidates after the queue.
      if (url.startsWith("/api/platform/ledger")) return { ok: true, json: async () => createEmptyLedgerPayload() } as Response;
      if (url.startsWith("/api/operations/tdarr/automation/candidates")) return { ok: true, json: async () => ({ checkedAt: "2026-07-09T10:00:00.000Z", totalEligible: 0, excludedUncertain: 0, items: [] }) } as Response;
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Voor jou" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pijplijn" })).toBeNull();
    expect(within(screen.getByRole("main")).queryByText("In wachtrij")).toBeNull();
    expect(within(screen.getByRole("main")).queryByText("Bezig")).toBeNull();
    // De plank: the signal strip is gone; the overview itself says that the running task is not confirmed (below).
    expect(screen.queryByRole("region", { name: "Signaalstrook" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Lopende taak nog niet bevestigd" })).toBeInTheDocument();
    // Hybride v3: Net binnen is an always-visible poster strip at the bottom of Overzicht.
    expect(await screen.findByRole("list", { name: "Net binnen" })).toBeInTheDocument();
    // "Meer details" is gone: the import is one line, its reason in the tooltip; the lifecycle counts are on Inzichten.
    expect(screen.queryByRole("heading", { name: "Recente imports" })).toBeNull();
    expect(await screen.findAllByText(/(?:^|· )Geanalyseerd(?: · |$)/)).toHaveLength(1);
    expect(screen.getByTitle(/Bron geschikt\. Wacht op toelating; capaciteit, prioriteit en veiligheidscontroles bepalen de start\./)).toBeInTheDocument();
    expect(screen.queryByText("75% bronbewijs")).toBeNull();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/settings"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/quality-control"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => /^\/api\/platform\/ledger\?.*outcome=converted.*sort=completed.*direction=desc/.test(String(value)))).toBe(true);
    expect(screen.queryByText("Afgeronde omzettingen konden niet worden geladen.")).toBeNull();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/overview"))).toBe(false);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("does not report healthy status while cached data carries sync warnings", async () => {
    const payload = createDashboardPayload({
      syncState: {
        status: "degraded",
        lastError: "Radarr is temporarily unavailable.",
        lastFullSyncAt: "2026-07-09T10:00:00.000Z",
        lastSuccessfulUpdateAt: "2026-07-09T10:00:00.000Z",
      },
      warnings: ["Radarr is temporarily unavailable."],
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const responsePayload = url.startsWith("/api/platform/quality-control")
        ? createQualityControlPayload()
        : url.startsWith("/api/platform/ledger")
          ? createEmptyLedgerPayload()
          : createShellSnapshotFromPayload(payload);
      return { ok: true, json: async () => responsePayload } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("button", { name: /Bronnen vragen aandacht/ })).toBeInTheDocument();
    // De plank: Overzicht has no page header, so the status is the one in the top bar; the warning itself is a line
    // in Voor jou on every screen size.
    expect(screen.getAllByText("Bronwaarschuwing")).toHaveLength(1);
    expect(document.querySelector(".route-header")).toBeNull();
    expect(screen.getByRole("heading", { name: "Voor jou" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Bronnen vragen aandacht/ })).toBeInTheDocument();
    expect(screen.queryByText("Bronnen bijgewerkt")).not.toBeInTheDocument();
  });

  it("keeps the overview focused on the quality lifecycle and removes duplicate legacy panels", async () => {
    const payload = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/settings")) return { ok: true, json: async () => createShellSnapshotFromPayload(payload) } as Response;
      if (url.startsWith("/api/platform/quality-control")) return { ok: true, json: async () => createQualityControlPayload() } as Response;
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Voor jou" })).toBeInTheDocument();
    expect(screen.queryByText("Meer details")).toBeNull();
    expect(document.querySelector(".mission-control")).toBeNull();
    expect(document.querySelector(".operator-actions")).toBeNull();
    expect(document.querySelector(".decision-feed")).toBeNull();
    expect(document.querySelector(".summary-grid")).toBeNull();
    expect(document.querySelector(".workflow-views")).toBeNull();
    expect(document.querySelector(".overview-priority-workspace")).toBeNull();
    expect(screen.queryByRole("region", { name: "Mediafilters" })).not.toBeInTheDocument();
  });

  it("shows a retry instead of an endless skeleton when the overview cannot be loaded", async () => {
    let failing = true;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/platform/quality-control")) {
        return failing ? { ok: false, status: 503, json: async () => ({}) } as Response : { ok: true, json: async () => createQualityControlPayload() } as Response;
      }
      return { ok: true, json: async () => createShellSnapshot() } as Response;
    });

    render(<App />);

    const retry = await screen.findByRole("button", { name: "Opnieuw proberen" });
    expect(screen.getByText("Overzicht kon niet worden geladen")).toBeInTheDocument();
    expect(screen.queryByText("Status wordt geladen")).not.toBeInTheDocument();
    failing = false;
    const before = fetchSpy.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText("Overzicht kon niet worden geladen")).not.toBeInTheDocument());
    expect(fetchSpy.mock.calls.slice(before).some(([value]) => String(value).startsWith("/api/platform/quality-control"))).toBe(true);
  });

  it("keeps the tab and the address in step when Verwerking is chosen again from the navigation", async () => {
    window.history.replaceState({}, "", "/processing");
    const base = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") return { ok: true, json: async () => createMediaWorkspacePayload(base, "films") } as Response;
      if (url.pathname === "/api/platform/quality-control") return { ok: true, json: async () => createQualityControlPayload() } as Response;
      if (url.pathname.startsWith("/api/operations/") || url.pathname === "/api/platform/activity") return { ok: false, status: 503, json: async () => ({}) } as Response;
      return { ok: true, json: async () => createShellSnapshot() } as Response;
    });
    render(<App />);
    fireEvent.click(await screen.findByRole("tab", { name: /^Beheer/ }));
    const entries = window.history.length;
    fireEvent.click(screen.getAllByRole("link", { name: /^Verwerking( \(|$)/ })[0]!);
    // The bar does not push a bare /processing over the chosen tab: tab and address stay the same.
    expect(`${window.location.pathname}${window.location.search}`).toBe("/processing?tab=beheer");
    expect(window.history.length).toBe(entries);
    expect(screen.getByRole("tab", { name: /^Beheer/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the library filters and search when Handmatig beheer on Verwerking opens and closes, however it closes", async () => {
    // The phone width, where a drawer once had a history entry. Only that query, so the library keeps the layout this
    // test was written for.
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 780px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.replaceState({}, "", "/films?search=Dune&status=non-av1");
    const base = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") return { ok: true, json: async () => createMediaWorkspacePayload(base, "films") } as Response;
      if (url.pathname === "/api/platform/quality-control") return { ok: true, json: async () => createQualityControlPayload() } as Response;
      if (url.pathname.startsWith("/api/operations/") || url.pathname === "/api/platform/activity") return { ok: false, status: 503, json: async () => ({}) } as Response;
      return { ok: true, json: async () => createShellSnapshot() } as Response;
    });
    render(<App />);
    // The search dialog holds the text of the address.
    const searchText = async () => {
      fireEvent.click(within(document.querySelector<HTMLElement>(".rk-top")!).getByRole("button", { name: "Zoeken" }));
      const value = (await screen.findByRole("searchbox", { name: "Zoek in de mediabibliotheek" }) as HTMLInputElement).value;
      fireEvent.keyDown(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Zoeken in je bibliotheek" })).toBeNull());
      return value;
    };
    await screen.findByRole("heading", { name: "Films" });
    expect(await searchText()).toBe("Dune");
    fireEvent.click(screen.getAllByRole("link", { name: /^Verwerking( \(|$)/ })[0]!);
    // The drawer lives under Beheer; choosing that tab writes `?tab=beheer` into the address (Afwerking slice 1).
    fireEvent.click(await screen.findByRole("tab", { name: /^Beheer/ }));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("beheer");
    const trigger = await screen.findByRole("button", { name: "Beheren" });
    // De plank: Handmatig beheer opens in place under its button, not in a drawer; it closes with its button or Escape.
    const panel = () => screen.queryByRole("region", { name: "Automatisering en uitzonderingen" });
    const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 20)); });
    const closers: Array<() => void> = [
      () => fireEvent.click(trigger),
      () => fireEvent.keyDown(within(panel()!).getByRole("link", { name: "Automatisering instellen" }), { key: "Escape" }),
    ];
    for (const close of closers) {
      fireEvent.click(trigger);
      expect(panel()).not.toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      close();
      await waitFor(() => expect(panel()).toBeNull());
      await settle();
      expect(window.location.pathname).toBe("/processing");
    }

    expect(await searchText()).toBe("Dune");
    // Bibliotheek opens De wand since the wall; the lists' filters are still held, as the links of the bar carry them.
    const overview = new URL(screen.getAllByRole("link", { name: /^Overzicht( \(|$)/ })[0]!.getAttribute("href")!, "http://localhost");
    expect(overview.searchParams.get("search")).toBe("Dune");
    expect(overview.searchParams.get("status")).toBe("non-av1");
  });

  it("does not leave the drawer's history entry behind when a choice in it navigates", async () => {
    window.history.replaceState({}, "", "/films");
    const base = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/platform/films") return { ok: true, json: async () => createMediaWorkspacePayload(base, "films") } as Response;
      return { ok: true, json: async () => url.pathname === "/api/platform/series" ? { ...createSeriesWorkspacePayload(), series: [], visibleCount: 0 } : createShellSnapshot() } as Response;
    });
    render(<App />);
    await screen.findByRole("heading", { name: "Films" });
    const lengthBefore = window.history.length;
    fireEvent.click(within(document.querySelector<HTMLElement>(".rk-top")!).getByRole("button", { name: "Zoeken" }));
    const dialog = await screen.findByRole("dialog", { name: "Zoeken in je bibliotheek" });
    fireEvent.change(within(dialog).getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { target: { value: base.items[0]!.title } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Zoeken" }));
    fireEvent.click((await within(dialog).findAllByRole("button", { name: new RegExp(base.items[0]!.title) }))[0]!);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Zoeken in je bibliotheek" })).toBeNull());
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 20)); });
    // One step for the navigation to the result, none for the drawer that was open in between.
    expect(window.history.length - lengthBefore).toBeLessThanOrEqual(1);
    expect(window.history.state?.dialogDrawer).toBeUndefined();
  });

  it("renders the quality-oriented platform navigation", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      return { ok: true, json: async () => url.startsWith("/api/platform/quality-control") ? createQualityControlPayload() : createShellSnapshot() } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Voor jou" })).toBeInTheDocument();
    // De plank: no page header on Overzicht, so its lead is the one h1 and "Overzicht" is only the link.
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "Overzicht" })).toBeNull();
    expect(screen.getByRole("link", { name: /^Overzicht( \(|$)/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Bibliotheek( \(|$)/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kwaliteit" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Verwerking( \(|$)/ })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^Instellingen( \(|$)/ }).length).toBeGreaterThan(0);
    const skipLink = screen.getByRole("link", { name: "Ga naar inhoud" });
    const main = document.querySelector("main");
    expect(skipLink).toHaveAttribute("href", "#main-content");
    expect(main).toHaveAttribute("id", "main-content");
    fireEvent.click(skipLink);
    expect(main).toHaveFocus();
    // The lifecycle buttons of "Meer details" are gone; Te doen is the one list with buttons on Overzicht.
    expect(screen.getByRole("region", { name: "Voor jou" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Analyse.*1/ })).toBeNull();
  });

  it("lets the user switch from overview to the films workspace", async () => {
    // The view these assertions read; the films and codec chances open on the shelves by default since De plank.
    window.localStorage.setItem("media-fidelity:library-view", "covers");
    const payload = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "films"),
        } as Response;
      }
      if (url.startsWith("/api/platform/quality-control")) return { ok: true, json: async () => createQualityControlPayload() } as Response;
      if (url.startsWith("/api/platform/settings")) return { ok: true, json: async () => createShellSnapshotFromPayload(payload) } as Response;
      if (url.startsWith("/api/platform/library/wall")) {
        return { ok: true, json: async () => ({ generatedAt: "2026-07-09T10:00:00.000Z", totals: { bytes: 21474836480, av1Bytes: 0, hevcBytes: 21474836480, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, films: { count: 1, bytes: 21474836480 }, series: { count: 0, bytes: 0 } }, films: [{ id: 101, title: "Dune: Part Two", year: "2024", bytes: 21474836480, status: "non-av1", codec: "h265", posterUrl: null, resolution: "2160p" }], series: [], unsized: { films: 0, episodes: 0 } }) } as Response;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    // Hybride v3: Bibliotheek opens the film list itself; De wand is one of its views.
    fireEvent.click(await screen.findByRole("link", { name: /^Bibliotheek/ }));
    expect(window.location.pathname).toBe("/films");

    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    expect(screen.getByText("Filmbibliotheek")).toBeInTheDocument();
    expect((await screen.findAllByText("2 zichtbaar van 2 gevolgde films")).length).toBeGreaterThan(0);
    // Regiekamer slice 6: with artwork the poster is the title; its name carries the year, resolution and size.
    expect(await screen.findByRole("button", { name: /^Dune: Part Two \(2024\),/ })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("dashboard--library");
    expect(document.querySelector(".route-header .ds-page-header")).not.toBeNull();
    // The compact filter row, with the Films / Series switch inside it.
    const filterRow = screen.getByRole("region", { name: "Mediafilters" });
    expect(within(filterRow).getByRole("combobox", { name: "Videocodec" })).toBeInTheDocument();
    expect(within(within(filterRow).getByRole("navigation", { name: "Bibliotheek" })).getByRole("link", { name: "Films" })).toHaveAttribute("aria-current", "page");
    const duneButton = await screen.findByRole("button", { name: /Dune: Part Two/i });
    expect(duneButton).toHaveAttribute("aria-label", expect.stringContaining("Codec H265"));
    expect(duneButton).toHaveAttribute("aria-label", expect.stringContaining("Resolutie 3840x2160"));
    expect(duneButton).toHaveAttribute("aria-label", expect.stringContaining("Grootte 21,5 GB"));
    expect(duneButton).toHaveTextContent("HEVC");
    expect(duneButton.querySelector(".bib-card__title")).toHaveTextContent("Dune: Part Two (2024)");
    expect(duneButton.querySelector(".bib-card__line")).toHaveTextContent(/^HEVC · 21,5 GB$/);
    // The detail stays closed until the operator explicitly chooses a film.
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    expect(duneButton).toHaveAttribute("aria-pressed", "false");
    expect(duneButton).not.toHaveTextContent("Main 10");
    expect(duneButton).not.toHaveTextContent("/mnt/movies");
    expect(duneButton).not.toHaveTextContent("Radarr film");
    expect(duneButton).toHaveAttribute("aria-label", expect.stringContaining("Niet-AV1"));
    expect(duneButton).not.toHaveTextContent("Imported");
    // The grid offers the thumb and card artwork variants; the browser picks by cell width and pixel density.
    expect(duneButton.querySelector(".ds-poster--grid img")).toHaveAttribute(
      "src",
      "/api/artwork?variant=card&url=https%3A%2F%2Fimages.example.test%2Fdune-poster.jpg",
    );
    expect(duneButton.querySelector(".ds-poster--grid img")).toHaveAttribute(
      "srcset",
      "/api/artwork?variant=thumb&url=https%3A%2F%2Fimages.example.test%2Fdune-poster.jpg 185w, /api/artwork?variant=card&url=https%3A%2F%2Fimages.example.test%2Fdune-poster.jpg 342w",
    );
    fireEvent.click(duneButton);
    expect(screen.getByRole("button", { name: /Dune: Part Two/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Dune: Part Two" })).toBeInTheDocument();
    // The resolution stands once, in the strip; the lead keeps the title context and the profile (Afwerking slice 2).
    expect(screen.getByLabelText("Mediadetails")).toHaveTextContent("2024 | Main 10");
    expect(within(screen.getByLabelText("Mediadetails")).getAllByText("3840x2160")).toHaveLength(1);
    expect(screen.getByLabelText("Mediadetails")).toHaveTextContent("/mnt/movies/Dune.Part.Two.2024.mkv");
    expect(document.querySelector(".detail-poster img")).toHaveAttribute(
      "src",
      "/api/artwork?variant=card&url=https%3A%2F%2Fimages.example.test%2Fdune-poster.jpg",
    );
  });

  it("lets users apply and clear codec filters with quick pills and active chips", async () => {
    // Bibliotheek opens De wand since the wall; this test starts on the film list itself.
    window.history.replaceState({}, "", "/films");
    const payload = createDashboardPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "films"),
        } as Response;
      }

      return {
        ok: true,
        json: async () => payload,
      } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Videocodec" }), { target: { value: "h265" } });

    expect(window.location.pathname).toBe("/films");
    await waitFor(() => expect(window.location.search).toContain("codec=h265"));
    expect(await screen.findByRole("button", { name: "Verwijder codecfilter H265 / HEVC" })).toBeInTheDocument();
    expect(
      fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/films") && String(value).includes("codec=h265")),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Verwijder codecfilter H265 / HEVC" }));

    await waitFor(() => expect(window.location.search).not.toContain("codec=h265"));
    expect(screen.getByRole("combobox", { name: "Videocodec" })).toHaveValue("all");
    expect(window.location.search).not.toContain("status=non-av1");
  });

  it("saves, restores, and removes a route-scoped personal filter view", async () => {
    // Bibliotheek opens De wand since the wall; this test starts on the film list itself.
    window.history.replaceState({}, "", "/films");
    const payload = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return { ok: true, json: async () => createMediaWorkspacePayload(payload, "films") } as Response;
      }

      return { ok: true, json: async () => payload } as Response;
    });

    render(<App />);
    fireEvent.change(await screen.findByRole("combobox", { name: "Videocodec" }), { target: { value: "h265" } });
    fireEvent.click(screen.getByRole("button", { name: "Huidige weergave opslaan" }));

    expect(screen.getByRole("button", { name: "H265 / HEVC" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filters wissen" }));
    fireEvent.click(screen.getByRole("button", { name: "H265 / HEVC" }));
    await waitFor(() => expect(window.location.search).toContain("codec=h265"));

    fireEvent.click(screen.getByRole("button", { name: "Verwijder opgeslagen weergave H265 / HEVC" }));
    expect(screen.queryByRole("button", { name: "Verwijder opgeslagen weergave H265 / HEVC" })).not.toBeInTheDocument();
  });

  it("keeps secondary priority filters collapsed until requested", async () => {
    window.history.replaceState({}, "", "/priorities");
    const payload = createPriorityHeavyPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    // One name for this view everywhere a user reads it: the switch, the heading and the tab title.
    expect(await screen.findByRole("heading", { level: 1, name: "Grootste besparing" })).toBeInTheDocument();
    expect(document.title).toBe("Grootste besparing · Media Codec");
    // It is a view of Bibliotheek: that destination is current, Kwaliteit is not, and the switch marks the view.
    const primary = screen.getByRole("navigation", { name: "Hoofdnavigatie" });
    expect(within(primary).getByRole("link", { name: "Bibliotheek" })).toHaveAttribute("aria-current", "page");
    expect(within(primary).getByRole("link", { name: /^Kwaliteit/ })).not.toHaveAttribute("aria-current");
    expect(within(screen.getByRole("region", { name: "Mediafilters" })).getByRole("link", { name: "Grootste besparing" })).toHaveAttribute("aria-current", "page");
    expect(document.body).not.toHaveTextContent("Codec-inventaris");
    expect(document.body).not.toHaveTextContent("Codeckansen");
    expect(screen.queryByRole("combobox", { name: "Bron" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Type" })).not.toBeInTheDocument();

    const moreFilters = screen.getByRole("button", { name: "Meer filters" });
    expect(moreFilters).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(moreFilters);

    expect(screen.getByRole("combobox", { name: "Bron" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Type" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Minder filters" })).toHaveAttribute("aria-expanded", "true");
  });

  it("renders a live operations view in settings with webhook endpoints and recent activity", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => createDashboardPayload(),
    } as Response);

    render(<App />);

    fireEvent.click((await screen.findAllByRole("link", { name: /^Instellingen( \(|$)/ }))[0]!);

    expect(await screen.findByRole("heading", { name: "Instellingen", level: 1 })).toBeInTheDocument();
    expect(document.querySelector(".dashboard--settings > .route-header")).not.toBeInTheDocument();
    // The screen carries its own one-line page header with the refresh action; the shared route header stays out.
    expect(screen.getByRole("heading", { name: "Instellingen", level: 1 }).closest("header")).toContainElement(screen.getByRole("button", { name: "Vernieuwen" }));
    expect(screen.getByRole("button", { name: "Vernieuwen" })).toBeEnabled();
    expect(screen.getByText("Webhook-endpoints")).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/sonarr/i)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/radarr/i)).toBeInTheDocument();
    expect(screen.getByText("Webhookactiviteit")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Instellingen", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Instellingensecties" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Imports( \(|$)/ })).toHaveAttribute("href", "#source-monitoring");
    expect(screen.queryByText("Workflow views")).not.toBeInTheDocument();
    expect(screen.queryByText("Storage impact")).not.toBeInTheDocument();
    expect(screen.getByText("2 verwerkt")).toBeInTheDocument();
    expect(screen.getByText("1 mislukt")).toBeInTheDocument();
    expect(screen.getByText("2 natuurlijk")).toBeInTheDocument();
    expect(screen.getByText("1 test")).toBeInTheDocument();
    expect(screen.getAllByText("Natuurlijk event").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Laatste natuurlijk event").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Film verwijderd").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Bestand geïmporteerd").length).toBeGreaterThan(0);
    expect(screen.getByText("Severance · Good News About Hell")).toBeInTheDocument();
    expect(screen.getByText("/tv/Severance/Season 01/Severance - S01E01.mkv")).toBeInTheDocument();
  });

  it("loads advanced operations only when Beheer en herstel is opened", async () => {
    const operationsPayload = {
      backups: [],
      notifications: [],
      notificationRules: { backlogCountThreshold: null, syncFailureEnabled: true, updatedAt: null },
      security: {
        accessTokenConfigured: true,
        webhookSecretConfigured: true,
        publicBaseUrlConfigured: true,
        tlsConfigured: true,
        reverseProxyConfigured: true,
      },
      sync: { running: false, runs: [] },
      trends: [],
      integrations: { conversion: { configured: true, mode: "tdarr" as const }, audit: [] },
      sourceInstances: [],
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      return {
        ok: true,
        json: async () => url === "/api/operations" ? operationsPayload : createDashboardPayload(),
      } as Response;
    });

    render(<App />);
    fireEvent.click((await screen.findAllByRole("link", { name: /^Instellingen( \(|$)/ }))[0]!);

    expect(await screen.findByRole("heading", { name: "Instellingen", level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Continuïteit en geavanceerd beheer" })).not.toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value) === "/api/operations")).toBe(false);

    expect(screen.getByRole("heading", { level: 2, name: "Apparaten" })).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Weergave" }));
    expect(screen.queryByRole("heading", { level: 2, name: "Apparaten" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Weergave" })).toHaveAttribute("aria-current", "page");
    expect(fetchSpy.mock.calls.some(([value]) => String(value) === "/api/operations")).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: "Beheer en herstel" }));

    expect(await screen.findByRole("heading", { name: "Continuïteit en geavanceerd beheer" })).toBeInTheDocument();
    await waitFor(() => expect(fetchSpy.mock.calls.filter(([value]) => String(value) === "/api/operations")).toHaveLength(1));
  });

  it("progressively reveals longer webhook event history", async () => {
    const payload = createDashboardPayload();
    const recent = Array.from({ length: 7 }, (_, index) => ({
      ...payload.operations.webhooks.recent[0],
      // The heading of an event is its media title; an event type is named in Dutch, never shown raw.
      mediaTitle: `Event ${index + 1}`,
      externalId: `event:${index + 1}`,
      id: index + 1,
    }));
    const settingsPayload = {
      ...payload,
      operations: {
        ...payload.operations,
        webhooks: { ...payload.operations.webhooks, recent },
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => settingsPayload } as Response);

    render(<App />);
    fireEvent.click((await screen.findAllByRole("link", { name: /^Instellingen( \(|$)/ }))[0]!);

    fireEvent.click(await screen.findByRole("link", { name: /^Imports( \(|$)/ }));
    expect(await screen.findByText("Event 5")).toBeInTheDocument();
    expect(screen.queryByText("Event 6")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Alle 7 recente events tonen" }));
    expect(screen.getByText("Event 7")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Minder events tonen" }));
    expect(screen.queryByText("Event 6")).not.toBeInTheDocument();
  });

  it("loads the series route from a dedicated workspace endpoint instead of the full dashboard payload", async () => {
    window.history.replaceState({}, "", "/series");

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/series/detail")) {
        return {
          ok: true,
          json: async () => createSeriesDetailPayload(),
        } as Response;
      }

      if (url.startsWith("/api/platform/series")) {
        const parsedUrl = new URL(url, "http://localhost");

        if (parsedUrl.searchParams.get("includeItems") !== "false") {
          throw new Error(`Series list request should not embed episode details: ${url}`);
        }

        return {
          ok: true,
          json: async () => createSeriesWorkspacePayload(),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Andor/i }));
    expect(await screen.findByRole("heading", { name: "Andor" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Andor/i })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/series?"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/series/detail"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("loads the films route from a dedicated workspace endpoint instead of the full dashboard payload", async () => {
    window.history.replaceState({}, "", "/films");

    const payload = createDuplicateTitleFilmPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "films"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Scream \(1996/i }));
    expect(await screen.findByRole("heading", { name: "Scream" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Scream \(1996\)/i })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/films"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("opens the films on covers by default, by size after Op grootte and by title after Op titel", async () => {
    window.history.replaceState({}, "", "/films");
    const payload = createDuplicateTitleFilmPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.startsWith("/api/platform/films")) return { ok: true, json: async () => createMediaWorkspacePayload(payload, "films") } as Response;
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const filmRequests = () => fetchSpy.mock.calls.map(([value]) => new URL(String(value), "http://localhost")).filter((url) => url.pathname === "/api/platform/films");

    render(<App />);

    // Hybride v3: Covers first, so the first request carries no shelf order.
    await waitFor(() => expect(filmRequests().length).toBeGreaterThan(0));
    expect(filmRequests().some((url) => url.searchParams.get("sort") === "size")).toBe(false);
    fireEvent.click(await screen.findByRole("button", { name: "Op grootte" }));
    await waitFor(() => expect(filmRequests().some((url) => url.searchParams.get("sort") === "size" && url.searchParams.get("direction") === "desc")).toBe(true));
    // The view is not a filter: the address and the filter chips stay as they were.
    expect(window.location.search).not.toContain("sort=");
    fireEvent.click(await screen.findByRole("button", { name: "Op titel" }));
    await waitFor(() => expect(filmRequests().at(-1)?.searchParams.get("sort")).toBe("title"));
    expect(filmRequests().at(-1)?.searchParams.get("direction")).toBeNull();
    expect(window.localStorage.getItem("media-fidelity:library-view")).toBe("title");
  });

  it("polls live operations on library routes", async () => {
    window.history.replaceState({}, "", "/films");

    const payload = createDuplicateTitleFilmPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return { ok: true, json: async () => createMediaWorkspacePayload(payload, "films") } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Scream \(1996/i }));
    expect(await screen.findByRole("heading", { name: "Scream" })).toBeInTheDocument();
    await waitFor(() => {
      expect(fetchSpy.mock.calls.some(([value]) => /^\/api\/operations\/tdarr(?:\?|$)/.test(String(value)))).toBe(true);
    });
  });

  it("opens the library detail in the block under the list on a narrow screen and returns to the card", async () => {
    // The view these assertions read; the films and codec chances open on the shelves by default since De plank.
    window.localStorage.setItem("media-fidelity:library-view", "covers");
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 780px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.replaceState({}, "", "/films");
    const payload = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "films"),
        } as Response;
      }

      return {
        ok: true,
        json: async () => payload,
      } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    // Only the list is on the page; the detail opens in place in the block under it (De plank, no drawer any more)
    // and closing returns to the card.
    const card = await screen.findByRole("button", { name: /Dune: Part Two/i });
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(card);

    const block = await screen.findByRole("region", { name: "Gekozen titel" });
    expect(await within(block).findByRole("heading", { name: "Dune: Part Two" })).toBeInTheDocument();
    expect(within(block).queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(within(block).getByRole("button", { name: "Sluiten" }));

    expect(screen.queryByRole("region", { name: "Gekozen titel" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Dune: Part Two/i })).toHaveFocus();
    expect(screen.getByRole("button", { name: /Dune: Part Two/i })).toHaveAttribute("aria-pressed", "true");
  });

  it("loads the priorities route from a dedicated workspace endpoint instead of the full dashboard payload", async () => {
    window.history.replaceState({}, "", "/priorities");

    const payload = createPriorityHeavyPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Movie 01/i }));
    expect(await screen.findByRole("heading", { name: "Movie 01" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Movie 09/i })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/priorities"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("moves the selected library detail with arrow-key navigation", async () => {
    // The view these assertions read; the films and codec chances open on the shelves by default since De plank.
    window.localStorage.setItem("media-fidelity:library-view", "list");
    window.history.replaceState({}, "", "/priorities");

    const payload = createPriorityHeavyPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Movie 01/i }));
    expect(await screen.findByRole("heading", { name: "Movie 01" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Movie 02/i })).toBeInTheDocument();

    const firstRow = screen.getByRole("button", { name: /Movie 01/i });

    await act(async () => {
      fireEvent.keyDown(firstRow, { key: "ArrowDown" });
    });

    expect(await screen.findByRole("heading", { name: "Movie 02" })).toBeInTheDocument();
    // The keyboard choice is a choice: the row is marked, and nothing opens over the list.
    expect(screen.getByRole("button", { name: /Movie 02/i })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps a keyboard-selected series active while lazy detail reloads", async () => {
    window.history.replaceState({}, "", "/series");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const parsedUrl = new URL(url, "http://localhost");
      const selectedId = parsedUrl.searchParams.get("selectedId") ?? undefined;

      if (url.startsWith("/api/platform/series/detail")) {
        return {
          ok: true,
          json: async () => createKeyboardSeriesDetailPayload(selectedId),
        } as Response;
      }

      if (url.startsWith("/api/platform/series")) {
        return {
          ok: true,
          json: async () => createKeyboardSeriesWorkspacePayload(selectedId),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /#LikeMe/i }));
    expect(await screen.findByRole("heading", { name: "#LikeMe" })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: /#LikeMe/i }), { key: "j" });

    expect(await screen.findByRole("heading", { name: "100 Things to Do Before High School" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /100 Things to Do Before High School/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("hydrates active filters from the URL and passes them to the workspace endpoint", async () => {
    window.history.replaceState(
      {},
      "",
      "/priorities?codec=h265&status=non-av1&source=radarr&mediaType=movie&minSizeBytes=8000000000&search=Dune",
    );

    const payload = createDashboardPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /Dune: Part Two/i }));
    expect(await screen.findByRole("heading", { name: "Dune: Part Two" })).toBeInTheDocument();

    const priorityRequest = fetchSpy.mock.calls.map(([value]) => String(value)).find((url) => url.startsWith("/api/platform/priorities"));

    expect(priorityRequest).toContain("codec=h265");
    expect(priorityRequest).toContain("status=non-av1");
    expect(priorityRequest).toContain("source=radarr");
    expect(priorityRequest).toContain("mediaType=movie");
    expect(priorityRequest).toContain("minSizeBytes=8000000000");
    expect(priorityRequest).toContain("search=Dune");
  });

  it("offers a CSV export link for filtered media workspaces", async () => {
    window.history.replaceState({}, "", "/priorities?codec=h265&status=non-av1");

    const payload = createPriorityHeavyPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    const exportLink = await screen.findByRole("link", { name: /CSV exporteren/i });

    expect(exportLink).toHaveAttribute(
      "href",
      "/api/platform/priorities/export.csv?status=non-av1&codec=h265",
    );
  });

  it("surfaces priority score context in both the ranked row and detail pane", async () => {
    // The view these assertions read; the films and codec chances open on the shelves by default since De plank.
    window.localStorage.setItem("media-fidelity:library-view", "list");
    window.history.replaceState({}, "", "/priorities");

    const payload = createPriorityHeavyPayload();
    const scoredItem = {
      ...payload.items[1],
      priorityBand: "critical" as const,
      priorityReasons: ["HEVC/H.265 biedt een gerichte opslagkans", "Groot bestand boven 8 GB", "4K/UHD-bron"],
      priorityScore: 92,
    };
    const fetchPayload = createMediaWorkspacePayload(payload, "priorities", {
      items: [scoredItem],
      selectedId: scoredItem.id,
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => fetchPayload,
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    const priorityButton = await screen.findByRole("button", { name: /Movie 01/i });
    expect(priorityButton.closest("tr")).toHaveTextContent("92");
    expect(priorityButton).toHaveAccessibleName(/Codeckans 92, Kritiek/);
    expect(screen.getByText("Alleen-lezen controle")).toBeInTheDocument();
    fireEvent.click(priorityButton);
    expect(await within(await screen.findByLabelText("Mediadetails")).findByText("Codeckans")).toBeInTheDocument();
    expect(screen.getAllByText("92")).toHaveLength(2);
    // The row carries the main reason for its position; every reason stays in the detail.
    expect(priorityButton).toHaveTextContent("HEVC/H.265 biedt een gerichte opslagkans");
    expect(priorityButton).not.toHaveTextContent("Groot bestand boven 8 GB");
    const detail = screen.getByLabelText("Mediadetails");
    expect(within(detail).getByText("HEVC/H.265 biedt een gerichte opslagkans")).toBeInTheDocument();
    expect(within(detail).getByText("Groot bestand boven 8 GB")).toBeInTheDocument();
  });

  it("loads priorities in bounded pages and appends the next page on demand", async () => {
    window.history.replaceState({}, "", "/priorities");

    const payload = createLargePriorityPayload();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        const parsedUrl = new URL(url, "http://localhost");
        const limit = Number(parsedUrl.searchParams.get("limit") ?? 100);
        const offset = Number(parsedUrl.searchParams.get("offset") ?? 0);

        return {
          ok: true,
          json: async () => createPagedMediaWorkspacePayload(payload, "priorities", { limit, offset }),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    // The route chunk loads lazily; under a full parallel suite that can take seconds.
    const slow = { timeout: 15_000 };
    fireEvent.click(await screen.findByRole("button", { name: /Movie 001/i }, slow));
    expect(await screen.findByRole("heading", { name: "Movie 001" }, slow)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Movie 100/i }, slow)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Movie 101/i })).not.toBeInTheDocument();
    expect(screen.getByText("1-100 van 125 codeckandidaten getoond")).toBeInTheDocument();
    // The system signal reads its own endpoints on every route; the first priorities read is the bounded page.
    expect(fetchSpy.mock.calls.find(([value]) => String(value).startsWith("/api/platform/priorities"))?.[0].toString()).toContain("limit=100");

    fireEvent.click(screen.getByRole("button", { name: "Nog 25 laden" }));

    await waitFor(() => expect(screen.getByRole("button", { name: /Movie 125/i })).toBeInTheDocument(), { timeout: 15_000 });
    expect(fetchSpy.mock.calls.some(([value]) => String(value).includes("offset=100"))).toBe(true);
    expect(screen.getByText("1-125 van 125 codeckandidaten getoond")).toBeInTheDocument();
  }, 45_000);

  it("disambiguates films with the same title by showing the release year in the browser list", async () => {
    // Bibliotheek opens De wand since the wall; this test starts on the film list itself.
    window.history.replaceState({}, "", "/films");
    const payload = createDuplicateTitleFilmPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "films"),
        } as Response;
      }

      return {
        ok: true,
        json: async () => payload,
      } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Scream \(1996\)/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Scream \(2022\)/i })).toBeInTheDocument();
  });

  it("keeps technical file details out of the priority list while preserving title context", async () => {
    // The view these assertions read; the films and codec chances open on the shelves by default since De plank.
    window.localStorage.setItem("media-fidelity:library-view", "list");
    window.history.replaceState({}, "", "/priorities");
    const payload = createPriorityHeavyPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/priorities")) {
        return {
          ok: true,
          json: async () => createMediaWorkspacePayload(payload, "priorities"),
        } as Response;
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    const priorityButton = await screen.findByRole("button", { name: /Movie 01/i });
    expect(priorityButton).toHaveTextContent("2020");
    // The row is a table row now: the resolution has its own cell beside the title.
    const priorityRow = priorityButton.closest("tr")!;
    expect(priorityRow).toHaveTextContent("2160p");
    expect(priorityRow).not.toHaveTextContent("/mnt/movies");
  });

  it("shows a loading library state instead of an empty-results state during the first fetch", () => {
    window.history.replaceState({}, "", "/priorities");
    const deferred = createDeferredResponse();
    vi.spyOn(globalThis, "fetch").mockReturnValue(deferred.promise);

    render(<App />);

    expect(screen.getByText("Bibliotheek laden...")).toBeInTheDocument();
    expect(screen.queryByText("No priority titles matched the active filters.")).not.toBeInTheDocument();
  });

  it("keeps a successful fetch visible even when shell persistence hits the browser storage quota", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      return { ok: true, json: async () => url.startsWith("/api/platform/quality-control") ? createQualityControlPayload() : createShellSnapshot() } as Response;
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Voor jou" })).toBeInTheDocument();
    // The shell snapshot is shown: Net binnen is loaded, not unknown (the file count left Overzicht with its page header).
    const recent = await screen.findByRole("region", { name: "Net binnen" });
    expect(within(recent).queryByText("onbekend")).toBeNull();
    expect(within(recent).queryByText("De bibliotheek is nog niet geladen.")).toBeNull();
  });

  describe("an honest signal after an error or an action", () => {
    const activityPayload = { generatedAt: "2026-07-09T10:00:00.000Z", audit: { available: true, status: "idle", phase: "idle", phaseLabel: "Idle", completed: 0, total: 0, percent: 0, currentFile: null, startedAt: null, updatedAt: null, elapsedSeconds: null, etaSeconds: null, throughputPerHour: null, freshnessSeconds: null } };
    const transcode = { id: "w1", type: "transcodegpu", file: "/mnt/media/Films/A.mkv", progress: 40, fps: 30, eta: "5m", stage: "AV1 encode", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null };
    const node = (paused = false) => ({ id: "node", name: "GPU node", paused, workers: 1, activeWorkers: paused ? 0 : 1, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: paused ? [] : [transcode] });
    const tdarrPayload = (paused = false) => ({
      configured: true, reachable: true, version: "2.86.01", queue: [], error: null, nodes: [node(paused)],
      globalPause: { paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null },
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
    });
    type Sources = { quality: boolean; tdarr: boolean; paused: boolean };
    /** Every source answers until its flag says it fails; the counts of reads per endpoint are kept. */
    function serve(sources: Sources) {
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = new URL(String(input), "http://localhost");
        const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
        const fail = { ok: false, status: 502, json: async () => ({}) } as Response;
        if (url.pathname === "/api/platform/quality-control") return sources.quality ? ok(createQualityControlPayload()) : fail;
        if (url.pathname === "/api/platform/activity") return ok(activityPayload);
        if (url.pathname === "/api/operations/tdarr") return sources.tdarr ? ok(tdarrPayload(sources.paused)) : fail;
        if (url.pathname === "/api/operations/tdarr/source-problems") return ok({ items: [] });
        if (url.pathname === "/api/operations/tdarr/nodes/node" && init?.method === "PATCH") {
          sources.paused = JSON.parse(String(init.body)).paused;
          return ok({ node: node(sources.paused), changed: true });
        }
        if (url.pathname === "/api/platform/films") return ok(createMediaWorkspacePayload(createDashboardPayload(), "films"));
        if (url.pathname.startsWith("/api/operations/")) return fail;
        return ok(createShellSnapshot());
      });
    }
    const reads = (spy: ReturnType<typeof serve>, path: string) => spy.mock.calls.filter(([input]) => new URL(String(input), "http://localhost").pathname === path).length;
    const blocker = () => screen.getByRole("region", { name: "Blokkade" });
    const STALE_LINE = /Laatst bijgewerkt om \d{2}:\d{2}\. Wat van Tdarr komt, is onbekend\./;

    it("marks the signal unconfirmed when the Tdarr read fails after a success", async () => {
      window.history.replaceState({}, "", "/processing?tab=nu");
      const sources = { quality: true, tdarr: true, paused: false };
      serve(sources);
      render(<App />);
      expect(await screen.findByText(/^Live · Tdarr/)).toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Blokkade" })).toBeNull();

      sources.tdarr = false;
      fireEvent.click(await screen.findByRole("button", { name: "Vernieuwen" }));
      // De plank: the strip with its dashes is gone; the blocker line says what is unknown, on every route.
      await waitFor(() => expect(blocker()).toHaveTextContent(STALE_LINE));
      expect(document.querySelector(".rk-live__time")).toHaveTextContent(/^verouderd · /);
      expect(document.querySelector(".rk-live__dot")).toHaveAttribute("data-breathing", "false");
      // The last snapshot may stay readable on Verwerking, but it is not called live any more.
      expect(screen.queryByText(/^Live · Tdarr/)).not.toBeInTheDocument();
    });

    it("shows stale quality counts as unknown on every route", async () => {
      window.history.replaceState({}, "", "/films");
      const sources = { quality: true, tdarr: true, paused: false };
      const spy = serve(sources);
      render(<App />);
      await waitFor(() => expect(reads(spy, "/api/platform/quality-control")).toBeGreaterThan(0));
      await waitFor(() => expect(document.querySelector(".rk-live__time")).not.toHaveTextContent(/—/));
      expect(screen.queryByRole("region", { name: "Blokkade" })).toBeNull();

      sources.quality = false;
      fireEvent.click(await screen.findByRole("button", { name: "Vernieuwen" }));
      // Bibliotheek: the failed quality read is no longer shown as fresh. De plank: the strip with its dashes is gone;
      // the blocker line names the age of the data.
      await waitFor(() => expect(blocker()).toHaveTextContent(STALE_LINE));
      expect(document.querySelector(".rk-live__time")).toHaveTextContent(/^verouderd · /);
      // Instellingen: the same.
      fireEvent.click(screen.getAllByRole("link", { name: "Instellingen" })[0]!);
      await waitFor(() => expect(window.location.pathname).toBe("/settings"));
      expect(blocker()).toHaveTextContent(STALE_LINE);
      expect(document.querySelector(".rk-live__time")).toHaveTextContent(/^verouderd · /);
    });

    it("Vernieuwen also refreshes live operations and source problems", async () => {
      const spy = serve({ quality: true, tdarr: true, paused: false });
      render(<App />);
      await screen.findByRole("heading", { name: "Voor jou" });
      await waitFor(() => expect(reads(spy, "/api/operations/tdarr/source-problems")).toBeGreaterThan(0));
      const before = ["/api/platform/activity", "/api/operations/tdarr", "/api/operations/tdarr/source-problems", "/api/platform/quality-control"].map((path) => reads(spy, path));
      fireEvent.click(await screen.findByRole("button", { name: "Vernieuwen" }));
      await waitFor(() => {
        const after = ["/api/platform/activity", "/api/operations/tdarr", "/api/operations/tdarr/source-problems", "/api/platform/quality-control"].map((path) => reads(spy, path));
        after.forEach((count, index) => expect(count).toBeGreaterThan(before[index]!));
      });
    });

    it("refreshes the signal and the sentence right after pausing the node", async () => {
      window.history.replaceState({}, "", "/processing?tab=beheer");
      const sources = { quality: true, tdarr: true, paused: false };
      const spy = serve(sources);
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Pauzeer node" }));
      const before = ["/api/operations/tdarr", "/api/platform/quality-control", "/api/operations/tdarr/source-problems"].map((path) => reads(spy, path));
      fireEvent.click(screen.getByRole("button", { name: "Bevestig pauzeren" }));
      // No poll interval passes: the action itself reads the signal again, and the block follows it.
      // De plank: the strip that showed "Bezig 0" is gone; the reads below prove the signal was read again.
      expect(await screen.findByRole("button", { name: "Hervat node" })).toBeInTheDocument();
      const after = ["/api/operations/tdarr", "/api/platform/quality-control", "/api/operations/tdarr/source-problems"].map((path) => reads(spy, path));
      after.forEach((count, index) => expect(count).toBeGreaterThan(before[index]!));
    });

    it("a dashboard read error is not called Bronwaarschuwing and is announced once", async () => {
      const sources = { quality: true, tdarr: true, paused: false };
      serve(sources);
      render(<App />);
      await screen.findByRole("heading", { name: "Voor jou" });
      sources.quality = false;
      fireEvent.click(await screen.findByRole("button", { name: "Vernieuwen" }));
      await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));
      // The sources (Sonarr, Radarr) are fine: the dashboard backend failed. No source warning, no sync banner.
      expect(screen.queryByText("Bronwaarschuwing")).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Synchronisatiestatus" })).not.toBeInTheDocument();
      expect(screen.queryByText(/Bronnen vragen aandacht/)).not.toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("De laatst geladen gegevens blijven zichtbaar");
    });
  });

  describe("De wand on /bibliotheek", () => {
    const GB = 1e9;
    const TB = 1e12;
    /** Films fill three shelves (2,43 TB); Andor alone fills three shelves of series (2,3 TB). */
    function createWallPayload(): LibraryWallPayload {
      const filler = (index: number): WallFilm => ({ id: 1000 + index, title: `Vulfilm ${index + 1}`, year: "2020", bytes: 100 * GB, status: "av1", codec: "av1", posterUrl: null, resolution: "1080p" });
      const films: WallFilm[] = [
        { id: 101, title: "Dune: Part Two", year: "2024", bytes: 30 * GB, status: "non-av1", codec: "h265", posterUrl: null, resolution: "2160p" },
        ...Array.from({ length: 24 }, (_, index) => filler(index)),
      ];
      const series = [{ id: "series:andor::mnt/series/andor", title: "Andor", episodes: 2, bytes: 2.3 * TB, av1Bytes: 1.1 * TB, hevcBytes: 1.2 * TB, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, posterUrl: null }];
      return {
        generatedAt: "2026-12-17T10:00:00.000Z",
        totals: { bytes: 4.73 * TB, av1Bytes: 0, hevcBytes: 0, h264Bytes: 0, otherBytes: 0, unknownBytes: 0, films: { count: films.length, bytes: 2.43 * TB }, series: { count: 1, bytes: 2.3 * TB } },
        films,
        series,
        unsized: { films: 0, episodes: 0 },
      };
    }
    const downedArray = {
      configured: true, reachable: true, version: "2.86.01", queue: [], error: null, nodes: [],
      globalPause: { paused: false, reason: null, checkedAt: new Date().toISOString(), stale: false, error: null },
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
      arrayState: { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] },
    };
    function serveWall(options: { arrayDown?: boolean } = {}) {
      const base = createDashboardPayload();
      return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = new URL(String(input), "http://localhost");
        const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
        if (url.pathname === "/api/platform/library/wall") return ok(createWallPayload());
        if (url.pathname === "/api/platform/films") return ok(createMediaWorkspacePayload(base, "films", { selectedId: Number(url.searchParams.get("selectedId")) }));
        if (url.pathname === "/api/platform/series") return ok(createSeriesWorkspacePayload());
        if (url.pathname === "/api/platform/series/detail") return ok(createSeriesDetailPayload());
        if (url.pathname === "/api/platform/quality-control") return ok(createQualityControlPayload());
        if (url.pathname === "/api/operations/tdarr" && options.arrayDown) return ok(downedArray);
        if (url.pathname === "/api/platform/activity" && options.arrayDown) return ok({ generatedAt: "2026-07-09T10:00:00.000Z", audit: { available: true, status: "idle", phase: "idle", phaseLabel: "Idle", completed: 0, total: 0, percent: 0, currentFile: null, startedAt: null, updatedAt: null, elapsedSeconds: null, etaSeconds: null, throughputPerHour: null, freshnessSeconds: null } });
        if (url.pathname === "/api/operations/tdarr/source-problems") return ok({ items: [] });
        if (url.pathname.startsWith("/api/operations/") || url.pathname === "/api/platform/activity") return { ok: false, status: 503, json: async () => ({}) } as Response;
        return ok(createShellSnapshot());
      });
    }
    const params = () => new URLSearchParams(window.location.search);
    const shelfButton = (number: number) => screen.getByRole("button", { name: new RegExp(`^Plank ${number}, `) });

    it("kind, filters and zoom live in the URL", async () => {
      window.history.replaceState({}, "", "/bibliotheek");
      serveWall();
      const push = vi.spyOn(window.history, "pushState");
      const replace = vi.spyOn(window.history, "replaceState");
      render(<App />);
      await screen.findByRole("button", { name: /^Plank 3, films/ });
      expect(document.title).toBe("Bibliotheek · Media Codec");
      expect(within(screen.getByRole("navigation", { name: "Hoofdnavigatie" })).getByRole("link", { name: "Bibliotheek" })).toHaveAttribute("aria-current", "page");

      // Choosing Series is a step of its own in the history.
      fireEvent.click(screen.getByRole("tab", { name: /^Series/ }));
      expect(window.location.pathname).toBe("/bibliotheek");
      expect(window.location.search).toBe("?soort=series");
      expect(push).toHaveBeenLastCalledWith(expect.anything(), "", "/bibliotheek?soort=series");
      expect(await screen.findByRole("button", { name: /^Plank 1, series/ })).toBeInTheDocument();

      // A filter replaces the entry, so Back is not flooded with every click.
      const pushes = push.mock.calls.length;
      fireEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Nog om te zetten" }));
      expect(params().get("status")).toBe("niet");
      expect(params().get("soort")).toBe("series");
      expect(push.mock.calls.length).toBe(pushes);
      expect(replace).toHaveBeenLastCalledWith(expect.anything(), "", "/bibliotheek?soort=series&status=niet");

      // Back to the films: the status exists there too and stays.
      fireEvent.click(screen.getByRole("tab", { name: /^Films/ }));
      expect(window.location.search).toBe("?status=niet");

      // Shelf 3 zooms in; choosing a title is one more step.
      fireEvent.click(await screen.findByRole("button", { name: /^Plank 3, films/ }));
      expect(params().get("plank")).toBe("3");
      expect(await screen.findByRole("region", { name: "Plank 3 van dichtbij" })).toBeInTheDocument();
      const spines = within(screen.getByRole("group", { name: "Ruggen van plank 3" })).getAllByRole("button");
      fireEvent.click(spines[spines.length - 1]!);
      expect(params().get("titel")).toMatch(/^film:\d+$/);
      expect(params().get("plank")).toBe("3");
      expect(push).toHaveBeenLastCalledWith(expect.anything(), "", expect.stringMatching(/^\/bibliotheek\?plank=3&titel=film%3A\d+&status=niet$/));

      // Browser back: first the choice goes, then the zoom; the wall comes back with focus on shelf 3.
      await act(async () => { window.history.back(); await new Promise((resolve) => window.setTimeout(resolve, 30)); });
      await waitFor(() => expect(params().get("titel")).toBeNull());
      expect(screen.getByRole("region", { name: "Plank 3 van dichtbij" })).toBeInTheDocument();
      await act(async () => { window.history.back(); await new Promise((resolve) => window.setTimeout(resolve, 30)); });
      await waitFor(() => expect(screen.queryByRole("region", { name: "Plank 3 van dichtbij" })).toBeNull());
      expect(window.location.search).toBe("?status=niet");
      await waitFor(() => expect(shelfButton(3)).toHaveFocus());
      expect(shelfButton(3)).toHaveAttribute("tabindex", "0");
    });

    it("opens a zoom with its filter straight from the address", async () => {
      window.history.replaceState({}, "", "/bibliotheek?soort=series&plank=3&status=niet&codec=h264");
      serveWall();
      render(<App />);
      const zoom = await screen.findByRole("region", { name: "Plank 3 van dichtbij" });
      expect(zoom).toHaveTextContent("Series");
      expect(within(zoom).getByRole("group", { name: "Ruggen van plank 3" })).toBeInTheDocument();
      expect(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Nog om te zetten" })).toHaveAttribute("aria-pressed", "true");
      // Opening it did not rewrite the address.
      expect(window.location.search).toBe("?soort=series&plank=3&status=niet&codec=h264");
      // The wall's codec is not a filter of the lists: the links of the bar stay clean.
      expect(screen.getAllByRole("link", { name: /^Overzicht( \(|$)/ })[0]).toHaveAttribute("href", "/");

      // "← Hele wand" is a step back to the wall that keeps kind and filter, with focus on the shelf it left.
      fireEvent.click(within(zoom).getByRole("button", { name: "← Hele wand" }));
      expect(window.location.search).toBe("?soort=series&status=niet&codec=h264");
      await waitFor(() => expect(shelfButton(3)).toHaveFocus());
    });

    it("the list links carry filters", async () => {
      window.history.replaceState({}, "", "/bibliotheek?q=dune&status=niet&codec=hevc&res=4k");
      const spy = serveWall();
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Alle films als lijst" }));
      expect(window.location.pathname).toBe("/films");
      // Mapped where the list has the filter; the wall's own bands (resolution, size) are not invented into it.
      expect(params().get("search")).toBe("dune");
      expect(params().get("status")).toBe("non-av1");
      expect(params().get("codec")).toBe("h265");
      expect(params().get("resolution")).toBeNull();
      expect(await screen.findByRole("heading", { level: 1, name: "Films" })).toBeInTheDocument();
      await waitFor(() => expect(spy.mock.calls.some(([input]) => { const url = new URL(String(input), "http://localhost"); return url.pathname === "/api/platform/films" && url.searchParams.get("status") === "non-av1" && url.searchParams.get("codec") === "h265"; })).toBe(true));
      // The Bibliotheek destination stays current on the list.
      expect(within(screen.getByRole("navigation", { name: "Hoofdnavigatie" })).getByRole("link", { name: "Bibliotheek" })).toHaveAttribute("aria-current", "page");
      expect(within(screen.getByRole("navigation", { name: "Hoofdnavigatie" })).getByRole("link", { name: "Bibliotheek" })).toHaveAttribute("href", "/films?search=dune&status=non-av1&codec=h265");

      // Back on the wall; Deels omgezet has no counterpart in the series list and is left out.
      cleanup();
      window.history.replaceState({}, "", "/bibliotheek?soort=series&status=deels&codec=h264");
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Alle series als lijst" }));
      expect(window.location.pathname).toBe("/series");
      expect(params().get("status")).toBeNull();
      expect(params().get("codec")).toBe("h264");

      // The series list's status av1 means "has an AV1 episode", not "Helemaal AV1": it is not passed along.
      cleanup();
      window.history.replaceState({}, "", "/bibliotheek?soort=series&status=av1");
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Alle series als lijst" }));
      expect(window.location.pathname).toBe("/series");
      expect(params().get("status")).toBeNull();

      // For films "Al in AV1" means the same in the list.
      cleanup();
      window.history.replaceState({}, "", "/bibliotheek?status=av1");
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Alle films als lijst" }));
      expect(params().get("status")).toBe("av1");
    });

    it("Escape that lets a chosen title go replaces the history entry", async () => {
      window.history.replaceState({}, "", "/bibliotheek?plank=3&titel=film%3A101");
      serveWall();
      render(<App />);
      const zoom = await screen.findByRole("region", { name: "Plank 3 van dichtbij" });
      const push = vi.spyOn(window.history, "pushState");
      const replace = vi.spyOn(window.history, "replaceState");
      const chosen = within(within(zoom).getByRole("group", { name: "Ruggen van plank 3" })).getByRole("button", { pressed: true });
      fireEvent.keyDown(chosen, { key: "Escape" });
      expect(window.location.search).toBe("?plank=3");
      expect(push).not.toHaveBeenCalled();
      expect(replace).toHaveBeenLastCalledWith(expect.anything(), "", "/bibliotheek?plank=3");
    });

    it("a status Onbekend the kind cannot offer falls back to Alles, also in the address", async () => {
      window.history.replaceState({}, "", "/bibliotheek?status=onbekend&q=dune");
      serveWall();
      const push = vi.spyOn(window.history, "pushState");
      const replace = vi.spyOn(window.history, "replaceState");
      render(<App />);
      await screen.findByRole("button", { name: /^Plank 3, films/ });
      const status = screen.getByRole("group", { name: "Status" });
      expect(within(status).queryByRole("button", { name: "Onbekend" })).toBeNull();
      expect(within(status).getByRole("button", { name: "Alles" })).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(window.location.search).toBe("?q=dune"));
      expect(replace).toHaveBeenLastCalledWith(expect.anything(), "", "/bibliotheek?q=dune");
      expect(push).not.toHaveBeenCalled();

      // The same in a zoom.
      cleanup();
      window.history.replaceState({}, "", "/bibliotheek?soort=series&plank=1&status=onbekend");
      render(<App />);
      await screen.findByRole("region", { name: "Plank 1 van dichtbij" });
      expect(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: "Alles" })).toHaveAttribute("aria-pressed", "true");
      await waitFor(() => expect(window.location.search).toBe("?soort=series&plank=1"));
    });

    it("Dossier openen goes to the existing detail", async () => {
      window.history.replaceState({}, "", "/bibliotheek?plank=1&titel=film%3A101");
      const spy = serveWall();
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Dossier openen" }));
      expect(window.location.pathname).toBe("/films");
      await waitFor(() => expect(spy.mock.calls.some(([input]) => { const url = new URL(String(input), "http://localhost"); return url.pathname === "/api/platform/films" && url.searchParams.get("selectedId") === "101"; })).toBe(true));
      expect(await within(await screen.findByLabelText("Mediadetails")).findByRole("heading", { name: "Dune: Part Two" })).toBeInTheDocument();
      expect(screen.queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();

      cleanup();
      window.history.replaceState({}, "", "/bibliotheek?soort=series&plank=1&titel=serie%3Aseries%3Aandor%3A%3Amnt%2Fseries%2Fandor");
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Dossier openen" }));
      expect(window.location.pathname).toBe("/series");
      expect(await screen.findByRole("button", { name: /^Andor,/ })).toHaveAttribute("aria-pressed", "true");
    });

    it("the blocker line stays above the wall", async () => {
      window.history.replaceState({}, "", "/bibliotheek");
      serveWall({ arrayDown: true });
      render(<App />);
      const wall = await screen.findByRole("region", { name: "De wand" });
      const blocker = () => screen.getByRole("region", { name: "Blokkade" });
      await waitFor(() => expect(blocker()).toHaveTextContent("Array niet volledig"));
      expect(blocker()).toHaveAttribute("data-blocked", "true");
      expect(blocker().compareDocumentPosition(wall) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });
});
