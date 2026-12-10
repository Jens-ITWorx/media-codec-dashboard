import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import { createOperationsRepository } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";
import { createTdarrAutomationService } from "../services/tdarrAutomationService";
import type { TdarrQueueService } from "../services/tdarrQueueService";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

function qualityRepository(): QualityControlRepository {
  const ready = [
    { id: 1, title: "Show A episode 2", path: "/Series/Show A/S01E02.mkv" },
    { id: 2, title: "Show B episode 1", path: "/Series/Show B/S01E01.mkv" },
  ].map((item) => ({
    mediaId: item.id,
    reportItemId: `report-${item.id}`,
    title: item.title,
    path: item.path,
    codec: "h264",
    resolution: "1080p",
    hdrType: "SDR",
    sourceTier: "WEB-DL",
    sourceConfidence: "high" as const,
    actionPriority: 5,
    recommendation: "Keep",
    reasons: null,
    workflowState: "ready-to-encode" as const,
    latestRun: null,
  }));

  return {
    getWorkspace: vi.fn(() => ({
      generatedAt: "2026-09-17T00:00:00.000Z",
      summary: {
        total: 2,
        states: {
          "assessment-pending": 0,
          "source-review": 0,
          "ready-to-encode": 2,
          processing: 0,
          "av1-existing": 0,
          "qc-pending": 0,
          verified: 0,
          preserved: 0,
          "qc-failed": 0,
          exception: 0,
        },
        needsAttention: 0,
        unlinkedEvidence: 0,
        assessedPercent: 100,
        verifiedPercent: 0,
      },
      review: [],
      ready,
      automationReady: ready,
      processing: [],
    })),
  } as unknown as QualityControlRepository;
}

function clientFor(targets: TdarrQueueTarget[]): TdarrClient {
  return {
    checkConnection: vi.fn(async () => ({
      configured: true as const,
      reachable: true,
      status: "good",
      version: "2.86.01",
      checkedAt: "2026-09-17T00:00:00.000Z",
      libraries: [{ id: "series", name: "Series", folder: "/mnt/media/Series" }],
      nodes: [{ id: "gpu", name: "RTX 4080 Super", paused: false, workers: 2, activeWorkers: 0, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0 }],
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
      error: null,
    })),
    preflight: vi.fn(async (items: Array<{ id: number }>) => targets.filter((target) => items.some((item) => item.id === target.id))),
    queue: vi.fn(async () => undefined),
    getFileStatus: vi.fn(),
  };
}

describe("Tdarr active collection fairness", () => {
  it("counts already-active tracked work against the per-collection limit on the next scheduler tick", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);

    operationsRepository.saveTdarrAutomationSettings({
      enabled: true,
      batchSize: 2,
      maxActive: 2,
      perCollectionLimit: 1,
      maintenanceStart: null,
      maintenanceEnd: null,
    }, "2026-09-17T00:00:00.000Z");

    database.prepare(`
      INSERT INTO media_items (
        id, source, instance_id, media_type, title, codec_normalized, status,
        path, external_media_id, updated_at
      ) VALUES (?, 'sonarr', 'default', 'episode', ?, 'h264', 'non-av1', ?, ?, ?)
    `).run(
      99,
      "Show A episode 1",
      "/Series/Show A/S01E01.mkv",
      "existing-show-a-episode-1",
      "2026-09-16T23:59:00.000Z",
    );

    operationsRepository.getOrCreateConversionBatch({
      batchId: "existing-batch",
      selectionHash: "existing-active-collection",
      mediaIds: [99],
      status: "submitted",
      createdAt: "2026-09-16T23:59:00.000Z",
      payloadJson: '{"items":[{"id":99}]}',
    });
    operationsRepository.saveTdarrQueueItems([{
      batchId: "existing-batch",
      mediaId: 99,
      externalRunId: "existing-run",
      sourcePath: "/Series/Show A/S01E01.mkv",
      tdarrPath: "/mnt/media/Series/Show A/S01E01.mkv",
      tdarrLibraryId: "series",
      tdarrLibraryName: "Series",
      sourceSizeBytes: 100,
      sourceCodec: "h264",
      submittedAt: "2026-09-16T23:59:00.000Z",
    }]);

    const targets: TdarrQueueTarget[] = [
      { id: 1, title: "Show A episode 2", path: "/Series/Show A/S01E02.mkv", tdarrPath: "/mnt/media/Series/Show A/S01E02.mkv", libraryId: "series", libraryName: "Series", indexed: true, tdarrDecision: null },
      { id: 2, title: "Show B episode 1", path: "/Series/Show B/S01E01.mkv", tdarrPath: "/mnt/media/Series/Show B/S01E01.mkv", libraryId: "series", libraryName: "Series", indexed: true, tdarrDecision: null },
    ];
    const client = clientFor(targets);
    const recordSubmission = vi.fn();
    const queueService = {
      recordSubmission,
      refreshActive: vi.fn(),
      list: vi.fn(() => []),
    } as unknown as TdarrQueueService;

    const service = createTdarrAutomationService({
      enabled: true,
      intervalMs: 60_000,
      batchSize: 2,
      maxActive: 2,
      client,
      queueService,
      operationsRepository,
      qualityControlRepository: qualityRepository(),
      getMediaItems: () => [
        { id: 1, title: "Show A episode 2", path: "/Series/Show A/S01E02.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 100 },
        { id: 2, title: "Show B episode 1", path: "/Series/Show B/S01E01.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 100 },
      ],
      minimumFreeBytes: 0,
      getStorageCapacity: () => ({ availableBytes: 10_000, totalBytes: 20_000 }),
      now: () => "2026-09-17T00:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000091",
    });

    const state = await service.run();

    expect(state.lastSubmitted).toBe(1);
    expect(client.preflight).not.toHaveBeenCalledWith([{ id: 1, title: "Show A episode 2", path: "/Series/Show A/S01E02.mkv" }]);
    expect(client.preflight).toHaveBeenCalledWith([{ id: 2, title: "Show B episode 1", path: "/Series/Show B/S01E01.mkv" }]);
    expect(client.queue).toHaveBeenCalledTimes(1);
    expect(client.queue).toHaveBeenCalledWith([targets[1]]);
    expect(recordSubmission).toHaveBeenCalledWith(
      state.lastBatchId,
      [targets[1]],
      new Map([[2, 100]]),
      new Map([[2, "h264"]]),
      new Map([[2, null]]),
      "2026-09-17T00:00:00.000Z",
    );
  });
});
