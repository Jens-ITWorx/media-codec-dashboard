import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../app";
import type { DashboardPayload } from "../routes/dashboard";
import { createDashboardShellPayload, type PlatformReadModel } from "../routes/platform";

function createDashboardPayload(): DashboardPayload {
  return {
    summary: {
      total: 5,
      av1: 2,
      nonAv1: 2,
      unknown: 1,
    },
    items: [
      {
        id: 1,
        instanceId: "default",
        seriesExternalId: "1",
        title: "Andor",
        secondaryTitle: "S01E01",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        path: "/tv/Andor/Season 01/Andor - S01E01.mkv",
        lastImportedAt: "2026-07-09T10:00:00.000Z",
        posterUrl: "https://images.example.test/andor.jpg",
      },
      {
        id: 2,
        instanceId: "default",
        seriesExternalId: "1",
        title: "Andor",
        secondaryTitle: "S01E02",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "2160p",
        qualityProfile: "WEBDL-2160p",
        path: "/tv/Andor/Season 01/Andor - S01E02.mkv",
        lastImportedAt: "2026-07-09T11:00:00.000Z",
        posterUrl: "https://images.example.test/andor.jpg",
      },
      {
        id: 3,
        instanceId: "default",
        seriesExternalId: "2",
        title: "Severance",
        secondaryTitle: "S01E01",
        source: "sonarr",
        mediaType: "episode",
        codecRaw: "HEVC",
        codecNormalized: "h265",
        status: "non-av1",
        resolution: "1080p",
        qualityProfile: "Bluray-1080p",
        path: "/tv/Severance/Season 01/Severance - S01E01.mkv",
        lastImportedAt: "2026-07-09T09:00:00.000Z",
        posterUrl: "https://images.example.test/severance.jpg",
      },
      {
        id: 4,
        title: "Arrival",
        secondaryTitle: "2016",
        source: "radarr",
        mediaType: "movie",
        codecRaw: "AV1",
        codecNormalized: "av1",
        status: "av1",
        resolution: "2160p",
        qualityProfile: "Bluray-2160p",
        path: "/movies/Arrival.2016.mkv",
        lastImportedAt: "2026-07-09T08:00:00.000Z",
      },
      {
        id: 5,
        title: "Dune",
        secondaryTitle: "2024",
        source: "radarr",
        mediaType: "movie",
        codecRaw: "MPEG4",
        codecNormalized: "unknown",
        status: "unknown",
        resolution: "1080p",
        qualityProfile: "WEBDL-1080p",
        path: "/movies/Dune.2024.mkv",
        lastImportedAt: "2026-07-09T08:30:00.000Z",
      },
    ],
    fetchedAt: "2026-07-09T11:00:00.000Z",
    syncState: {
      status: "idle",
      lastFullSyncAt: "2026-07-09T10:55:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-09T11:00:00.000Z",
      lastError: null,
    },
    operations: {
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
          latestWebhookAt: null,
          latestWebhookEventType: null,
          latestWebhookStatus: null,
          trackedFiles: 2,
          webhookFailed: 0,
          webhookPending: 0,
          webhookProcessed: 0,
          webhookTotal: 0,
        },
        sonarr: {
          latestWebhookAt: null,
          latestWebhookEventType: null,
          latestWebhookStatus: null,
          trackedFiles: 3,
          webhookFailed: 0,
          webhookPending: 0,
          webhookProcessed: 0,
          webhookTotal: 0,
        },
      },
      webhooks: {
        total: 0,
        pending: 0,
        processed: 0,
        failed: 0,
        recent: [],
      },
    },
    warnings: [],
  };
}

describe("GET /api/platform/settings", () => {
  it("returns a lightweight shell snapshot without the full item inventory", async () => {
    const listDashboard = vi.fn(() => createDashboardPayload());
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard,
    });

    const response = await request(app).get("/api/platform/settings");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      fetchedAt: "2026-07-09T11:00:00.000Z",
      conversionInsights: expect.objectContaining({
        av1SizeBytes: 0,
        h264BacklogSizeBytes: 0,
        h265BacklogSizeBytes: 0,
        nonAv1SizeBytes: 0,
        prioritySizeBytes: 0,
        topCandidate: expect.objectContaining({
          id: 5,
          title: "Dune",
        }),
        totalSizeBytes: 0,
        unknownSizeBytes: 0,
      }),
      libraryCounts: {
        films: 2,
        priorities: 3,
        series: 2,
      },
      sourceCounts: {
        radarr: 2,
        sonarr: 3,
      },
      summary: {
        total: 5,
        av1: 2,
        nonAv1: 2,
        unknown: 1,
      },
      syncState: {
        status: "idle",
        lastFullSyncAt: "2026-07-09T10:55:00.000Z",
        lastSuccessfulUpdateAt: "2026-07-09T11:00:00.000Z",
        lastError: null,
      },
      operations: expect.any(Object),
      savedViews: [],
      warnings: [],
    });
    expect(response.body.items).toBeUndefined();
    expect(listDashboard).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/platform/overview", () => {
  it("returns a lightweight overview payload with a bounded priority preview", async () => {
    const listDashboard = vi.fn(() => createDashboardPayload());
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard,
    });

    const response = await request(app)
      .get("/api/platform/overview")
      .query({ limit: 2, status: "non-av1" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      fetchedAt: "2026-07-09T11:00:00.000Z",
      conversionInsights: expect.objectContaining({
        av1SizeBytes: 0,
        h264BacklogSizeBytes: 0,
        h265BacklogSizeBytes: 0,
        nonAv1SizeBytes: 0,
        prioritySizeBytes: 0,
        topCandidate: expect.objectContaining({
          id: 5,
          title: "Dune",
        }),
        totalSizeBytes: 0,
        unknownSizeBytes: 0,
      }),
      libraryCounts: {
        films: 2,
        priorities: 3,
        series: 2,
      },
      sourceCounts: {
        radarr: 2,
        sonarr: 3,
      },
      summary: {
        total: 5,
        av1: 2,
        nonAv1: 2,
        unknown: 1,
      },
      syncState: {
        status: "idle",
        lastFullSyncAt: "2026-07-09T10:55:00.000Z",
        lastSuccessfulUpdateAt: "2026-07-09T11:00:00.000Z",
        lastError: null,
      },
      operations: expect.any(Object),
      savedViews: [],
      warnings: [],
      totalCount: 5,
      visibleCount: 2,
      priorityPreviewTotalCount: 3,
      priorityPreviewVisibleCount: 2,
      activeItemId: 2,
      priorityPreview: [
        expect.objectContaining({
          id: 2,
          title: "Andor",
          status: "non-av1",
        }),
        expect.objectContaining({
          id: 3,
          title: "Severance",
          status: "non-av1",
        }),
      ],
      selectedItem: expect.objectContaining({
        id: 2,
        title: "Andor",
      }),
    });
    expect(response.body.items).toBeUndefined();
    expect(response.body.priorityPreview).toHaveLength(2);
    expect(listDashboard).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/platform/series", () => {
  it("can return grouped series summaries without embedding episode details", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/series")
      .query({ codec: "h265", includeItems: "false", selectedId: "series:v1:sonarr:default:1" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      shell: expect.objectContaining({
        libraryCounts: {
          films: 2,
          priorities: 3,
          series: 2,
        },
      }),
      totalCount: 2,
      visibleCount: 2,
      activeSeriesId: "series:v1:sonarr:default:1",
      page: {
        hasMore: false,
        limit: 100,
        offset: 0,
        returned: 2,
        total: 2,
      },
      series: [
        {
          id: "series:v1:sonarr:default:1",
          av1Count: 0,
          backlogCount: 1,
          episodeCount: 1,
          latestImportedAt: "2026-07-09T11:00:00.000Z",
          posterUrl: "https://images.example.test/andor.jpg",
          backdropUrl: null,
          status: "non-av1",
          title: "Andor",
          unknownCount: 0,
        },
        {
          id: "series:v1:sonarr:default:2",
          av1Count: 0,
          backlogCount: 1,
          episodeCount: 1,
          latestImportedAt: "2026-07-09T09:00:00.000Z",
          posterUrl: "https://images.example.test/severance.jpg",
          backdropUrl: null,
          status: "non-av1",
          title: "Severance",
          unknownCount: 0,
        },
      ],
      selectedSeries: {
        id: "series:v1:sonarr:default:1",
        av1Count: 0,
        backlogCount: 1,
        episodeCount: 1,
        latestImportedAt: "2026-07-09T11:00:00.000Z",
        posterUrl: "https://images.example.test/andor.jpg",
        backdropUrl: null,
        status: "non-av1",
        title: "Andor",
        unknownCount: 0,
      },
    });
    expect(response.body.selectedSeries.items).toBeUndefined();
  });

  it("returns the selected series detail from a dedicated lazy detail endpoint", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/series/detail")
      .query({ codec: "h265", selectedId: "series:v1:sonarr:default:1" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      activeSeriesId: "series:v1:sonarr:default:1",
      selectedSeries: {
        id: "series:v1:sonarr:default:1",
        av1Count: 0,
        backlogCount: 1,
        episodeCount: 1,
        latestImportedAt: "2026-07-09T11:00:00.000Z",
        posterUrl: "https://images.example.test/andor.jpg",
        backdropUrl: null,
        status: "non-av1",
        title: "Andor",
        unknownCount: 0,
        items: [
          expect.objectContaining({
            id: 2,
            title: "Andor",
            codecNormalized: "h265",
            status: "non-av1",
          }),
        ],
      },
    });
  });

  it("paginates grouped series summaries", async () => {
    const app = createApp({
      health: { status: "ready" },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/series")
      .query({ includeItems: "false", limit: 1, offset: 1 });

    expect(response.status).toBe(200);
    expect(response.body.page).toEqual({ hasMore: false, limit: 1, offset: 1, returned: 1, total: 2 });
    expect(response.body.series).toHaveLength(1);
    expect(response.body.series[0].title).toBe("Severance");
  });
});

describe("GET /api/platform/overview timing", () => {
  it("reports how long the read model took, so a slow page can be told apart from a slow handler", async () => {
    const overview = { ...createDashboardShellPayload(createDashboardPayload()), priorityPreview: [], recentImports: [], activeItemId: null, selectedItem: null,
      priorityPreviewTotalCount: 0, priorityPreviewVisibleCount: 0, totalCount: 0, visibleCount: 0 };
    const unexpected = () => { throw new Error("Unexpected read"); };
    const platformReadModel = {
      exportFilmsCsv: vi.fn(() => ""), exportPrioritiesCsv: vi.fn(() => ""), getSeriesDetail: vi.fn(unexpected), listFilms: vi.fn(unexpected),
      listOverview: vi.fn(() => overview), listPriorities: vi.fn(unexpected), listSeries: vi.fn(unexpected), listSettings: vi.fn(unexpected),
    } as unknown as PlatformReadModel;
    const app = createApp({ health: { status: "ready" }, listDashboard: vi.fn(unexpected), platformReadModel });

    const response = await request(app).get("/api/platform/overview").query({ limit: 24 });

    expect(response.status).toBe(200);
    expect(response.headers["server-timing"]).toMatch(/^overview;dur=\d+(\.\d)?$/);
    expect(platformReadModel.listOverview).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/platform/films", () => {
  it("uses a platform read model when one is injected instead of the full dashboard lister", async () => {
    const listDashboard = vi.fn(() => {
      throw new Error("Full dashboard lister should not be called for platform films");
    });
    const shell = createDashboardShellPayload(createDashboardPayload());
    const platformReadModel: PlatformReadModel = {
      exportFilmsCsv: vi.fn(() => ""),
      exportPrioritiesCsv: vi.fn(() => ""),
      getSeriesDetail: vi.fn(() => {
        throw new Error("Unexpected series detail read");
      }),
      listFilms: vi.fn(() => ({
        activeItemId: 42,
        items: [
          {
            id: 42,
            mediaType: "movie" as const,
            source: "radarr" as const,
            status: "non-av1" as const,
            title: "Fast Path",
          },
        ],
        page: {
          hasMore: false,
          limit: 100,
          offset: 0,
          returned: 1,
          total: 1,
        },
        selectedItem: {
          id: 42,
          mediaType: "movie" as const,
          source: "radarr" as const,
          status: "non-av1" as const,
          title: "Fast Path",
        },
        shell,
        totalCount: 1,
        visibleCount: 1,
      })),
      listOverview: vi.fn(() => {
        throw new Error("Unexpected overview read");
      }),
      listPriorities: vi.fn(() => {
        throw new Error("Unexpected priorities read");
      }),
      listSeries: vi.fn(() => {
        throw new Error("Unexpected series read");
      }),
      listSettings: vi.fn(() => shell),
    };
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard,
      platformReadModel,
    });

    const response = await request(app).get("/api/platform/films");

    expect(response.status).toBe(200);
    expect(response.body.items).toEqual([
      expect.objectContaining({
        id: 42,
        title: "Fast Path",
      }),
    ]);
    expect(platformReadModel.listFilms).toHaveBeenCalledTimes(1);
    expect(listDashboard).not.toHaveBeenCalled();
  });

  it("returns filtered films plus the selected film without the full inventory", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/films")
      .query({ search: "Dune", selectedId: 4 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      shell: expect.objectContaining({
        libraryCounts: {
          films: 2,
          priorities: 3,
          series: 2,
        },
      }),
      totalCount: 2,
      visibleCount: 1,
      activeItemId: 5,
      page: {
        hasMore: false,
        limit: 100,
        offset: 0,
        returned: 1,
        total: 1,
      },
      items: [
        expect.objectContaining({
          id: 5,
          title: "Dune",
          mediaType: "movie",
          source: "radarr",
          status: "unknown",
        }),
      ],
      selectedItem: expect.objectContaining({
        id: 5,
        title: "Dune",
      }),
    });
    expect(response.body.shell.items).toBeUndefined();
  });
});

describe("GET /api/platform/priorities", () => {
  it("paginates the priority queue and keeps count metadata for the full filtered result", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/priorities")
      .query({ limit: 2, offset: 1 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      shell: expect.objectContaining({
        libraryCounts: {
          films: 2,
          priorities: 3,
          series: 2,
        },
      }),
      totalCount: 3,
      visibleCount: 3,
      activeItemId: 2,
      page: {
        hasMore: false,
        limit: 2,
        offset: 1,
        returned: 2,
        total: 3,
      },
      items: [
        expect.objectContaining({
          id: 2,
          title: "Andor",
          status: "non-av1",
        }),
        expect.objectContaining({
          id: 3,
          title: "Severance",
          status: "non-av1",
        }),
      ],
      selectedItem: expect.objectContaining({
        id: 2,
        title: "Andor",
      }),
    });
  });

  it("returns codec candidates with route-specific source, type, codec and status filters", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/priorities")
      .query({ mediaType: "movie", selectedId: 2, source: "radarr", status: "unknown" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      shell: expect.objectContaining({
        libraryCounts: {
          films: 2,
          priorities: 3,
          series: 2,
        },
      }),
      totalCount: 3,
      visibleCount: 1,
      activeItemId: 5,
      page: {
        hasMore: false,
        limit: 100,
        offset: 0,
        returned: 1,
        total: 1,
      },
      items: [
        expect.objectContaining({
          id: 5,
          title: "Dune",
          mediaType: "movie",
          source: "radarr",
          status: "unknown",
        }),
      ],
      selectedItem: expect.objectContaining({
        id: 5,
        title: "Dune",
      }),
    });
    expect(response.body.items).toHaveLength(1);
    expect(response.body.shell.items).toBeUndefined();
  });
});

describe("GET /api/platform workspace CSV exports", () => {
  it("exports filtered priorities as CSV for conversion follow-up", async () => {
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard: () => createDashboardPayload(),
    });

    const response = await request(app)
      .get("/api/platform/priorities/export.csv")
      .query({ codec: "h265", status: "non-av1" });

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toMatch(/text\/csv/);
    expect(response.headers["content-disposition"]).toMatch(/media-codec-priorities/);
    expect(response.text.split("\n")[0]).toBe(
      "priorityScore,priorityBand,priorityReasons,source,mediaType,title,secondaryTitle,status,codecNormalized,codecRaw,resolution,sizeBytes,sizeGiB,qualityProfile,path,lastImportedAt,updatedAt",
    );
    expect(response.text).toContain("Andor");
    expect(response.text).toContain("/tv/Andor/Season 01/Andor - S01E02.mkv");
    expect(response.text).toContain("Severance");
    expect(response.text).not.toContain("Arrival.2016");
    expect(response.text).not.toContain("Dune.2024");
  });

  it("exports filtered films through an injected platform read model without calling the full lister", async () => {
    const listDashboard = vi.fn(() => {
      throw new Error("Full dashboard lister should not be called for CSV exports");
    });
    const shell = createDashboardShellPayload(createDashboardPayload());
    const platformReadModel: PlatformReadModel = {
      exportFilmsCsv: vi.fn(() => "title,status\nFast Path,non-av1\n"),
      exportPrioritiesCsv: vi.fn(() => "title,status\nFast Path,non-av1\n"),
      getSeriesDetail: vi.fn(() => {
        throw new Error("Unexpected series detail read");
      }),
      listFilms: vi.fn(() => ({
        activeItemId: null,
        items: [],
        page: {
          hasMore: false,
          limit: 100,
          offset: 0,
          returned: 0,
          total: 0,
        },
        selectedItem: null,
        shell,
        totalCount: 0,
        visibleCount: 0,
      })),
      listOverview: vi.fn(() => {
        throw new Error("Unexpected overview read");
      }),
      listPriorities: vi.fn(() => {
        throw new Error("Unexpected priorities read");
      }),
      listSeries: vi.fn(() => {
        throw new Error("Unexpected series read");
      }),
      listSettings: vi.fn(() => shell),
    };
    const app = createApp({
      health: {
        status: "ready",
      },
      listDashboard,
      platformReadModel,
    });

    const response = await request(app).get("/api/platform/films/export.csv").query({ status: "non-av1" });

    expect(response.status).toBe(200);
    expect(response.text).toBe("title,status\nFast Path,non-av1\n");
    expect(platformReadModel.exportFilmsCsv).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "non-av1",
      }),
    );
    expect(listDashboard).not.toHaveBeenCalled();
  });
});
