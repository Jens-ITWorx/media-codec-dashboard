import { describe, expect, it, afterEach, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository, type MediaRecordInput } from "../repositories/mediaRepository";
import { createQualityControlRepository, type QualityControlItem } from "../repositories/qualityControlRepository";
import { createSyncStateRepository } from "../repositories/syncStateRepository";
import { createWebhookEventRepository } from "../repositories/webhookEventRepository";
import { createPlatformReadModel } from "../services/platformReadModel";

const openConnections: Array<{ close: () => void }> = [];

function createTestDatabase() {
  const database = createDatabaseConnection(":memory:");
  openConnections.push(database);
  runMigrations(database);
  return database;
}

function createRecord(input: Partial<MediaRecordInput> & Pick<MediaRecordInput, "externalMediaId" | "mediaType" | "source" | "status" | "title">): MediaRecordInput {
  return {
    backdropUrl: null,
    codecNormalized: input.status === "av1" ? "av1" : input.status === "unknown" ? "unknown" : "h265",
    codecRaw: input.status === "av1" ? "AV1" : input.status === "unknown" ? "MPEG4" : "HEVC",
    lastImportedAt: input.lastImportedAt ?? null,
    path: input.path ?? `/library/${input.title}.mkv`,
    posterUrl: input.posterUrl ?? null,
    qualityProfile: input.qualityProfile ?? "WEBDL-1080p",
    resolution: input.resolution ?? "1080p",
    secondaryTitle: input.secondaryTitle ?? null,
    sizeBytes: input.sizeBytes ?? 1_000_000_000,
    updatedAt: input.updatedAt ?? "2026-07-10T12:00:00.000Z",
    ...input,
  };
}

afterEach(() => {
  while (openConnections.length > 0) {
    openConnections.pop()?.close();
  }
});

describe("platform read model", () => {
  it("returns paged film and priority workspaces from repository-backed SQL queries", () => {
    const database = createTestDatabase();
    const mediaRepository = createMediaRepository(database);
    const syncStateRepository = createSyncStateRepository(database);
    const webhookEventRepository = createWebhookEventRepository(database);

    syncStateRepository.save({
      id: 1,
      lastError: null,
      lastEventAt: "2026-07-10T12:05:00.000Z",
      lastFullSyncAt: "2026-07-10T12:00:00.000Z",
      lastSuccessfulUpdateAt: "2026-07-10T12:05:00.000Z",
      status: "idle",
    });
    mediaRepository.upsertMany([
      createRecord({
        externalMediaId: "movie-arrival",
        mediaType: "movie",
        source: "radarr",
        status: "av1",
        title: "Arrival",
        lastImportedAt: "2026-07-10T12:07:00.000Z",
      }),
      createRecord({
        externalMediaId: "movie-dune",
        mediaType: "movie",
        source: "radarr",
        sizeBytes: 9_500_000_000,
        status: "non-av1",
        title: "Dune",
      }),
      createRecord({
        codecNormalized: "h264",
        codecRaw: "x264",
        externalMediaId: "movie-scream",
        mediaType: "movie",
        source: "radarr",
        status: "non-av1",
        title: "Scream",
      }),
      createRecord({
        externalMediaId: "episode-andor-1",
        mediaType: "episode",
        path: "/tv/Andor/Season 01/Andor - S01E01.mkv",
        secondaryTitle: "S01E01",
        source: "sonarr",
        seriesExternalId: "1",
        status: "non-av1",
        title: "Andor",
      }),
    ]);
    const arrivalId = mediaRepository.listAll().find((record) => record.title === "Arrival")!.id;
    const duneId = mediaRepository.listAll().find((record) => record.title === "Dune")!.id;
    const screamId = mediaRepository.listAll().find((record) => record.title === "Scream")!.id;
    const qualityControlRepository = createQualityControlRepository(database);
    vi.spyOn(qualityControlRepository, "getItemsByMediaIds").mockReturnValue([{
      mediaId: arrivalId,
      reportItemId: "arrival-quality",
      recommendation: null,
      reasons: "Broncontrole geslaagd",
      workflowState: "ready-to-encode",
      latestRun: null,
    } as unknown as QualityControlItem]);
    vi.spyOn(qualityControlRepository, "getLibraryQualityEvidence").mockReturnValue([{
      mediaId: duneId,
      qualityEvidence: {
        reportItemId: "dune-report", source: { codec: "hevc", hdr: "HDR10", resolution: "2160p", tier: "REMUX", confidence: "high", sizeBytes: 9_500_000_000, importedAt: "2026-07-10T12:00:00.000Z" },
        decision: { label: "Klaar voor automatische Tdarr-analyse", reason: "Current source", evidenceLevel: "profiel" },
        playbackStatus: "not-dolby-vision", attempt: null,
      },
    }]);
    webhookEventRepository.record({
      eventType: "Test",
      externalId: "source-scope",
      processedAt: "2026-07-10T12:04:01.000Z",
      receivedAt: "2026-07-10T12:04:00.000Z",
      source: "radarr",
      status: "processed",
    });
    webhookEventRepository.record({
      eventType: "Download",
      externalId: "episode-andor-1",
      processedAt: "2026-07-10T12:06:02.000Z",
      receivedAt: "2026-07-10T12:06:00.000Z",
      source: "sonarr",
      status: "processed",
    });

    const readModel = createPlatformReadModel({
      frontendPollMs: 60_000,
      fullResyncIntervalMs: 10_800_000,
      mediaRepository,
      qualityControlRepository,
      syncStateRepository,
      webhookEventRepository,
    });

    const films = readModel.listFilms({
      codec: "all",
      limit: 1,
      mediaType: "all",
      offset: 1,
      search: "",
      source: "all",
      status: "all",
    });
    const priorities = readModel.listPriorities({
      codec: "all",
      limit: 2,
      mediaType: "all",
      offset: 0,
      search: "",
      source: "all",
      status: "non-av1",
    });

    expect(films.totalCount).toBe(3);
    expect(films.visibleCount).toBe(3);
    expect(films.page).toEqual({
      hasMore: true,
      limit: 1,
      offset: 1,
      returned: 1,
      total: 3,
    });
    expect(films.items.map((item) => item.title)).toEqual(["Dune"]);
    expect(films.shell.libraryCounts).toEqual({
      films: 3,
      priorities: 3,
      series: 1,
    });
    expect(films.shell.operations.webhooks.test).toBe(1);
    expect(films.shell.operations.webhooks.natural).toBe(1);
    expect(films.shell.operations.webhooks.recent[0]).toEqual(
      expect.objectContaining({
        eventKind: "natural",
        eventType: "Download",
      }),
    );
    expect(films.shell.operations.sources.sonarr.latestNaturalWebhookEventType).toBe("Download");
    expect(films.shell.operations.sources.radarr.latestNaturalWebhookEventType).toBeNull();
    expect(films.shell.savedViews.map((view) => [view.id, view.count])).toEqual([
      ["movies-to-convert", 2],
      ["unknown-codecs", 0],
      ["h265-backlog", 2],
      ["large-h265", 1],
    ]);
    expect(films.shell.conversionInsights).toEqual(
      expect.objectContaining({
        av1SizeBytes: 1_000_000_000,
        h264BacklogSizeBytes: 1_000_000_000,
        h265BacklogSizeBytes: 10_500_000_000,
        nonAv1SizeBytes: 11_500_000_000,
        prioritySizeBytes: 11_500_000_000,
        totalSizeBytes: 12_500_000_000,
        unknownSizeBytes: 0,
      }),
    );
    expect(films.shell.conversionInsights.topCandidate?.title).toBe("Dune");
    const settings = readModel.listSettings();
    expect(settings.recentImports?.map((item) => [item.title, item.lastImportedAt])).toEqual([
      ["Arrival", "2026-07-10T12:07:00.000Z"],
    ]);
    expect(settings.recentImports?.[0]?.lifecycle).toEqual({
      detail: "De bron is goedgekeurd; Tdarr wacht op gecontroleerde toelating.",
      label: "Klaar",
      reportItemId: "arrival-quality",
      stage: "ready",
    });
    expect(qualityControlRepository.getItemsByMediaIds).toHaveBeenCalledWith([arrivalId]);

    expect(priorities.totalCount).toBe(3);
    expect(priorities.visibleCount).toBe(3);
    expect(priorities.items.map((item) => item.title)).toEqual(["Dune", "Scream"]);
    expect(priorities.items[0]?.qualityEvidence).toMatchObject({ reportItemId: "dune-report", source: { hdr: "HDR10" } });
    expect(priorities.items[1]?.qualityEvidence).toMatchObject({ reportItemId: null, decision: { evidenceLevel: "onbekend" } });
    expect(qualityControlRepository.getLibraryQualityEvidence).toHaveBeenCalledWith([duneId, screamId]);
    expect(priorities.items[0]?.priorityScore).toBeGreaterThan(priorities.items[1]?.priorityScore ?? 0);
    expect(priorities.page).toEqual({
      hasMore: true,
      limit: 2,
      offset: 0,
      returned: 2,
      total: 3,
    });
  });

  it("returns lightweight series summaries separately from the selected series detail", () => {
    const database = createTestDatabase();
    const mediaRepository = createMediaRepository(database);
    const syncStateRepository = createSyncStateRepository(database);
    const webhookEventRepository = createWebhookEventRepository(database);

    mediaRepository.upsertMany([
      createRecord({
        externalMediaId: "episode-andor-1",
        mediaType: "episode",
        path: "/tv/Andor/Season 01/Andor - S01E01.mkv",
        secondaryTitle: "S01E01",
        source: "sonarr",
        seriesExternalId: "1",
        status: "non-av1",
        title: "Andor",
      }),
      createRecord({
        externalMediaId: "episode-andor-2",
        mediaType: "episode",
        path: "/tv/Andor/Season 01/Andor - S01E02.mkv",
        secondaryTitle: "S01E02",
        source: "sonarr",
        seriesExternalId: "1",
        status: "av1",
        title: "Andor",
      }),
    ]);

    const listAllSpy = vi.spyOn(mediaRepository, "listAll");
    const queryItemsSpy = vi.spyOn(mediaRepository, "queryItems");
    const querySeriesSummariesSpy = vi.spyOn(mediaRepository, "querySeriesSummaries");
    const querySeriesItemsSpy = vi.spyOn(mediaRepository, "querySeriesItems");
    const readModel = createPlatformReadModel({
      frontendPollMs: 60_000,
      fullResyncIntervalMs: 10_800_000,
      mediaRepository,
      syncStateRepository,
      webhookEventRepository,
    });
    const query = {
      codec: "all" as const,
      includeItems: false,
      search: "",
      status: "all" as const,
    };

    const first = readModel.listSeries(query);
    const second = readModel.listSeries(query);
    const detail = readModel.getSeriesDetail({
      ...query,
      selectedId: first.activeSeriesId ?? undefined,
    });

    expect(second.series).toEqual(first.series);
    expect(first.selectedSeries).toEqual(
      expect.objectContaining({
        id: "series:v1:sonarr:default:1",
        title: "Andor",
      }),
    );
    expect(first.selectedSeries).not.toHaveProperty("items");
    expect(detail.selectedSeries?.items.map((item) => item.secondaryTitle)).toEqual(["S01E01", "S01E02"]);
    expect(listAllSpy).not.toHaveBeenCalled();
    expect(queryItemsSpy).not.toHaveBeenCalled();
    expect(querySeriesSummariesSpy).toHaveBeenCalledTimes(1);
    expect(querySeriesItemsSpy).toHaveBeenCalledTimes(1);
  });

  it("loads dossier evidence for every returned series child in bounded bulk batches", () => {
    const database = createTestDatabase();
    const mediaRepository = createMediaRepository(database);
    const qualityControlRepository = createQualityControlRepository(database);
    const syncStateRepository = createSyncStateRepository(database);
    const webhookEventRepository = createWebhookEventRepository(database);
    mediaRepository.upsertMany(Array.from({ length: 251 }, (_, index) => createRecord({
      externalMediaId: `long-series-${index}`,
      instanceId: "sonarr-main",
      mediaType: "episode",
      path: `/tv/Long Series/Season 01/episode-${index}.mkv`,
      secondaryTitle: `S01E${String(index + 1).padStart(3, "0")}`,
      seriesExternalId: "456",
      source: "sonarr",
      status: "non-av1",
      title: "Long Series",
    })));
    const evidenceSpy = vi.spyOn(qualityControlRepository, "getLibraryQualityEvidence").mockImplementation((mediaIds) => mediaIds.map((mediaId) => ({
      mediaId,
      qualityEvidence: {
        reportItemId: `evidence-${mediaId}`,
        source: { codec: "hevc", hdr: null, resolution: "1080p", tier: null, confidence: "medium", sizeBytes: 1_000_000, importedAt: null },
        decision: { label: null, reason: null, evidenceLevel: "profiel" },
        playbackStatus: null,
        attempt: null,
      },
    })));
    const readModel = createPlatformReadModel({
      frontendPollMs: 60_000,
      fullResyncIntervalMs: 10_800_000,
      mediaRepository,
      qualityControlRepository,
      syncStateRepository,
      webhookEventRepository,
    });
    const seriesId = mediaRepository.querySeriesSummaries()[0]!.id;

    const detail = readModel.getSeriesDetail({ codec: "all", includeItems: true, search: "", selectedId: seriesId, status: "all" });
    const items = detail.selectedSeries?.items ?? [];
    expect(items).toHaveLength(251);
    expect(items.every((item) => item.qualityEvidence?.reportItemId === `evidence-${item.id}`)).toBe(true);
    expect(evidenceSpy.mock.calls.map(([ids]) => ids.length)).toEqual([250, 1]);
  });
});
