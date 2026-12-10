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
  const ready = [1, 2].map((id) => ({
    mediaId: id,
    reportItemId: `report-${id}`,
    title: `Media ${id}`,
    path: `/Films/Media ${id}.mkv`,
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
      generatedAt: "2026-09-16T18:00:00.000Z",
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
      checkedAt: "2026-09-16T18:00:00.000Z",
      libraries: [{ id: "movies", name: "Movies", folder: "/mnt/media/Films" }],
      nodes: [{ id: "gpu", name: "RTX 4080 Super", paused: false, workers: 2, activeWorkers: 0, gpuWorkers: 2, cpuWorkers: 0, healthCheckWorkers: 0 }],
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
      error: null,
    })),
    preflight: vi.fn(async (items: Array<{ id: number }>) => targets.filter((target) => items.some((item) => item.id === target.id))),
    queue: vi.fn(async () => undefined),
    getFileStatus: vi.fn(),
  };
}

describe("Tdarr storage-aware candidate selection", () => {
  it("skips an oversized head candidate and still admits a smaller safe candidate", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const targets: TdarrQueueTarget[] = [1, 2].map((id) => ({
      id,
      title: `Media ${id}`,
      path: `/Films/Media ${id}.mkv`,
      tdarrPath: `/mnt/media/Films/Media ${id}.mkv`,
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: null,
    }));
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
        {
          id: 1,
          title: "Media 1",
          path: "/Films/Media 1.mkv",
          source: "radarr",
          status: "non-av1",
          codecNormalized: "h264",
          sizeBytes: 600,
        },
        {
          id: 2,
          title: "Media 2",
          path: "/Films/Media 2.mkv",
          source: "radarr",
          status: "non-av1",
          codecNormalized: "h264",
          sizeBytes: 100,
        },
      ],
      minimumFreeBytes: 0,
      getStorageCapacity: () => ({ availableBytes: 550, totalBytes: 1_000 }),
      now: () => "2026-09-16T18:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000090",
    });

    const state = await service.run();

    expect(state).toMatchObject({
      status: "attention",
      lastSubmitted: 1,
      blockedItems: 1,
      storage: { safe: true, reservedForBatchBytes: 100 },
    });
    expect(client.preflight).toHaveBeenCalledWith([{ id: 2, title: "Media 2", path: "/Films/Media 2.mkv" }]);
    expect(client.preflight).not.toHaveBeenCalledWith([{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv" }]);
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[1]]);
    expect(recordSubmission).toHaveBeenCalledWith(
      state.lastBatchId,
      [targets[1]],
      new Map([[2, 100]]),
      new Map([[2, "h264"]]),
      new Map([[2, null]]),
      "2026-09-16T18:00:00.000Z",
    );
  });
});
