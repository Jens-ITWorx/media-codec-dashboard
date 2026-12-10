import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, act, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import type { DashboardItem, DashboardPayload, LedgerPayload, MediaWorkspacePayload, QualityControlWorkspace } from "../lib/types";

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

describe("App", () => {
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
    await screen.findByRole("heading", { name: "Previous film" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { target: { value: "Chosen target" } });
    fireEvent.click(screen.getByRole("button", { name: "Zoekopdracht uitvoeren" }));
    const dialog = await screen.findByRole("dialog", { name: "Zoeken in je bibliotheek" });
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
    const search = screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" });
    const shortcut = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
    const handled = vi.spyOn(shortcut, "preventDefault");
    window.dispatchEvent(shortcut);
    expect(search).toHaveFocus();
    expect(handled).toHaveBeenCalledTimes(1); // one owner for the shortcut, no duplicate listener
    fireEvent.change(screen.getByRole("combobox", { name: "Zoeken in" }), { target: { value: "series" } });
    fireEvent.change(search, { target: { value: "Andor" } });
    fireEvent.click(screen.getByRole("button", { name: "Zoekopdracht uitvoeren" }));
    expect(window.location.pathname).toBe("/series");
    expect(window.location.search).toContain("search=Andor");
    expect(window.location.search).not.toContain("codec=av1");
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
    expect(document.title).toBe("Inzichten · Resultaten · Media Fidelity Control");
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
    expect(document.title).toBe("Geschiedenis · Resultaten · Media Fidelity Control");
    expect(screen.getByRole("heading", { level: 1, name: "Resultaten" })).toBeInTheDocument();
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("aria-current", "page");
    await waitFor(() => expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/ledger?"))).toBe(true));

    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/codec-lab/"))).toBe(false);
    fireEvent.click(tabsAfter.getByRole("link", { name: "Codec Lab" }));
    expect(window.location.pathname).toBe("/codec-lab");
    expect(await screen.findByText("Geen geïmporteerde experimenten")).toBeInTheDocument();
    expect(tabsAfter.getByRole("link", { name: "Codec Lab" })).toHaveAttribute("aria-current", "page");
    expect(primary.getByRole("link", { name: "Resultaten" })).toHaveAttribute("aria-current", "page");
    expect(document.title).toBe("Codec Lab · Resultaten · Media Fidelity Control");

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
    expect(document.title).toBe("Films · Media Fidelity Control");
    const link = screen.getByRole("link", { name: "Series", hidden: true });
    expect(link).toHaveAttribute("href", "/series?search=film");
    for (const modifier of ["ctrlKey", "metaKey", "shiftKey", "altKey"]) {
      expect(fireEvent.click(link, { [modifier]: true })).toBe(true);
      expect(window.location.pathname).toBe("/films");
    }
    fireEvent.click(screen.getByRole("link", { name: /^Overzicht( \(|$)/ }));
    expect(window.location.pathname).toBe("/");
    expect(document.getElementById("main-content")).toHaveFocus();
    expect(document.title).toContain("Media Fidelity Control");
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
    expect(await screen.findByRole("heading", { name: "Overzicht" })).toBeInTheDocument();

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
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Overzicht" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Te doen" })).toBeInTheDocument();
    const pipeline = screen.getByRole("navigation", { name: "Pijplijn" });
    expect(within(pipeline).getByRole("link", { name: /Bibliotheek\s*4\s*bestanden/ })).toBeInTheDocument();
    // Without a live snapshot the queue and the running work are unknown: no pipeline stage and no invented count.
    expect(within(pipeline).queryByRole("link", { name: /In wachtrij|Bezig/ })).toBeNull();
    expect(screen.queryByText("In wachtrij")).toBeNull();
    expect(screen.queryByText("Bezig")).toBeNull();
    expect(screen.getByRole("heading", { name: "Lopende taak nog niet bevestigd" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Net binnen" })).toBeInTheDocument();
    // "Meer details" is gone: the import is one poster, its reason in the tooltip; the lifecycle counts are on Inzichten.
    expect(screen.queryByRole("heading", { name: "Recente imports" })).toBeNull();
    expect(await screen.findAllByText(/(?:^|· )Geanalyseerd$/)).toHaveLength(1);
    expect(screen.getByTitle(/Bron geschikt\. Wacht op toelating; capaciteit, prioriteit en veiligheidscontroles bepalen de start\./)).toBeInTheDocument();
    expect(screen.queryByText("75% bronbewijs")).toBeNull();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/settings"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/quality-control"))).toBe(true);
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
    // Top bar on wide screens, page header on phones; CSS shows one of the two.
    expect(screen.getAllByText("Bronwaarschuwing")).toHaveLength(2);
    expect(document.querySelector(".route-header__phone-status .ds-status--warning")).not.toBeNull();
    expect(screen.getByRole("heading", { name: "Te doen" })).toBeInTheDocument();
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

    expect(await screen.findByRole("heading", { name: "Te doen" })).toBeInTheDocument();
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

  it("keeps the library filters and search when a drawer on Verwerking opens and closes, however it closes", async () => {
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
    expect(await screen.findByRole("searchbox", { name: "Zoek in de mediabibliotheek" })).toHaveValue("Dune");
    fireEvent.click(screen.getAllByRole("link", { name: /^Verwerking( \(|$)/ })[0]!);
    // The drawer lives under Beheer; choosing that tab writes `?tab=beheer` into the address (Afwerking slice 1).
    fireEvent.click(await screen.findByRole("tab", { name: /^Beheer/ }));
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("beheer");
    const trigger = await screen.findByRole("button", { name: "Beheren" });
    const drawer = () => screen.queryByRole("dialog");
    const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 20)); });

    // The close button, Escape, the backdrop and the phone's Back button.
    const closers: Array<() => void> = [
      () => fireEvent.click(within(drawer()!).getAllByRole("button").find((button) => /Sluit/.test(button.textContent ?? "") || button.getAttribute("aria-label")?.startsWith("Sluit"))!),
      () => fireEvent.keyDown(document, { key: "Escape" }),
      () => fireEvent.click(document.querySelector(".dialog-drawer-backdrop")!),
      () => window.history.back(),
    ];
    for (const close of closers) {
      fireEvent.click(trigger);
      expect(drawer()).not.toBeNull();
      close();
      await waitFor(() => expect(drawer()).toBeNull());
      await settle();
      expect(window.location.pathname).toBe("/processing");
    }

    expect(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" })).toHaveValue("Dune");
    fireEvent.click(screen.getAllByRole("link", { name: /^Bibliotheek( \(|$)/ })[0]!);
    expect(await screen.findByRole("searchbox", { name: "Titel zoeken" })).toHaveValue("Dune");
    expect(new URLSearchParams(window.location.search).get("search")).toBe("Dune");
    expect(new URLSearchParams(window.location.search).get("status")).toBe("non-av1");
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
    await screen.findByRole("searchbox", { name: "Zoek in de mediabibliotheek" });
    const lengthBefore = window.history.length;
    fireEvent.change(screen.getByRole("searchbox", { name: "Zoek in de mediabibliotheek" }), { target: { value: base.items[0]!.title } });
    fireEvent.click(screen.getByRole("button", { name: "Zoekopdracht uitvoeren" }));
    const dialog = await screen.findByRole("dialog", { name: "Zoeken in je bibliotheek" });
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

    expect(await screen.findByRole("heading", { name: "Overzicht" })).toBeInTheDocument();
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
    expect(screen.getByRole("region", { name: "Te doen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Analyse.*1/ })).toBeNull();
  });

  it("lets the user switch from overview to the films workspace", async () => {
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
      throw new Error(`Unexpected fetch: ${url}`);
    });

    render(<App />);

    fireEvent.click(within(await screen.findByRole("navigation", { name: "Pijplijn" })).getByRole("link", { name: /Bibliotheek/ }));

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
    expect(duneButton.querySelector(".bib-card__line")).toHaveTextContent(/^Niet-AV1$/);
    // The first film is shown by default: that is said, and no card is marked as chosen.
    expect(screen.getByText(/Geen titel gekozen/)).toBeInTheDocument();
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
      "/api/artwork?variant=detail&url=https%3A%2F%2Fimages.example.test%2Fdune-poster.jpg",
    );
  });

  it("lets users apply and clear codec filters with quick pills and active chips", async () => {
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

    fireEvent.click(await screen.findByRole("link", { name: /^Bibliotheek( \(|$)/ }));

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
    const payload = createDashboardPayload();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);

      if (url.startsWith("/api/platform/films")) {
        return { ok: true, json: async () => createMediaWorkspacePayload(payload, "films") } as Response;
      }

      return { ok: true, json: async () => payload } as Response;
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("link", { name: /^Bibliotheek( \(|$)/ }));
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
    expect(document.title).toBe("Grootste besparing · Media Fidelity Control");
    // It is a view of Bibliotheek: that destination is current, Kwaliteit is not, and the switch marks the view.
    const primary = screen.getByRole("navigation", { name: "Hoofdnavigatie" });
    expect(within(primary).getByRole("link", { name: "Bibliotheek" })).toHaveAttribute("aria-current", "page");
    expect(within(primary).getByRole("link", { name: /^Kwaliteit/ })).not.toHaveAttribute("aria-current");
    expect(within(screen.getByRole("navigation", { name: "Bibliotheek" })).getByRole("link", { name: "Grootste besparing" })).toHaveAttribute("aria-current", "page");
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
    expect(screen.getByRole("heading", { name: "Instellingen", level: 1 }).closest("header")).toContainElement(screen.getByRole("button", { name: "Nu vernieuwen" }));
    expect(screen.getByRole("button", { name: "Nu vernieuwen" })).toBeEnabled();
    expect(screen.getByText("Webhook-endpoints")).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/sonarr/i)).toBeInTheDocument();
    expect(screen.getByText(/\/api\/webhooks\/radarr/i)).toBeInTheDocument();
    expect(screen.getByText("Webhookactiviteit")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Instellingen", level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Instellingensecties" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Bronnen & events [(]/ })).toHaveAttribute("href", "#source-monitoring");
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

  it("loads advanced operations only when Beheer & herstel is opened", async () => {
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

    expect(screen.getByRole("heading", { name: "Mijn apparaten" })).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: /^Weergave [(]/ }));
    expect(screen.queryByRole("heading", { name: "Mijn apparaten" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Weergave [(]/ })).toHaveAttribute("aria-current", "page");
    expect(fetchSpy.mock.calls.some(([value]) => String(value) === "/api/operations")).toBe(false);
    fireEvent.click(screen.getByRole("link", { name: /^Beheer & herstel [(]/ }));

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

    fireEvent.click(await screen.findByRole("link", { name: /^Bronnen & events [(]/ }));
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

    expect(await screen.findByRole("heading", { name: "Scream" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Scream \(1996\)/i })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/films"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("opens the library detail in the drawer on a narrow screen and returns to the list", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(max-width: 1180px)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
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
    // Regiekamer slice 6: only the list is on the page; the detail opens in the drawer and closing returns to the card.
    const card = await screen.findByRole("button", { name: /Dune: Part Two/i });
    expect(screen.queryByLabelText("Mediadetails")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(card);

    const dialog = await screen.findByRole("dialog", { name: "Dune: Part Two" });
    expect(within(dialog).getByRole("heading", { name: "Dune: Part Two" })).toBeInTheDocument();
    expect(within(dialog).queryByText(/Geen titel gekozen/)).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Sluiten" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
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

    expect(await screen.findByRole("heading", { name: "Movie 01" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Movie 09/i })).toBeInTheDocument();
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/platform/priorities"))).toBe(true);
    expect(fetchSpy.mock.calls.some(([value]) => String(value).startsWith("/api/dashboard"))).toBe(false);
  });

  it("moves the selected library detail with arrow-key navigation", async () => {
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
    expect(priorityButton).toHaveTextContent("92");
    expect(priorityButton).toHaveAccessibleName(/Codeckans 92, Kritiek/);
    expect(screen.getByText("Alleen-lezen controle")).toBeInTheDocument();
    expect(await screen.findByText("Codeckans")).toBeInTheDocument();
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

    expect(await screen.findByRole("heading", { name: "Movie 001" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Movie 100/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Movie 101/i })).not.toBeInTheDocument();
    expect(screen.getByText("1-100 van 125 codeckandidaten getoond")).toBeInTheDocument();
    expect(fetchSpy.mock.calls[0]?.[0].toString()).toContain("limit=100");

    fireEvent.click(screen.getByRole("button", { name: "Nog 25 laden" }));

    await waitFor(() => expect(screen.getByRole("button", { name: /Movie 125/i })).toBeInTheDocument(), { timeout: 15_000 });
    expect(fetchSpy.mock.calls.some(([value]) => String(value).includes("offset=100"))).toBe(true);
    expect(screen.getByText("1-125 van 125 codeckandidaten getoond")).toBeInTheDocument();
  });

  it("disambiguates films with the same title by showing the release year in the browser list", async () => {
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

    fireEvent.click(await screen.findByRole("link", { name: /^Bibliotheek( \(|$)/ }));

    expect(await screen.findByRole("heading", { name: "Films" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Scream \(1996\)/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Scream \(2022\)/i })).toBeInTheDocument();
  });

  it("keeps technical file details out of the priority list while preserving title context", async () => {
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

    expect(await screen.findByRole("heading", { name: "Te doen" })).toBeInTheDocument();
    expect((await screen.findAllByText(/\d+ fysieke bestanden/)).length).toBeGreaterThan(0);
  });
});
