import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import { createOperationsRepository } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";
import { createTdarrAutomationService } from "../services/tdarrAutomationService";
import type { QualityRetryService } from "../services/qualityRetryService";
import type { TdarrQueueService } from "../services/tdarrQueueService";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function workspace(mediaIds: number[]): QualityControlRepository {
  const ready = mediaIds.map((mediaId) => ({
    mediaId,
    reportItemId: `report-${mediaId}`,
    title: `Media ${mediaId}`,
    path: `/Films/Media ${mediaId}.mkv`,
    codec: "h265",
    resolution: "1080p",
    hdrType: "SDR",
    sourceTier: "WEB-DL",
    sourceConfidence: "high" as const,
    actionPriority: 5,
    recommendation: "Convert",
    reasons: null,
    workflowState: "ready-to-encode" as const,
    latestRun: null,
  }));
  return {
    getWorkspace: vi.fn(() => ({
      generatedAt: "2026-09-11T00:00:00.000Z",
      summary: {
        total: mediaIds.length,
        states: {
          "assessment-pending": 0,
          "source-review": 0,
          "ready-to-encode": mediaIds.length,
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
      automationReady: ready.map((item) => ({ mediaId: item.mediaId, sourceTier: item.sourceTier })),
      processing: [],
    })),
  } as unknown as QualityControlRepository;
}

function connectedClient(targets: TdarrQueueTarget[]): TdarrClient {
  return {
    checkConnection: vi.fn(async () => ({
      configured: true as const,
      reachable: true,
      status: "good",
      version: "2.86.01",
      checkedAt: "2026-09-11T00:00:00.000Z",
      libraries: [{ id: "movies", name: "Movies", folder: "/mnt/media/Films" }],
      nodes: [{ id: "gpu", name: "GPU", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0 }],
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
      error: null,
    })),
    preflight: vi.fn(async (items: Array<{ id: number }>) => targets.filter((target) => items.some((item) => item.id === target.id))),
    queue: vi.fn(async () => undefined),
    getFileStatus: vi.fn(),
  };
}

function media(id: number) {
  return {
    id,
    title: `Media ${id}`,
    path: `/Films/Media ${id}.mkv`,
    source: "radarr",
    status: "non-av1",
    codecNormalized: "h265",
    sizeBytes: 1_000 + id,
    lastImportedAt: `2026-09-10T23:5${id}:00.000Z`,
  };
}

describe("automatic Tdarr delivery recovery", () => {
  it("recovers an ambiguous response when current Tdarr queue state proves delivery", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = {
      id: 1,
      title: "Media 1",
      path: "/Films/Media 1.mkv",
      tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: null,
    };
    const client = connectedClient([target]);
    vi.mocked(client.queue).mockRejectedValueOnce(new Error("socket reset after write"));
    const recordSubmission = vi.fn();
    const queueService = {
      recordSubmission,
      refreshActive: vi.fn(),
      list: vi.fn(() => []),
      probeDelivery: vi.fn(async () => ({ confirmed: [target], unresolved: [], failedChecks: 0 })),
    } as TdarrQueueService;
    const service = createTdarrAutomationService({
      enabled: true,
      intervalMs: 60_000,
      batchSize: 1,
      maxActive: 1,
      client,
      queueService,
      operationsRepository,
      qualityControlRepository: workspace([1]),
      getMediaItems: () => [media(1)],
      getStorageCapacity: () => ({ availableBytes: 10_000_000, totalBytes: 20_000_000 }),
      now: () => "2026-09-11T00:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000101",
    });

    const state = await service.run();

    expect(state).toMatchObject({ status: "idle", lastSubmitted: 1, lastError: null });
    expect(queueService.probeDelivery).toHaveBeenCalledWith([target]);
    expect(recordSubmission).toHaveBeenCalledWith(
      "00000000-0000-4000-8000-000000000101",
      [target],
      new Map([[1, 1_001]]),
      new Map([[1, "h265"]]),
      new Map([[1, "2026-09-10T23:51:00.000Z"]]),
      "2026-09-11T00:00:00.000Z",
    );
    expect(operationsRepository.findConversionBatch(state.lastBatchId!)?.status).toBe("submitted");
    expect(operationsRepository.findConversionBatch(state.lastBatchId!)?.detail).toContain("bewijsgebaseerd");
  });

  it("stays indeterminate when delivery cannot be proven after the write error", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = {
      id: 1,
      title: "Media 1",
      path: "/Films/Media 1.mkv",
      tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: null,
    };
    const client = connectedClient([target]);
    vi.mocked(client.queue).mockRejectedValueOnce(new Error("timeout"));
    const recordSubmission = vi.fn();
    const queueService = {
      recordSubmission,
      refreshActive: vi.fn(),
      list: vi.fn(() => []),
      probeDelivery: vi.fn(async () => ({
        confirmed: [],
        unresolved: [{ target, status: "scanning", detail: "Nog niet geïndexeerd" }],
        failedChecks: 0,
      })),
    } as TdarrQueueService;
    const service = createTdarrAutomationService({
      enabled: true,
      intervalMs: 60_000,
      batchSize: 1,
      maxActive: 1,
      client,
      queueService,
      operationsRepository,
      qualityControlRepository: workspace([1]),
      getMediaItems: () => [media(1)],
      getStorageCapacity: () => ({ availableBytes: 10_000_000, totalBytes: 20_000_000 }),
      now: () => "2026-09-11T00:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000102",
    });

    const state = await service.run();

    expect(state).toMatchObject({ status: "attention", lastSubmitted: 0 });
    expect(state.lastError).toContain("0/1");
    expect(state.lastError).toContain("Niet opnieuw indienen zonder reconciliatie");
    expect(recordSubmission).not.toHaveBeenCalled();
    expect(operationsRepository.findConversionBatch("00000000-0000-4000-8000-000000000102")?.status).toBe("indeterminate");
  });

  it("marks a failed retry claim as a local failure because no Tdarr write happened", async () => {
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
    const client = connectedClient(targets);
    const retryRows = targets.map((target) => ({ media_id: target.id, external_run_id: `retry-${target.id}` }));
    let dispatchCount = 0;
    const dispatch = vi.fn((runId: string) => {
      void runId;
      dispatchCount += 1;
      return dispatchCount === 1;
    });
    const qualityRetries = {
      offerFailedReplacements: () => 0,
      candidates: vi.fn(() => retryRows),
      dispatch,
      releaseDispatch: vi.fn(() => true),
      delivery: vi.fn(),
    } as unknown as QualityRetryService;
    const queueService = {
      recordSubmission: vi.fn(),
      refreshActive: vi.fn(),
      list: vi.fn(() => []),
      probeDelivery: vi.fn(),
    } as TdarrQueueService;
    const service = createTdarrAutomationService({
      enabled: true,
      intervalMs: 60_000,
      batchSize: 2,
      maxActive: 2,
      client,
      queueService,
      qualityRetries,
      operationsRepository,
      qualityControlRepository: workspace([]),
      getMediaItems: () => [media(1), media(2)],
      getStorageCapacity: () => ({ availableBytes: 10_000_000, totalBytes: 20_000_000 }),
      now: () => "2026-09-11T00:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000103",
    });

    const state = await service.run();
    const firstClaimedRun = dispatch.mock.calls[0]?.[0];

    expect(client.queue).not.toHaveBeenCalled();
    expect(queueService.probeDelivery).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(firstClaimedRun).toMatch(/^retry-[12]$/);
    expect(qualityRetries.releaseDispatch).toHaveBeenCalledWith(firstClaimedRun);
    expect(qualityRetries.delivery).not.toHaveBeenCalled();
    expect(state.lastError).toContain("nog geen Tdarr-write");
    expect(operationsRepository.findConversionBatch("00000000-0000-4000-8000-000000000103")?.status).toBe("failed");
  });

  it.each([
    { runId: "recovery:one", bindingFails: false }, { runId: "retry-one", bindingFails: false },
    { runId: "recovery:one", bindingFails: true }, { runId: "retry-one", bindingFails: true },
  ])("binds $runId after dispatch and before queue, rolling back admission if binding fails ($bindingFails)", async ({ runId, bindingFails }) => {
    const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = connectedClient([target]);
    const dispatch = vi.fn(() => true); const releaseDispatch = vi.fn(() => true);
    const qualityRetries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 1, external_run_id: runId }]), dispatch, releaseDispatch, delivery: vi.fn() } as unknown as QualityRetryService;
    const bind = vi.fn(() => { if (bindingFails) throw new Error("binding unavailable"); });
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) }, qualityRetries, recoveryProgress: { bind },
      operationsRepository, qualityControlRepository: workspace([]), getMediaItems: () => [media(1)],
      getStorageCapacity: () => ({ availableBytes: 10000000, totalBytes: 20000000 }), createBatchId: () => "binding-batch",
    });
    await service.run();
    expect(bind).toHaveBeenCalledExactlyOnceWith(runId, "tdarr:binding-batch:1");
    expect(dispatch.mock.invocationCallOrder[0]).toBeLessThan(bind.mock.invocationCallOrder[0]!);
    if (bindingFails) {
      expect(client.queue).not.toHaveBeenCalled();
      expect(releaseDispatch).toHaveBeenCalledWith(runId);
      expect(operationsRepository.findConversionBatch("binding-batch")?.status).toBe("failed");
    } else {
      expect(bind.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(client.queue).mock.invocationCallOrder[0]!);
      expect(releaseDispatch).not.toHaveBeenCalled();
    }
  });

  it("stores source generation evidence in the canonical automatic batch payload", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = {
      id: 1,
      title: "Media 1",
      path: "/Films/Media 1.mkv",
      tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: null,
    };
    const client = connectedClient([target]);
    const queueService = { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) } as TdarrQueueService;
    const service = createTdarrAutomationService({
      enabled: true,
      intervalMs: 60_000,
      batchSize: 1,
      maxActive: 1,
      client,
      queueService,
      operationsRepository,
      qualityControlRepository: workspace([1]),
      getMediaItems: () => [media(1)],
      getStorageCapacity: () => ({ availableBytes: 10_000_000, totalBytes: 20_000_000 }),
      now: () => "2026-09-11T00:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000104",
    });

    await service.run();
    const batch = operationsRepository.findConversionBatch("00000000-0000-4000-8000-000000000104")!;
    const payload = JSON.parse(batch.payloadJson!);

    expect(payload.items[0]).toMatchObject({
      id: 1,
      sourceSizeBytes: 1_001,
      sourceImportedAt: "2026-09-10T23:51:00.000Z",
      tdarrPath: target.tdarrPath,
    });
  });
});
