import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import { createOperationsRepository } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";
import { createTdarrAutomationService, inMaintenanceWindow } from "../services/tdarrAutomationService";
import type { TdarrQueueService } from "../services/tdarrQueueService";
import type { QualityRetryService } from "../services/qualityRetryService";

const cleanup: Array<() => void> = [];

afterEach(() => {
  while (cleanup.length > 0) cleanup.pop()?.();
});

function qualityRepository(readyCount = 2): QualityControlRepository {
  const ready = Array.from({ length: readyCount }, (_, index) => ({
    mediaId: index + 1,
    reportItemId: `report-${index + 1}`,
    title: `Media ${index + 1}`,
    path: `/Films/Media ${index + 1}.mkv`,
    codec: "h265",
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
      generatedAt: "2026-08-26T12:00:00.000Z",
      summary: {
        total: readyCount,
        states: { "assessment-pending": 0, "source-review": 0, "ready-to-encode": readyCount, processing: 0, "av1-existing": 0, "qc-pending": 0, verified: 0, preserved: 0, "qc-failed": 0, exception: 0 },
        needsAttention: 0,
        unlinkedEvidence: 0,
        assessedPercent: 100,
        verifiedPercent: 0,
      },
      review: [],
      ready,
      processing: [],
    })),
  } as unknown as QualityControlRepository;
}

function tdarrClient(targets: TdarrQueueTarget[]): TdarrClient {
  return {
    checkConnection: vi.fn(async () => ({
      configured: true as const,
      reachable: true,
      status: "good",
      version: "2.86.01",
      checkedAt: "2026-08-26T12:00:00.000Z",
      libraries: [{ id: "movies", name: "Movies", folder: "/mnt/media/Films" }],
      nodes: [{ id: "gpu", name: "RTX 4080 Super", paused: false, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0 }],
      qualityReporting: { ready: true, configuredFlows: 1, requiredFlows: 1, missingLibraries: [], error: null },
      error: null,
    })),
    preflight: vi.fn(async (items: Array<{ id: number }>) => targets.filter((target) => items.some((item) => item.id === target.id))),
    queue: vi.fn(async () => undefined),
    getFileStatus: vi.fn(),
  };
}

describe("automatic Tdarr work buffer", () => {
  it("keeps one job, requires twice its source size above the floor, and skips an unknown size", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const targets = [1, 2, 3].map(id => ({ id, title: `Media ${id}`, path: `/Films/Media ${id}.mkv`,
      tdarrPath: `/mnt/media/Films/Media ${id}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null }));
    const client = tdarrClient(targets);
    let availableBytes = 139;
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 4, maxActive: 4, client,
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(3),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      getMediaItems: () => targets.map((target, index) => ({ ...target, source: "radarr", status: "non-av1",
        codecNormalized: "h264", sizeBytes: [55, null, 20][index] })),
      minimumFreeBytes: 100, singleJobStorageReserve: true,
      getStorageCapacity: () => ({ availableBytes, totalBytes: 1000 }),
    });
    expect(await service.run()).toMatchObject({ maxActive: 1, lastSubmitted: 0 });
    expect(client.queue).not.toHaveBeenCalled();
    availableBytes = 140;
    expect(await service.run()).toMatchObject({ maxActive: 1, lastSubmitted: 1,
      storage: { minimumFreeBytes: 100, reservedForBatchBytes: 40, safe: true } });
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[2]]);
  });

  it("tells a manual handoff to wait for the storage floor plus a double reserve, an unknown size and the global pause", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const client = tdarrClient([]);
    let paused = false;
    client.getGlobalPause = vi.fn(async () => ({ paused, reason: paused ? "manual" : null })) as never;
    let availableBytes = 139;
    const service = createTdarrAutomationService({
      enabled: false, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      getMediaItems: () => [], minimumFreeBytes: 100, singleJobStorageReserve: true,
      getStorageCapacity: () => ({ availableBytes, totalBytes: 1000 }),
    });
    // 100 floor + 2 x 20 reserve = 140 needed.
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 20 }])).toMatch(/^Handmatige overdracht geweigerd/);
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: null }])).toMatch(/betrouwbare brongrootte/);
    availableBytes = 140;
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 20 }])).toBeNull();
    paused = true;
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 20 }])).toMatch(/algemene Tdarr-pauze/);
    // Tdarr unreachable is a reason to wait, not a server error.
    client.getGlobalPause = vi.fn(async () => { throw new Error("connect ECONNREFUSED 192.0.2.1:8265"); }) as never;
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 20 }])).toBe("Tdarr antwoordt nu niet, dus de pauzestand is onbekend. Probeer de overdracht zo opnieuw; er is niets verstuurd.");
  });

  it("honours an explicit stop while a start readiness probe is awaiting Tdarr", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const client = tdarrClient([]);
    const connection = await client.checkConnection();
    let finishProbe!: (value: typeof connection) => void;
    client.checkConnection = vi.fn(() => new Promise<typeof connection>(resolve => { finishProbe = resolve; }));
    const service = createTdarrAutomationService({
      enabled: false, intervalMs: 60_000, batchSize: 4, maxActive: 10, client,
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      getMediaItems: () => [], getStorageCapacity: () => ({ availableBytes: 5000, totalBytes: 10000 }),
    });
    const starting = service.startConservatively();
    await service.updateSettings({ ...service.getState().settings, enabled: false });
    finishProbe(connection);
    await expect(starting).rejects.toThrow("laatste instelling blijft gelden");
    expect(await service.run()).toMatchObject({ enabled: false, lastSubmitted: 0 });
    expect(client.queue).not.toHaveBeenCalled();
  });

  it.each(["stale", "evidence", "empty", "reserve"])("keeps start intent through a %s blocker and admits newly ready work after reconstruction", async (mode) => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const quality = qualityRepository(1);
    let waiting = true;
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const createService = () => createTdarrAutomationService({
      enabled: false, intervalMs: 60_000, batchSize: 4, maxActive: 10, client, operationsRepository,
      qualityControlRepository: quality,
      getQualityWorkspace: () => waiting && mode === "empty" ? qualityRepository(0).getWorkspace()
        : { ...quality.getWorkspace(), cache: { stale: waiting && (mode === "stale" || mode === "evidence"), evidenceStale: waiting && mode === "evidence" } },
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      getMediaItems: () => [{ id: 1, title: target.title, path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      minimumFreeBytes: 100, getStorageCapacity: () => ({ availableBytes: waiting && mode === "reserve" ? 500 : 5000, totalBytes: 10000 }),
    });
    const started = await createService().startConservatively();
    expect(started).toMatchObject({ enabled: true, batchSize: 1, maxActive: 1, lastSubmitted: 0 });
    expect(client.queue).not.toHaveBeenCalled();
    waiting = false;
    const restored = createService();
    expect(await restored.run()).toMatchObject({ enabled: true, lastSubmitted: 1 });
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([target]);
    await restored.updateSettings({ ...restored.getState().settings, enabled: false });
    await restored.run();
    expect(client.queue).toHaveBeenCalledOnce();
  });

  it("previews the scheduler's savings order without claiming, reconciling or advancing work", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const targets = Array.from({ length: 8 }, (_, offset) => ({ id: offset + 1, title: `Media ${offset + 1}`, path: `/Films/Media ${offset + 1}.mkv`,
      tdarrPath: `/mnt/media/Films/Media ${offset + 1}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null }));
    const uncertainPayload = JSON.stringify({ items: [{ id: 1, path: targets[0]!.path }] });
    operationsRepository.getOrCreateConversionBatch({ batchId: "uncertain-preview", selectionHash: "uncertain-preview", mediaIds: [1],
      status: "previewed", createdAt: "2026-10-11T00:00:00Z", payloadJson: uncertainPayload });
    operationsRepository.claimConversionBatch("uncertain-preview", "2026-10-11T00:00:01Z", uncertainPayload);
    const client = tdarrClient(targets);
    const refreshActive = vi.fn();
    const retryCandidates = vi.fn(() => []);
    const quality = qualityRepository(8);
    const workspace = quality.getWorkspace();
    for (const candidate of workspace.ready) candidate.sourceTier = [1, 3, 5, 8].includes(candidate.mediaId!) ? "BluRay Remux" : "WEB-DL";
    const items = targets.map(target => ({ id: target.id, title: target.title, path: target.id === 2 ? targets[0]!.path : target.path,
      source: "radarr", status: target.id === 6 ? "av1" : "non-av1", codecNormalized: target.id === 5 ? "h265" : target.id === 6 ? "av1" : "h264",
      sizeBytes: ([100, 90, 10, 0.5, 100, 10, 0.25, 1][target.id - 1] ?? 0) * 1024 ** 3 }));
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive, list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: quality, getQualityWorkspace: () => workspace,
      qualityRetries: { candidates: retryCandidates, offerFailedReplacements: () => 0 } as unknown as QualityRetryService,
      getMediaItems: () => items, getStorageCapacity: () => ({ availableBytes: 1000 * 1024 ** 3, totalBytes: 2000 * 1024 ** 3 }),
      postersFor: (ids) => new Map(ids.filter(id => id === 3).map(id => [id, "https://img.test/3.jpg"])),
      now: () => "2026-10-11T10:00:00Z",
    });
    const changesBefore = database.prepare("SELECT total_changes() AS total").get();
    const preview = await service.getCandidatePreview();
    expect(preview.items.map(item => item.mediaId)).toEqual([3, 8, 4, 7, 5]);
    expect(preview.totalEligible).toBe(5);
    expect(preview.excludedUncertain).toBe(2);
    expect(preview.items[0]).toMatchObject({ codec: "h264", sourceTier: "BluRay Remux", sizeBytes: 10 * 1024 ** 3, rank: 1 });
    expect(preview.items[0]!.secondaryTitle).toBeNull();
    // Display only: the library poster rides along; a file without one gets null.
    expect(preview.items.map(item => item.posterUrl)).toEqual(["https://img.test/3.jpg", null, null, null, null]);
    expect(await service.getCandidatePreview()).toEqual(preview);
    expect(database.prepare("SELECT total_changes() AS total").get()).toEqual(changesBefore);
    expect(refreshActive).not.toHaveBeenCalled();
    expect(client.checkConnection).not.toHaveBeenCalled();
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
    expect(retryCandidates).toHaveBeenCalledWith({ readOnly: true });
    await service.run();
    expect(client.preflight).toHaveBeenCalledWith([expect.objectContaining({ id: preview.items[0]!.mediaId })]);
  });

  it("ranks a planned second pass first only when it has the turn", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const targets = Array.from({ length: 4 }, (_, offset) => ({ id: offset + 1, title: `Media ${offset + 1}`, path: `/Films/Media ${offset + 1}.mkv`,
      tdarrPath: `/mnt/media/Films/Media ${offset + 1}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null }));
    const items = targets.map(target => ({ id: target.id, title: target.title, path: target.path, source: "radarr", status: "non-av1",
      codecNormalized: target.id === 4 ? "h265" : "h264", sizeBytes: (5 - target.id) * 1024 ** 3 }));
    const preview = async (priority: boolean) => createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1,
      client: tdarrClient(targets), queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(4),
      qualityRetries: { offerFailedReplacements: () => 0, candidates: () => [{ external_run_id: "pass:1", media_id: 4, source_path: targets[3]!.path, sourceTier: "", encoderPass: "svt-av1", encoderPassPriority: priority }] } as unknown as QualityRetryService,
      getMediaItems: () => items, getStorageCapacity: () => ({ availableBytes: 1000 * 1024 ** 3, totalBytes: 2000 * 1024 ** 3 }),
      now: () => "2026-10-25T02:00:00Z",
    }).getCandidatePreview();
    expect((await preview(true)).items[0]?.mediaId).toBe(4);
    expect((await preview(false)).items[0]?.mediaId).not.toBe(4);
  });

  it("does not present stale quality candidates as current", async () => {
    const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
    const quality = qualityRepository();
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1,
      client: tdarrClient([]), operationsRepository: createOperationsRepository(database), qualityControlRepository: quality,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) }, getMediaItems: () => [],
      getQualityWorkspace: () => ({ ...quality.getWorkspace(), cache: { stale: true } }),
    });
    await expect(service.getCandidatePreview()).rejects.toThrow(/nog niet actueel/);
  });

  it.each(["indeterminate", "submitting"] as const)("quarantines %s targets across aliases and batch combinations while selecting the highest-yield safe source", async (status) => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const targets = [1, 2, 3, 4].map(id => ({ id, title: `Media ${id}`, path: `/Films/Media ${id}.mkv`,
      tdarrPath: `/mnt/media/Films/Media ${id}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null }));
    const originalPayload = JSON.stringify({ items: [{ id: 1, path: ` ${targets[0]!.path.toUpperCase().replaceAll("/", "\\\\")} ` }] });
    operationsRepository.getOrCreateConversionBatch({ batchId: "uncertain", selectionHash: "original-selection",
      mediaIds: [1], status: "previewed", createdAt: "2026-10-06T00:00:00Z", payloadJson: originalPayload });
    operationsRepository.claimConversionBatch("uncertain", "2026-10-06T00:00:01Z", originalPayload);
    if (status === "indeterminate") operationsRepository.finishConversionBatchAttempt("uncertain", status, "2026-10-06T00:00:02Z", "Acceptance unknown");
    const originalBatch = operationsRepository.findConversionBatch("uncertain");
    const client = tdarrClient(targets);
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 2, maxActive: 2, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(4),
      getMediaItems: () => targets.map(target => ({ id: target.id, title: target.title,
        path: target.id === 2 ? targets[0]!.path : target.path, source: "radarr", status: "non-av1",
        codecNormalized: target.id === 4 ? "h265" : "h264", sizeBytes: target.id === 4 ? 100_000 : 5000 - target.id })),
      getStorageCapacity: () => ({ availableBytes: 1_000_000, totalBytes: 2_000_000 }),
    });
    const result = await service.run();
    expect(result.lastSubmitted).toBe(2);
    expect(result.blockedItems).toBe(2);
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[2], targets[3]]);
    expect(vi.mocked(client.preflight).mock.calls.flatMap(([items]) => items.map(item => item.id))).toEqual([3, 4]);
    expect(operationsRepository.findConversionBatch("uncertain")).toEqual(originalBatch);
  });

  it("keeps an all-uncertain pool blocked without another preflight or handoff", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const payload = JSON.stringify({ items: [{ id: 1, path: "/Films/Media 1.mkv" }] });
    operationsRepository.getOrCreateConversionBatch({ batchId: "uncertain", selectionHash: "unknown", mediaIds: [1],
      status: "previewed", createdAt: "2026-10-06T00:00:00Z", payloadJson: payload });
    operationsRepository.claimConversionBatch("uncertain", "2026-10-06T00:00:01Z", payload);
    operationsRepository.finishConversionBatchAttempt("uncertain", "indeterminate", "2026-10-06T00:00:02Z");
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264" }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    await expect(service.run()).resolves.toMatchObject({ status: "attention", blockedItems: 1, lastSubmitted: 0,
      lastError: expect.stringContaining("overdracht") });
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("blocks a changed source alias that resolves to the same uncertain Tdarr path", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const targets = [1, 2].map(id => ({ id, title: `Media ${id}`, path: `/Films/Media ${id}.mkv`,
      tdarrPath: id === 1 ? "/mnt/media/Films/Unknown.mkv" : "/mnt/media/Films/Safe.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null }));
    const payload = JSON.stringify({ items: [{ id: 99, path: "/old/source.mkv", tdarrPath: targets[0]!.tdarrPath }] });
    operationsRepository.getOrCreateConversionBatch({ batchId: "uncertain", selectionHash: "unknown", mediaIds: [99],
      status: "previewed", createdAt: "2026-10-06T00:00:00Z", payloadJson: payload });
    operationsRepository.claimConversionBatch("uncertain", "2026-10-06T00:00:01Z", payload);
    operationsRepository.finishConversionBatchAttempt("uncertain", "indeterminate", "2026-10-06T00:00:02Z");
    const client = tdarrClient(targets);
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(2),
      getMediaItems: () => targets.map(target => ({ id: target.id, title: target.title, path: target.path,
        source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 3000 - target.id })),
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1, blockedItems: 1 });
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[1]]);
  });

  it.each([null, "{invalid", JSON.stringify({ items: [] }), JSON.stringify({ items: [{ id: 2, path: "/Films/Media 1.mkv" }] })])(
    "fails closed on incomplete uncertain target evidence (%s)", async (payload) => {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      cleanup.push(() => database.close());
      const operationsRepository = createOperationsRepository(database);
      database.prepare("INSERT INTO conversion_batches (batch_id,selection_hash,media_ids_json,status,created_at,updated_at,payload_json,idempotency_key) VALUES (?,?,?,'indeterminate',?,?,?,'conversion-batch:uncertain')")
        .run("uncertain", "unknown", "[1]", "2026-10-06T00:00:00Z", "2026-10-06T00:00:00Z", payload);
      const client = tdarrClient([]);
      const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
        queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
        operationsRepository, qualityControlRepository: qualityRepository(1),
        getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264" }],
        getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
      });
      await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, status: "attention",
        lastError: expect.stringContaining("onvolledig doelbewijs") });
      expect(client.preflight).not.toHaveBeenCalled();
      expect(client.queue).not.toHaveBeenCalled();
    });

  it("only releases uncertain source exclusion after an explicit reconciliation", () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createOperationsRepository(database);
    const payload = JSON.stringify({ items: [{ id: 1, path: "/Films/Media 1.mkv" }] });
    repository.getOrCreateConversionBatch({ batchId: "uncertain", selectionHash: "unknown", mediaIds: [1],
      status: "previewed", createdAt: "2026-10-06T00:00:00Z", payloadJson: payload });
    repository.claimConversionBatch("uncertain", "2026-10-06T00:00:01Z", payload);
    repository.finishConversionBatchAttempt("uncertain", "indeterminate", "2026-10-06T00:00:02Z");
    expect(repository.getUnresolvedConversionTargets().mediaIds.has(1)).toBe(true);
    repository.reconcileConversionBatch("uncertain", "failed", "2026-10-06T00:00:03Z", "Operator verified absence");
    expect(repository.getUnresolvedConversionTargets().mediaIds.size).toBe(0);
  });

  describe("stale uncertain handoffs", () => {
    const target = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    function setup(updatedAt: string, probe: () => Promise<{ confirmed: typeof target[]; unresolved: []; failedChecks: number }>, status = "non-av1") {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      cleanup.push(() => database.close());
      const operationsRepository = createOperationsRepository(database);
      database.prepare("INSERT INTO conversion_batches (batch_id,selection_hash,media_ids_json,status,created_at,updated_at,payload_json,idempotency_key) VALUES (?,?,?,'indeterminate',?,?,?,'conversion-batch:uncertain')")
        .run("uncertain", "unknown", "[1]", updatedAt, updatedAt, JSON.stringify({ items: [{ id: 1, path: target.path, tdarrPath: target.tdarrPath }] }));
      const client = tdarrClient([target]);
      const probeDelivery = vi.fn(probe);
      const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
        queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []), probeDelivery },
        operationsRepository, qualityControlRepository: qualityRepository(1), now: () => "2026-12-19T12:00:00.000Z",
        getMediaItems: () => [{ id: 1, title: target.title, path: target.path, source: "radarr", status, codecNormalized: "h264" }],
        getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
      } as Parameters<typeof createTdarrAutomationService>[0]);
      const batchStatus = () => (database.prepare("SELECT status, detail FROM conversion_batches WHERE batch_id='uncertain'").get() as { status: string; detail: string });
      return { service, client, probeDelivery, batchStatus };
    }

    it("returns a source to the ordinary preflight when Tdarr has nothing queued for it after twelve hours", async () => {
      const { service, client, batchStatus } = setup("2026-12-18T20:00:00.000Z", async () => ({ confirmed: [], unresolved: [], failedChecks: 0 }));
      await service.run();
      expect(batchStatus()).toMatchObject({ status: "failed", detail: expect.stringContaining("geen doel in de Tdarr-wachtrij") });
      // The source passes the full preflight again before the one new queue write.
      expect(client.preflight).toHaveBeenCalled();
      expect(client.queue).toHaveBeenCalledOnce();
    });

    it("records delivery when Tdarr has the target queued or processing", async () => {
      const { service, client, batchStatus } = setup("2026-12-18T20:00:00.000Z", async () => ({ confirmed: [target], unresolved: [], failedChecks: 0 }));
      // As the real client does: a file that is queued or processing never passes preflight.
      vi.mocked(client.preflight).mockRejectedValue(new Error("Media 1 is already queued or processing in Tdarr"));
      await service.run();
      expect(batchStatus().status).toBe("submitted");
      expect(client.queue).not.toHaveBeenCalled();
    });

    it("leaves a young handoff and a failed status check alone", async () => {
      const young = setup("2026-12-19T06:00:00.000Z", async () => ({ confirmed: [], unresolved: [], failedChecks: 0 }));
      await young.service.run();
      expect(young.probeDelivery).not.toHaveBeenCalled();
      expect(young.batchStatus().status).toBe("indeterminate");
      expect(young.client.queue).not.toHaveBeenCalled();
      const unreachable = setup("2026-12-18T20:00:00.000Z", async () => ({ confirmed: [], unresolved: [], failedChecks: 1 }));
      await unreachable.service.run();
      expect(unreachable.batchStatus().status).toBe("indeterminate");
      expect(unreachable.client.queue).not.toHaveBeenCalled();
    });
  });

  it("marks a handoff uncertain instead of leaving it submitting when recording fails after Tdarr accepted it", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const target = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const recordSubmission = vi.fn(() => { throw new Error("SQLITE_BUSY: database is locked"); });
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission, refreshActive: vi.fn(), list: vi.fn(() => []),
        probeDelivery: vi.fn(async () => ({ confirmed: [target], unresolved: [], failedChecks: 0 })) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: target.title, path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 10 }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    } as Parameters<typeof createTdarrAutomationService>[0]);
    await service.run();
    expect(client.queue).toHaveBeenCalledOnce();
    const batches = database.prepare("SELECT status, detail FROM conversion_batches").all() as Array<{ status: string; detail: string | null }>;
    expect(batches).toEqual([expect.objectContaining({ status: "indeterminate", detail: expect.stringContaining("SQLITE_BUSY") })]);
  });

  it("does not claim or submit a source quarantined while preflight was awaiting Tdarr", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createOperationsRepository(database);
    const target = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    vi.mocked(client.preflight).mockImplementation(async () => {
      const payload = JSON.stringify({ items: [{ id: target.id, path: target.path, tdarrPath: target.tdarrPath }] });
      repository.getOrCreateConversionBatch({ batchId: "concurrent", selectionHash: "concurrent", mediaIds: [1],
        status: "previewed", createdAt: "2026-10-06T00:00:00Z", payloadJson: payload });
      repository.claimConversionBatch("concurrent", "2026-10-06T00:00:01Z", payload);
      repository.finishConversionBatchAttempt("concurrent", "indeterminate", "2026-10-06T00:00:02Z");
      return [target];
    });
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: repository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: target.title, path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264" }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, status: "attention", blockedItems: 1 });
    expect(client.queue).not.toHaveBeenCalled();
    expect(database.prepare("SELECT count(*) AS count FROM conversion_batches WHERE status='submitted'").get()).toEqual({ count: 0 });
  });

  it("blocks GPU-only admission during a known GPU outage and recovers on a later tick", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const healthy = await client.checkConnection();
    vi.mocked(client.checkConnection).mockResolvedValue({ ...healthy,
      gpu: { configured: true, available: false, updatedAt: new Date().toISOString(), devices: [], error: "No devices" },
    });
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    await expect(service.run()).resolves.toMatchObject({ status: "attention", lastSubmitted: 0, lastError: expect.stringContaining("GPU") });
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
    vi.mocked(client.checkConnection).mockResolvedValue({ ...healthy,
      gpu: { configured: true, available: true, updatedAt: new Date().toISOString(), error: null,
        devices: [{ id: "gpu-1", name: "Test GPU", utilization: 0, memoryUsedMb: 0, memoryTotalMb: 16384,
          temperatureC: 40, powerDrawW: 20, powerLimitW: 320, encoderUtilization: 0, decoderUtilization: 0, fanSpeed: 0 }],
      },
    });
    await expect(service.run()).resolves.toMatchObject({ status: "idle", lastSubmitted: 1 });
    expect(operationsRepository.findConversionBatch(service.getState().lastBatchId!)).toMatchObject({ status: "submitted" });
  });

  it.each([
    ["waits while other programs fill the graphics card", { used: 14_682, total: 16_376 }, {}, 0],
    ["goes on once a 4K encode fits", { used: 13_300, total: 16_376 }, {}, 1],
    ["asks a small card for no more than half its memory", { used: 2_000, total: 4_096 }, {}, 1],
    ["does not block on a reading without a size", { used: 0, total: 0 }, {}, 1],
    ["does not hold its own running encode against the card", { used: 14_682, total: 16_376 },
      { workers: 2, gpuWorkers: 2, activeWorkers: 1, active: [{ id: "w1", type: "transcodegpu", file: "/mnt/media/Films/Other.mkv", progress: 50, fps: null, eta: null, stage: "Encoding", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] }, 1],
  ])("%s", async (_name, memory, node, submitted) => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const healthy = await client.checkConnection();
    vi.mocked(client.checkConnection).mockResolvedValue({ ...healthy, nodes: [{ ...healthy.nodes[0]!, ...node }],
      gpu: { configured: true, available: true, updatedAt: new Date().toISOString(), error: null,
        devices: [{ id: "gpu-1", name: "Test GPU", utilization: 0, memoryUsedMb: memory.used, memoryTotalMb: memory.total,
          temperatureC: 40, powerDrawW: 20, powerLimitW: 320, encoderUtilization: 0, decoderUtilization: 0, fanSpeed: 0 }] } });
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 2, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    const state = await service.run();
    expect(state.lastSubmitted).toBe(submitted);
    expect(state).toMatchObject(submitted === 1 ? { status: "idle", lastErrorCode: null } : { status: "attention", lastErrorCode: "gpu", lastError: expect.stringContaining("grafische kaart") });
    if (submitted === 0) expect(client.queue).not.toHaveBeenCalled();
  });

  it("awaits the current quality projection before selecting candidates", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const repository = qualityRepository(1);
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client: tdarrClient([target]),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: repository,
      getQualityWorkspace: async () => repository.getWorkspace(),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    await expect(service.startConservatively()).resolves.toMatchObject({ status: "idle", lastSubmitted: 1 });
    expect(operationsRepository.findConversionBatch(service.getState().lastBatchId!)).toMatchObject({ status: "submitted" });
  });

  it("starts a one-slot conversion only after the storage gate passes", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Not required" };
    const client = tdarrClient([target]);
    let free = 50;
    const service = createTdarrAutomationService({
      enabled: false, intervalMs: 60_000, batchSize: 4, maxActive: 10, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 10 }],
      minimumFreeBytes: 100,
      getStorageCapacity: () => ({ availableBytes: free, totalBytes: 1_000 }),
    });
    expect(service.getState().storage).toMatchObject({ availableBytes: 50, minimumFreeBytes: 100, safe: false });
    await expect(service.startConservatively()).rejects.toThrow(/Omzettingen blijven uit/);
    expect(service.getState().enabled).toBe(false);
    expect(client.checkConnection).not.toHaveBeenCalled();
    free = 500;
    const started = await service.startConservatively();
    expect(started).toMatchObject({ enabled: true, batchSize: 1, maxActive: 1, lastSubmitted: 1 });
    expect(client.queue).toHaveBeenCalledOnce();
  });

  describe("Unraid array admission gate", () => {
    const disk7Down = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const healthyArray = { known: true, dataHealthy: true, problems: [] };
    const reason = "Array niet volledig: disk7 uitgeschakeld; nieuwe omzettingen wachten tot alle dataschijven in orde zijn.";
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };

    function setup(enabled: boolean, getArrayState?: () => typeof disk7Down | typeof healthyArray | { known: boolean; dataHealthy: boolean; problems: never[] }) {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      cleanup.push(() => database.close());
      const operationsRepository = createOperationsRepository(database);
      const client = { ...tdarrClient([target]), setNodePaused: vi.fn() };
      const queueService = { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) };
      const service = createTdarrAutomationService({
        enabled, intervalMs: 60_000, batchSize: 1, maxActive: 1, client, queueService,
        operationsRepository, qualityControlRepository: qualityRepository(1),
        getMediaItems: () => [{ id: 1, title: "Media 1", path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
        getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
        ...(getArrayState ? { getArrayState } : {}),
      });
      return { client, queueService, operationsRepository, service };
    }

    it("admits nothing while a data disk is down and admits again once every data disk is in order", async () => {
      let array: typeof disk7Down | typeof healthyArray = disk7Down;
      const { client, queueService, operationsRepository, service } = setup(true, () => array);
      await expect(service.run()).resolves.toMatchObject({ status: "attention", lastSubmitted: 0, lastError: reason, lastErrorCode: "array" });
      expect(client.preflight).not.toHaveBeenCalled();
      expect(client.queue).not.toHaveBeenCalled();
      // Running work is left alone: the tracked queue is still reconciled, no node is paused, nothing is cancelled.
      expect(queueService.refreshActive).toHaveBeenCalled();
      expect(client.setNodePaused).not.toHaveBeenCalled();
      expect(operationsRepository.listIntegrationAudit()).toContainEqual(expect.objectContaining({ integration: "tdarr-auto", status: "failed", detail: reason }));
      array = healthyArray;
      await expect(service.run()).resolves.toMatchObject({ status: "idle", lastSubmitted: 1, lastError: null, lastErrorCode: null });
      expect(client.queue).toHaveBeenCalledExactlyOnceWith([target]);
    });

    it("marks only array refusals with the array code", async () => {
      const { client, service } = setup(true, () => healthyArray);
      vi.mocked(client.checkConnection).mockResolvedValue({ ...(await client.checkConnection()), reachable: false, error: "Tdarr is niet bereikbaar" });
      await expect(service.run()).resolves.toMatchObject({ status: "attention", lastError: "Tdarr is niet bereikbaar", lastErrorCode: null });
    });

    it("rechecks the array directly before claiming a batch", async () => {
      let reads = 0;
      // Healthy at the start of the tick, down by the time preflight has answered.
      const { client, service } = setup(true, () => (reads++ === 0 ? healthyArray : disk7Down));
      await expect(service.run()).resolves.toMatchObject({ status: "attention", lastSubmitted: 0, lastError: reason });
      expect(client.preflight).toHaveBeenCalled();
      expect(client.queue).not.toHaveBeenCalled();
    });

    it("names a stopped array without disks", async () => {
      const { client, service } = setup(true, () => ({ known: true, dataHealthy: false, problems: [] }));
      await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, lastError: "Array niet gestart; nieuwe omzettingen wachten tot alle dataschijven in orde zijn." });
      expect(client.queue).not.toHaveBeenCalled();
    });

    it("does not block when the array state is unknown or not read at all", async () => {
      for (const getArrayState of [() => ({ known: false, dataHealthy: true, problems: [] as never[] }), undefined]) {
        const { client, service } = setup(true, getArrayState);
        await expect(service.run()).resolves.toMatchObject({ status: "idle", lastSubmitted: 1 });
        expect(client.queue).toHaveBeenCalledOnce();
      }
    });

    it("refuses a manual start with the array reason and leaves automation off", async () => {
      let array: typeof disk7Down | typeof healthyArray = disk7Down;
      const { client, service } = setup(false, () => array);
      await expect(service.startConservatively()).rejects.toThrow(reason);
      expect(service.getState().enabled).toBe(false);
      expect(client.checkConnection).not.toHaveBeenCalled();
      expect(client.queue).not.toHaveBeenCalled();
      array = healthyArray;
      await expect(service.startConservatively()).resolves.toMatchObject({ enabled: true, lastSubmitted: 1 });
    });
  });

  it("does not let an active healthcheck consume the only transcode slot", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Not required" };
    const client = tdarrClient([target]);
    const originalCheck = client.checkConnection;
    client.checkConnection = vi.fn(async () => {
      const connection = await originalCheck();
      connection.nodes[0] = { ...connection.nodes[0]!, activeWorkers: 1, active: [{ id: "hc", type: "healthcheckgpu", file: "/mnt/media/Films/Other.mkv", progress: 50, fps: null, eta: null, stage: "Analysing", startedAt: null, sourceSizeBytes: null, outputSizeBytes: null }] };
      return connection;
    });
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1_000 }],
      getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }),
    });
    const result = await service.run();
    expect(result.lastSubmitted).toBe(1);
    expect(client.queue).toHaveBeenCalledOnce();
  });

  it.each(["missing", "throws", "nan", "impossible"])("blocks unmeasured storage (%s) before contacting Tdarr", async (mode) => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media", path: "/Films/Media.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      getStorageCapacity: mode === "missing" ? undefined : () => {
        if (mode === "throws") throw new Error("unmounted");
        return { availableBytes: mode === "nan" ? NaN : 200, totalBytes: 100 };
      },
    });
    await expect(service.run()).resolves.toMatchObject({ status: "attention", lastSubmitted: 0, storage: { safe: false, availableBytes: null } });
    expect(client.checkConnection).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });
  it("queues only available capacity and persists one auditable batch", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 2, title: "Media 2", path: "/Films/Media 2.mkv", tdarrPath: "/mnt/media/Films/Media 2.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Not required" };
    const client = tdarrClient([target]);
    const recordSubmission = vi.fn();
    const queueService = { recordSubmission, refreshActive: vi.fn(), list: vi.fn(() => []) } as TdarrQueueService;
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true,
      intervalMs: 60_000,
      batchSize: 10,
      maxActive: 1,
      client,
      queueService,
      operationsRepository,
      qualityControlRepository: qualityRepository(2),
      getMediaItems: () => [1, 2].map((id) => ({
        id,
        title: `Media ${id}`,
        path: `/Films/Media ${id}.mkv`,
        source: "radarr",
        status: "non-av1",
        codecNormalized: "h265",
        sizeBytes: id * 1_000,
        lastImportedAt: id === 2 ? "2026-08-26T10:00:00.000Z" : null,
      })),
      now: () => "2026-08-26T12:00:00.000Z",
      createBatchId: () => "00000000-0000-4000-8000-000000000001",
    });

    const state = await service.run();

    expect(state).toMatchObject({ status: "idle", active: 1, pendingReady: 1, lastSubmitted: 1, lastBatchId: "00000000-0000-4000-8000-000000000001" });
    expect(client.queue).toHaveBeenCalledWith([target]);
    expect(recordSubmission).toHaveBeenCalledWith(
      state.lastBatchId,
      [target],
      new Map([[2, 2_000]]),
      new Map([[2, "h265"]]),
      new Map([[2, "2026-08-26T10:00:00.000Z"]]),
      "2026-08-26T12:00:00.000Z",
    );
    expect(operationsRepository.findConversionBatch(state.lastBatchId!)?.status).toBe("submitted");
    expect(operationsRepository.listIntegrationAudit(1)[0]).toMatchObject({ integration: "tdarr-auto", action: "queue", itemCount: 1, status: "submitted" });
  });

  it("reconciles the tracked Tdarr queue before calculating admission capacity", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    let refreshed = false;
    vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockImplementation(() => refreshed ? [{ id: 99 }] as never : []);
    const refreshActive = vi.fn(async () => { refreshed = true; return { checked: 1, failed: 0 }; });
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive, list: vi.fn(() => []) } as TdarrQueueService,
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media", path: "/Films/Media.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
      getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }),
    });

    await expect(service.run()).resolves.toMatchObject({ status: "idle", active: 1, lastSubmitted: 0 });
    expect(refreshActive).toHaveBeenCalledOnce();
    expect(client.checkConnection).not.toHaveBeenCalled();
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("rechecks destination capacity immediately before batch claim and aborts if it changed", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media", path: "/Films/Media.mkv", tdarrPath: "/mnt/media/Films/Media.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Not required" };
    const client = tdarrClient([target]);
    const storage = vi.fn()
      .mockReturnValueOnce({ availableBytes: 2_000, totalBytes: 10_000 })
      .mockReturnValueOnce({ availableBytes: 2_000, totalBytes: 10_000 })
      .mockReturnValue({ availableBytes: 500, totalBytes: 10_000 });
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) } as TdarrQueueService,
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media", path: "/Films/Media.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1_000 }],
      getStorageCapacity: storage,
      createBatchId: () => "00000000-0000-4000-8000-000000000003",
    });

    await expect(service.run()).resolves.toMatchObject({
      status: "attention", lastSubmitted: 0, storage: { safe: false, availableBytes: 500 },
      lastError: expect.stringContaining("opslag"),
    });
    expect(storage).toHaveBeenCalledTimes(3);
    expect(client.preflight).toHaveBeenCalledWith([{ id: 1, title: "Media", path: "/Films/Media.mkv" }]);
    expect(client.queue).not.toHaveBeenCalled();
    expect(operationsRepository.findConversionBatch("00000000-0000-4000-8000-000000000003")).toMatchObject({ status: "previewed" });
  });

  it("does not ask Tdarr for more work while the bounded buffer is full", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockReturnValue([{ id: 1 }] as never);
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true,
      intervalMs: 60_000,
      batchSize: 10,
      maxActive: 1,
      client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository,
      qualityControlRepository: qualityRepository(5),
      getMediaItems: () => [],
    });

    await expect(service.run()).resolves.toMatchObject({ status: "idle", active: 1, pendingReady: 5, lastSubmitted: 0 });
    expect(client.checkConnection).not.toHaveBeenCalled();
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it.each(["manual", "cache", "unavailable"] as const)("reports a global %s blocker even with a full queued buffer and recovers without resubmission", async (reason) => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockReturnValue([{ id: 1 }] as never);
    const client = tdarrClient([]);
    client.getGlobalPause = vi.fn(async () => {
      if (reason === "unavailable") throw new Error("global pause unavailable");
      return { paused: true, reason };
    });
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(5), getMediaItems: () => [],
    });
    await expect(service.run()).resolves.toMatchObject({ status: "attention", lastSubmitted: 0 });
    expect(service.getState().lastError).toMatch(reason === "cache" ? /transcodecache/ : reason === "manual" ? /algemene Tdarr-pauze/ : /global pause unavailable/);
    vi.mocked(client.getGlobalPause).mockResolvedValue({ paused: false, reason: null });
    await expect(service.run()).resolves.toMatchObject({ status: "idle", active: 1, pendingReady: 5, lastSubmitted: 0, lastError: null });
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("always fills scarce capacity with an eligible H.264 source before HEVC", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const repository = qualityRepository(2);
    const workspace = repository.getWorkspace();
    workspace.ready[0]!.codec = "h264";
    workspace.ready[0]!.sourceTier = "HDTV";
    workspace.ready[1]!.codec = "h265";
    workspace.ready[1]!.sourceTier = "REMUX";
    const h264Target: TdarrQueueTarget = { id: 1, title: "H264", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const h265Target: TdarrQueueTarget = { id: 2, title: "HEVC", path: "/Films/Media 2.mkv", tdarrPath: "/mnt/media/Films/Media 2.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([h264Target, h265Target]);
    const recordSubmission = vi.fn();
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 10, maxActive: 1, client,
      queueService: { recordSubmission, refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: repository,
      getMediaItems: () => [
        { id: 1, title: "H264", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1_000 },
        { id: 2, title: "HEVC", path: "/Films/Media 2.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 100_000_000_000 },
      ],
      createBatchId: () => "00000000-0000-4000-8000-000000000002",
    });

    await service.run();

    expect(client.queue).toHaveBeenCalledWith([h264Target]);
    expect(recordSubmission).toHaveBeenCalledWith(
      expect.any(String),
      [h264Target],
      new Map([[1, 1_000]]),
      new Map([[1, "h264"]]),
      new Map([[1, null]]),
      expect.any(String),
    );
  });

  it("does not let collection balancing move HEVC ahead of additional H.264 work", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const repository = qualityRepository(3);
    const workspace = repository.getWorkspace();
    workspace.ready[0]!.codec = "h264";
    workspace.ready[1]!.codec = "h264";
    workspace.ready[2]!.codec = "h265";
    const targets = [1, 2, 3].map((id) => ({
      id, title: `Media ${id}`, path: id < 3 ? `/Series/One/Media ${id}.mkv` : `/Series/Two/Media ${id}.mkv`,
      tdarrPath: `/mnt/media/Media ${id}.mkv`, libraryId: "series", libraryName: "Series", indexed: true, tdarrDecision: null,
    } satisfies TdarrQueueTarget));
    const client = tdarrClient(targets);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 2, maxActive: 2, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: repository,
      getMediaItems: () => [
        { id: 1, title: "H264 one", path: "/Series/One/Media 1.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1_000 },
        { id: 2, title: "H264 two", path: "/Series/One/Media 2.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 900 },
        { id: 3, title: "HEVC", path: "/Series/Two/Media 3.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 100_000_000_000 },
      ],
    });

    await service.run();

    expect(client.queue).toHaveBeenCalledWith(targets.slice(0, 2));
  });

  it("measures the storage before its first run, so a restart shows no unknown-storage blocker", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client: tdarrClient([]),
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0),
      getMediaItems: () => [],
      minimumFreeBytes: 100,
      getStorageCapacity: () => ({ availableBytes: 500, totalBytes: 1_000 }),
    });
    expect(service.getState()).toMatchObject({ lastRunAt: null, storage: { availableBytes: 500, minimumFreeBytes: 100, safe: true } });
  });

  it("stays idle without an error when every ready item waits on reassessment instead of automation", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const repository = qualityRepository(3);
    const workspace = repository.getWorkspace();
    workspace.automationReady = [];
    vi.mocked(repository.getWorkspace).mockReturnValue(workspace);
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: repository,
      getMediaItems: () => [1, 2, 3].map((id) => ({ id, title: `Media ${id}`, path: `/Films/Media ${id}.mkv`, source: "radarr", status: "non-av1", codecNormalized: "h265" })),
    });

    await expect(service.run()).resolves.toMatchObject({ status: "idle", pendingReady: 0, lastError: null });
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("selects eligible candidates outside the UI workspace preview", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const repository = qualityRepository(1);
    const hiddenReady = { ...repository.getWorkspace().ready[0]!, mediaId: 201, reportItemId: "report-201", codec: "h264", path: "/Films/Hidden.mkv" };
    const hiddenWorkspace = repository.getWorkspace();
    hiddenWorkspace.automationReady = [hiddenReady];
    vi.mocked(repository.getWorkspace).mockReturnValue(hiddenWorkspace);
    const target: TdarrQueueTarget = { id: 201, title: "Hidden H264", path: "/Films/Hidden.mkv", tdarrPath: "/mnt/media/Films/Hidden.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: repository,
      getMediaItems: () => [{ id: 201, title: "Hidden H264", path: "/Films/Hidden.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 10_000 }],
    });

    await service.run();

    expect(client.queue).toHaveBeenCalledWith([target]);
  });

  it("fails closed and exposes the gate error without queueing", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const client = tdarrClient([]);
    vi.mocked(client.checkConnection).mockResolvedValueOnce({
      configured: true,
      reachable: true,
      status: "good",
      version: "2.86.01",
      checkedAt: "2026-08-26T12:00:00.000Z",
      libraries: [],
      nodes: [],
      qualityReporting: { ready: false, configuredFlows: 0, requiredFlows: 1, missingLibraries: ["Movies"], error: "Reporter ontbreekt" },
      error: null,
    });
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true,
      intervalMs: 60_000,
      batchSize: 10,
      maxActive: 10,
      client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository,
      qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" }],
    });

    await expect(service.run()).resolves.toMatchObject({ status: "attention", lastError: "Reporter ontbreekt", lastSubmitted: 0 });
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("waits for an up-to-date quality snapshot before automatic queueing", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const repository = qualityRepository(1);
    const staleWorkspace = { ...repository.getWorkspace(), cache: { stale: true, refreshing: true, refreshedAt: null } };
    const client = tdarrClient([]);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true,
      intervalMs: 60_000,
      batchSize: 10,
      maxActive: 10,
      client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository,
      qualityControlRepository: repository,
      getQualityWorkspace: () => staleWorkspace,
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" }],
    });

    await expect(service.run()).resolves.toMatchObject({ status: "attention", lastError: expect.stringContaining("actuele snapshot") });
    expect(client.checkConnection).toHaveBeenCalledOnce();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("reads only the approved candidate ids from the library", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const getMediaItems = vi.fn((selector?: { ids?: readonly number[] }) => (selector?.ids ?? []).includes(1)
      ? [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1_000 }]
      : []);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(1), getMediaItems,
    });

    await service.run();

    expect(client.queue).toHaveBeenCalledWith([target]);
    expect(getMediaItems).toHaveBeenCalledWith({ ids: [1] });
  });

  it("fails closed before preflight when free storage cannot cover the safety floor and batch reserve", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const operationsRepository = createOperationsRepository(database);
    const target: TdarrQueueTarget = { id: 1, title: "Large remux", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = tdarrClient([target]);
    const service = createTdarrAutomationService({
      ...{ getStorageCapacity: () => ({ availableBytes: 10 * 1024 ** 4, totalBytes: 12 * 1024 ** 4 }) },
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(1),
      getMediaItems: () => [{ id: 1, title: "Large remux", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 60 * 1024 ** 3 }],
      minimumFreeBytes: 500 * 1024 ** 3,
      getStorageCapacity: () => ({ availableBytes: 540 * 1024 ** 3, totalBytes: 52 * 1024 ** 4 }),
    });

    await expect(service.run()).resolves.toMatchObject({
      status: "attention",
      lastSubmitted: 0,
      lastError: expect.stringContaining("minimaal 560 GiB"),
      storage: { safe: false, reservedForBatchBytes: 60 * 1024 ** 3 },
    });
    expect(client.checkConnection).toHaveBeenCalledOnce();
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });
});

it('admits bounded quality retries through the same queue and storage gates', async () => {
  const database = createDatabaseConnection(':memory:'); runMigrations(database); cleanup.push(() => database.close());
  const target: TdarrQueueTarget = { id: 1, title: 'Retry', path: '/Films/Retry.mkv', tdarrPath: '/mnt/media/Films/Retry.mkv', libraryId: 'movies', libraryName: 'Movies', indexed: true, tdarrDecision: 'Transcode error' };
  const client = tdarrClient([target]);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 1, external_run_id: 'failed-run' }]), dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]['qualityRetries']>;
  const updatedAt = '2026-09-23T12:34:56.000Z';
  const service = createTdarrAutomationService({ enabled: false, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0), qualityRetries: retries,
    getMediaItems: () => [{ id: 1, title: 'Retry', path: target.path, source: 'radarr', status: 'non-av1', codecNormalized: 'h264', sizeBytes: 1000 }],
    getStorageCapacity: () => ({ availableBytes: 100000, totalBytes: 1000000 }),
    now: () => updatedAt,
  });
  await service.run(); expect(client.queue).not.toHaveBeenCalled(); expect(retries.dispatch).not.toHaveBeenCalled();
  const next = await service.updateSettings({ enabled: true, batchSize: 1, maxActive: 1, perCollectionLimit: 1, maintenanceStart: null, maintenanceEnd: null });
  expect(next).toMatchObject({ enabled: true, settings: { enabled: true, updatedAt } });
  expect(service.getState()).toMatchObject({ enabled: true, settings: { enabled: true, updatedAt } });
  expect(next.lastSubmitted).toBe(1); expect(retries.dispatch).toHaveBeenCalledWith('failed-run');
  expect(retries.delivery).toHaveBeenCalledWith('failed-run', 'submitted'); expect(client.queue).toHaveBeenCalledWith([target]);
});

it("offers a failed replacement again by itself, in the same run and on the record", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const target: TdarrQueueTarget = { id: 1, title: "Retry", path: "/Films/Retry.mkv", tdarrPath: "/mnt/media/Films/Retry.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode error" };
  const client = tdarrClient([target]);
  const waiting: Array<{ media_id: number; external_run_id: string }> = [];
  const offerFailedReplacements = vi.fn(() => waiting.length > 0 ? 0 : waiting.push({ media_id: 1, external_run_id: "recovery:one" }));
  const retries = { offerFailedReplacements, candidates: vi.fn(() => [...waiting]), dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  let blocker: string | null = "De ssd-pool is vol.";
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0), qualityRetries: retries,
    getMediaItems: () => [{ id: 1, title: "Retry", path: target.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
    getStorageCapacity: () => ({ availableBytes: 100000, totalBytes: 1000000, blocker }),
    now: () => "2026-12-24T19:00:00.000Z",
  });
  await service.run();
  expect(offerFailedReplacements).not.toHaveBeenCalled();
  blocker = null;
  expect((await service.run()).lastSubmitted).toBe(1);
  expect(retries.dispatch).toHaveBeenCalledWith("recovery:one");
  expect(database.prepare("SELECT action, item_count FROM integration_audit WHERE action = 'offer-again'").all()).toEqual([{ action: "offer-again", item_count: 1 }]);
});

it("returns disabled automation settings coherently before the next tick", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const client = tdarrClient([]);
  const getMediaItems = vi.fn(() => []);
  const updatedAt = "2026-09-23T12:34:56.000Z";
  const service = createTdarrAutomationService({
    enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(0),
    getMediaItems, now: () => updatedAt,
  });

  const next = await service.updateSettings({
    enabled: false, batchSize: 3, maxActive: 2, perCollectionLimit: 4,
    maintenanceStart: null, maintenanceEnd: null,
  });
  const expected = {
    enabled: false, status: "disabled", batchSize: 3, maxActive: 2,
    settings: {
      enabled: false, batchSize: 3, maxActive: 2, perCollectionLimit: 4,
      maintenanceStart: null, maintenanceEnd: null, updatedAt,
    },
  };

  expect(next).toMatchObject(expected);
  expect(service.getState()).toMatchObject(expected);
  expect(service.getAdmissionState()).toEqual({ enabled: false, maintenanceActive: true });
  expect(getMediaItems).not.toHaveBeenCalled();
  expect(client.checkConnection).not.toHaveBeenCalled();
  expect(client.preflight).not.toHaveBeenCalled();
  expect(client.queue).not.toHaveBeenCalled();
});


describe("native capacity and bounded retry admission", () => {
  function setup(count = 2, maxActive = 1) {
    const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
    const targets = Array.from({ length: count }, (_, index) => ({ id: index + 1, title: `Retry ${index + 1}`,
      path: `/Films/Retry ${index + 1}.mkv`, tdarrPath: `/mnt/media/Films/Retry ${index + 1}.mkv`,
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode error" }));
    const client = tdarrClient(targets);
    const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => targets.map(target => ({ media_id: target.id, external_run_id: `failed-${target.id}` }))),
      dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
    const operationsRepository = createOperationsRepository(database);
    const storage = vi.fn(() => ({ availableBytes: 100000, totalBytes: 1000000 }));
    const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive, client,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
      operationsRepository, qualityControlRepository: qualityRepository(0), qualityRetries: retries,
      getMediaItems: () => targets.map(target => ({ ...target, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 })),
      getStorageCapacity: storage,
    });
    return { client, retries, service, targets, storage, operationsRepository };
  }

  it("waits for a manually started native encode even with no platform queue entry", async () => {
    const { client, service, retries } = setup();
    const connection = await client.checkConnection();
    connection.nodes[0]!.activeWorkers = 1;
    vi.mocked(client.checkConnection).mockResolvedValue(connection);
    await expect(service.run()).resolves.toMatchObject({ active: 1, lastSubmitted: 0, status: "idle" });
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
    expect(retries.dispatch).not.toHaveBeenCalled();
  });

  it("does not count the same tracked and native processing job twice", async () => {
    const { client, service, operationsRepository, targets } = setup(2, 2);
    vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockReturnValue([{ tdarrPath: "/mnt/media/Existing.mkv" }] as never);
    const connection = await client.checkConnection();
    connection.nodes[0]!.activeWorkers = 1;
    connection.nodes[0]!.active = [{ file: "/mnt/media/Existing.mkv" }] as never;
    vi.mocked(client.checkConnection).mockResolvedValue(connection);
    await expect(service.run()).resolves.toMatchObject({ active: 2, lastSubmitted: 1 });
    expect(client.queue).toHaveBeenCalledWith([targets[0]]);
  });

  it("counts a distinct native job in addition to tracked queued work", async () => {
    const { client, service, operationsRepository } = setup(2, 2);
    vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockReturnValue([{ tdarrPath: "/mnt/media/Existing.mkv" }] as never);
    const connection = await client.checkConnection();
    connection.nodes[0]!.activeWorkers = 1;
    connection.nodes[0]!.active = [{ file: "/mnt/media/Manual.mkv" }] as never;
    vi.mocked(client.checkConnection).mockResolvedValue(connection);
    await expect(service.run()).resolves.toMatchObject({ active: 2, lastSubmitted: 0 });
    expect(client.preflight).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("skips an already queued retry and dispatches the next eligible retry once", async () => {
    const { client, service, retries, targets } = setup();
    vi.mocked(client.preflight).mockImplementation(async items => {
      if (items.some(item => item.id === 1)) throw new Error("Already queued or processing in Tdarr");
      return targets.filter(target => items.some(item => item.id === target.id));
    });
    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1, blockedItems: 1 });
    expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[1]]);
    expect(retries.dispatch).toHaveBeenCalledExactlyOnceWith("failed-2");
    expect(retries.delivery).toHaveBeenCalledExactlyOnceWith("failed-2", "submitted");
  });

  it("keeps rejected probes bounded while scanning a larger replacement reserve", async () => {
    const { client, service, retries } = setup(100);
    vi.mocked(client.preflight).mockRejectedValue(new Error("Already queued"));
    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, blockedItems: 32 });
    expect(client.preflight).toHaveBeenCalledTimes(32);
    const firstPassIds = new Set(vi.mocked(client.preflight).mock.calls.flatMap(([items]) => items.map((item) => item.id)));
    vi.mocked(client.preflight).mockClear();

    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, blockedItems: 32 });
    expect(client.preflight).toHaveBeenCalledTimes(32);
    const secondPassIds = new Set(vi.mocked(client.preflight).mock.calls.flatMap(([items]) => items.map((item) => item.id)));
    expect([...secondPassIds].some((id) => !firstPassIds.has(id))).toBe(true);

    expect(retries.dispatch).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("rechecks storage before probing a replacement candidate", async () => {
    const { client, service, storage, retries } = setup();
    vi.mocked(client.preflight).mockImplementation(async () => {
      storage.mockReturnValue({ availableBytes: 500, totalBytes: 1000000 });
      throw new Error("Already queued");
    });
    await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, storage: { safe: false }, lastError: expect.stringContaining("opslag") });
    expect(client.preflight).toHaveBeenCalledTimes(1);
    expect(retries.dispatch).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });

  it("honours a pause during blocked preflight without probing or dispatching another retry", async () => {
    const { client, service, operationsRepository, retries } = setup();
    vi.mocked(client.preflight).mockImplementation(async () => {
      operationsRepository.saveTdarrAutomationSettings({ enabled: false, batchSize: 1, maxActive: 1, perCollectionLimit: 1, maintenanceStart: null, maintenanceEnd: null }, new Date().toISOString());
      throw new Error("Already queued");
    });
    await expect(service.run()).resolves.toMatchObject({ status: "disabled", lastSubmitted: 0 });
    expect(client.preflight).toHaveBeenCalledTimes(1);
    expect(retries.dispatch).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });
});


it("keeps fresh H.264 ahead of explicit HEVC recovery and preserves the one-job buffer", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const targets = [1, 100].map(id => ({ id, title: `Source ${id}`, path: `/Films/Source ${id}.mkv`,
    tdarrPath: `/mnt/media/Films/Source ${id}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: id === 100 ? "Transcode error" : null }));
  const client = tdarrClient(targets);
  const operationsRepository = createOperationsRepository(database);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 100, external_run_id: "recovery:one" }]),
    dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository, qualityControlRepository: qualityRepository(1), qualityRetries: retries,
    getMediaItems: () => targets.map(target => ({ id: target.id, title: target.title, path: target.path, source: "radarr", status: "non-av1", codecNormalized: target.id === 100 ? "hevc" : "h264", sizeBytes: 1000 })),
    getStorageCapacity: () => ({ availableBytes: 10000, totalBytes: 100000 }), minimumFreeBytes: 5000,
  });
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1 });
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[0]]);
  expect(retries.dispatch).not.toHaveBeenCalled();
  vi.spyOn(operationsRepository, "listActiveTdarrQueueItems").mockReturnValue([{ tdarrPath: targets[0]!.tdarrPath }] as never);
  await expect(service.run()).resolves.toMatchObject({ active: 1, lastSubmitted: 0 });
  expect(client.queue).toHaveBeenCalledTimes(1);
});

it("hands a requeued second pass off as new work instead of matching its interrupted batch", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const targets = [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
    libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode error" }];
  const client = tdarrClient(targets);
  const operationsRepository = createOperationsRepository(database);
  let handoffKey: string | undefined = undefined;
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => operationsRepository.getUnresolvedConversionTargets().mediaIds.has(1) ? [] : [{ media_id: 1, external_run_id: "pass:1", source_path: targets[0]!.path, sourceTier: "",
    encoderPass: "svt-av1", encoderPassPriority: true, handoffKey }]), dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository, qualityControlRepository: qualityRepository(1), qualityRetries: retries,
    getMediaItems: () => [{ id: 1, title: "Media 1", path: targets[0]!.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1000 }],
    getStorageCapacity: () => ({ availableBytes: 10000, totalBytes: 100000 }), minimumFreeBytes: 5000,
  });
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1 });
  // The first attempt was interrupted; the same selection matches its submitted batch.
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 0, lastError: expect.stringMatching(/heeft al status submitted/) });
  handoffKey = "pass:1@2026-10-26T17:12:14.647Z";
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1, lastError: null });
  expect(client.queue).toHaveBeenCalledTimes(2);
});

it("ranks a larger fresh source ahead of a smaller explicit recovery in the same codec and source tier", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const targets = [1, 100].map(id => ({ id, title: `Source ${id}`, path: `/Films/Source ${id}.mkv`,
    tdarrPath: `/mnt/media/Films/Source ${id}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: id === 100 ? "Transcode error" : null }));
  const client = tdarrClient(targets);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 100, external_run_id: "recovery:small", sourceTier: "WEB-DL" }]),
    dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1), qualityRetries: retries,
    getMediaItems: () => targets.map(t => ({ id: t.id, title: t.title, path: t.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: t.id === 1 ? 20 * 1024 ** 3 : 1024 ** 3 })),
    getStorageCapacity: () => ({ availableBytes: 1024 ** 4, totalBytes: 2 * 1024 ** 4 }),
  });
  await service.run();
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[0]]);
  expect(retries.dispatch).not.toHaveBeenCalled();
});

it.each(["recovery:remux", "quality-remux"])("uses approved source-tier evidence to rank %s against fresh sources", async runId => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const targets = [1, 100].map(id => ({ id, title: `Source ${id}`, path: `/Films/Source ${id}.mkv`,
    tdarrPath: `/mnt/media/Films/Source ${id}.mkv`, libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: id === 100 ? "Transcode error" : null }));
  const client = tdarrClient(targets);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 100, external_run_id: runId, sourceTier: "REMUX" }]),
    dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(1), qualityRetries: retries,
    getMediaItems: () => targets.map(t => ({ id: t.id, title: t.title, path: t.path, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 1024 ** 3 })),
    getStorageCapacity: () => ({ availableBytes: 1024 ** 4, totalBytes: 2 * 1024 ** 4 }),
  });
  await service.run();
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[1]]);
  expect(retries.dispatch).toHaveBeenCalledExactlyOnceWith(runId);
});

it("keeps the two highest-yield sources ahead of another collection while both collection slots are available", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const targets = [1, 2, 3].map(id => ({ id, title: `Episode ${id}`, path: `/Series/${id < 3 ? "High" : "Low"}/Episode ${id}.mkv`,
    tdarrPath: `/mnt/media/Series/Episode ${id}.mkv`, libraryId: "series", libraryName: "Series", indexed: true, tdarrDecision: null }));
  const client = tdarrClient(targets);
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 2, maxActive: 2, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(3),
    getMediaItems: () => targets.map(t => ({ id: t.id, title: t.title, path: t.path, source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: [20, 5, 1][t.id - 1]! * 1024 ** 3 })),
    getStorageCapacity: () => ({ availableBytes: 1024 ** 4, totalBytes: 2 * 1024 ** 4 }),
  });
  await service.run();
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[0], targets[1]]);
});

it("admits higher-potential fresh H.264 work ahead of a lower-priority HEVC retry", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const target: TdarrQueueTarget = { id: 100, title: "Batman retry", path: "/Films/Batman.mkv",
    tdarrPath: "/mnt/media/Films/Batman.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Transcode error" };
  const freshTarget: TdarrQueueTarget = { id: 1, title: "Fresh 0", path: "/Films/Fresh 0.mkv", tdarrPath: "/mnt/media/Films/Fresh 0.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
  const client = tdarrClient([freshTarget, target]);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 100, external_run_id: "batman-failed" }]),
    dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository: createOperationsRepository(database), qualityControlRepository: qualityRepository(20), qualityRetries: retries,
    getMediaItems: () => [
      ...Array.from({ length: 20 }, (_, index) => ({ id: index + 1, title: `Fresh ${index}`, path: `/Films/Fresh ${index}.mkv`, source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: 10000 })),
      { id: 100, title: target.title, path: target.path, source: "radarr", status: "non-av1", codecNormalized: "hevc", sizeBytes: 1000 },
    ],
    getStorageCapacity: () => ({ availableBytes: 100000, totalBytes: 1000000 }),
  });
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 1 });
  expect(client.preflight).toHaveBeenCalledExactlyOnceWith([{ id: 1, title: freshTarget.title, path: freshTarget.path }]);
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([freshTarget]);
  expect(retries.dispatch).not.toHaveBeenCalled();
});


it("shares the collection limit while higher-potential fresh candidates can displace retries", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const operationsRepository = createOperationsRepository(database);
  operationsRepository.saveTdarrAutomationSettings({ enabled: true, batchSize: 2, maxActive: 2,
    perCollectionLimit: 1, maintenanceStart: null, maintenanceEnd: null }, new Date().toISOString());
  const targets = [1, 2, 3].map(id => ({ id, title: `Episode ${id}`,
    path: `/Series/${id === 3 ? "Other" : "Same"}/Season 01/Episode ${id}.mkv`,
    tdarrPath: `/mnt/media/Series/Episode ${id}.mkv`, libraryId: "series", libraryName: "Series",
    indexed: true, tdarrDecision: id === 1 ? "Transcode error" : null }));
  const client = tdarrClient(targets);
  const retries = { offerFailedReplacements: () => 0, candidates: vi.fn(() => [{ media_id: 1, external_run_id: "retry-one" }]),
    dispatch: vi.fn(() => true), delivery: vi.fn() } as unknown as NonNullable<Parameters<typeof createTdarrAutomationService>[0]["qualityRetries"]>;
  const service = createTdarrAutomationService({ enabled: true, intervalMs: 60000, batchSize: 2, maxActive: 2, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository, qualityControlRepository: qualityRepository(3), qualityRetries: retries,
    getMediaItems: () => targets.map(target => ({ ...target, source: "sonarr", status: "non-av1", codecNormalized: "h264", sizeBytes: target.id === 1 ? 1000 : 10000 })),
    getStorageCapacity: () => ({ availableBytes: 100000, totalBytes: 1000000 }),
  });
  await expect(service.run()).resolves.toMatchObject({ lastSubmitted: 2 });
  expect(client.queue).toHaveBeenCalledExactlyOnceWith([targets[1], targets[2]]);
  expect(retries.dispatch).not.toHaveBeenCalled();
});

it("returns the retry admission snapshot without refreshing persisted metrics", () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const operationsRepository = createOperationsRepository(database);
  const getSettings = vi.spyOn(operationsRepository, "getTdarrAutomationSettings");
  const getMetrics = vi.spyOn(operationsRepository, "getTdarrAutomationMetrics");
  const service = createTdarrAutomationService({
    enabled: true,
    intervalMs: 60000,
    batchSize: 1,
    maxActive: 1,
    client: tdarrClient([]),
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository,
    qualityControlRepository: qualityRepository(0),
    getMediaItems: () => [],
  });
  getSettings.mockClear();
  getMetrics.mockClear();

  expect(service.getAdmissionState())
    .toEqual({ enabled: true, maintenanceActive: true });
  expect(getSettings).not.toHaveBeenCalled();
  expect(getMetrics).not.toHaveBeenCalled();
});

it("returns cached automation state without querying settings or heavy ledger metrics", () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const operationsRepository = createOperationsRepository(database);
  const getSettings = vi.spyOn(operationsRepository, "getTdarrAutomationSettings");
  const getMetrics = vi.spyOn(operationsRepository, "getTdarrAutomationMetrics");
  const service = createTdarrAutomationService({
    enabled: false,
    intervalMs: 60000,
    batchSize: 1,
    maxActive: 1,
    client: tdarrClient([]),
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository,
    qualityControlRepository: qualityRepository(0),
    getMediaItems: () => [],
    getForecast: () => ({
      averageEncodeSeconds: 3_600, completed24h: 2, retained: 3, completed: 4,
      verifiedConversions: 5, sourceBytes: 1_000, outputBytes: 400, savedBytes: 600, savingPercent: 60,
    }),
  } as Parameters<typeof createTdarrAutomationService>[0]);
  getSettings.mockClear();
  getMetrics.mockClear();

  expect(service.getState().forecast).toMatchObject({ verifiedConversions: 5, savedBytes: 600, savingPercent: 60, estimatedDrainSeconds: null, estimatedDrainReason: "queue-cohort-unknown" });
  expect(getSettings).not.toHaveBeenCalled();
  expect(getMetrics).not.toHaveBeenCalled();
});

it("keeps a disabled automation tick independent from forecast metrics", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const operationsRepository = createOperationsRepository(database);
  vi.spyOn(operationsRepository, "getTdarrAutomationMetrics").mockImplementation(() => {
    throw new Error("expensive forecast metrics must not run while automation is disabled");
  });
  const getWorkspace = vi.fn(() => qualityRepository(0).getWorkspace());
  const getMediaItems = vi.fn(() => []);
  const service = createTdarrAutomationService({
    enabled: false,
    intervalMs: 60000,
    batchSize: 1,
    maxActive: 1,
    client: tdarrClient([]),
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository,
    qualityControlRepository: qualityRepository(0),
    getQualityWorkspace: getWorkspace,
    getMediaItems,
  });

  await expect(service.run()).resolves.toMatchObject({ status: "disabled", enabled: false });
  expect(getWorkspace).not.toHaveBeenCalled();
  expect(getMediaItems).not.toHaveBeenCalled();
});

it("stops a no-worker tick before projecting workspace candidates or heavy metrics", async () => {
  const database = createDatabaseConnection(":memory:"); runMigrations(database); cleanup.push(() => database.close());
  const operationsRepository = createOperationsRepository(database);
  const getMetrics = vi.spyOn(operationsRepository, "getTdarrAutomationMetrics");
  const getWorkspace = vi.fn(() => qualityRepository(2).getWorkspace());
  const getMediaItems = vi.fn(() => []);
  const client = tdarrClient([]);
  vi.mocked(client.checkConnection).mockResolvedValueOnce({
    configured: true, reachable: true, status: "good", version: "2.89.01", checkedAt: "2026-09-21T00:00:00.000Z",
    libraries: [], nodes: [{ id: "gpu", name: "RTX", paused: true, workers: 0, activeWorkers: 0, gpuWorkers: 0, cpuWorkers: 0, healthCheckWorkers: 0 }],
    qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2, missingLibraries: [], error: null }, error: null,
  });
  const service = createTdarrAutomationService({
    enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client,
    queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []) },
    operationsRepository, qualityControlRepository: qualityRepository(2), getQualityWorkspace: getWorkspace, getMediaItems,
    getStorageCapacity: () => ({ availableBytes: 1_000_000, totalBytes: 2_000_000 }),
  });
  getMetrics.mockClear();

  // Every node paused: the refusal carries the "paused" code, so the pause stays the one alert.
  await expect(service.run()).resolves.toMatchObject({ status: "attention", lastError: expect.stringMatching(/geen actieve verwerkingsworker/i), lastErrorCode: "paused" });
  expect(getWorkspace).not.toHaveBeenCalled();
  expect(getMediaItems).not.toHaveBeenCalled();
  expect(getMetrics).not.toHaveBeenCalled();
});

describe("processing window", () => {
  it("reads the window in Brussels time, also when the container clock runs in UTC", () => {
    const previous = process.env.TZ;
    process.env.TZ = "UTC";
    try {
      const window = { maintenanceStart: "01:00", maintenanceEnd: "07:00" };
      // 00:30 UTC in winter is 01:30 in Brussels: inside the window.
      expect(inMaintenanceWindow(window, new Date("2026-12-24T00:30:00Z"))).toBe(true);
      // 06:30 UTC is 07:30 in Brussels: already closed.
      expect(inMaintenanceWindow(window, new Date("2026-12-24T06:30:00Z"))).toBe(false);
      // Summer time: 23:30 UTC on 30 June is 01:30 on 1 July in Brussels.
      expect(inMaintenanceWindow(window, new Date("2026-06-30T23:30:00Z"))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
    }
  });
});
