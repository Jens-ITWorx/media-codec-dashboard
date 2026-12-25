import { describe, expect, it, vi } from "vitest";

import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import type { createOperationsRepository, TdarrQueueItem } from "../repositories/operationsRepository";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";
import { createTdarrQueueService } from "../services/tdarrQueueService";

describe("Tdarr queue reconciliation", () => {
  it("does not present a failed status check as fresh Tdarr progress", async () => {
    const item = {
      id: 8, batchId: "batch", mediaId: 8, externalRunId: "tdarr:batch:8", title: "Source",
      sourcePath: "/movies/source.mkv", tdarrPath: "/mnt/media/movies/source.mkv",
      tdarrLibraryId: "movies", tdarrLibraryName: "Movies", status: "processing" as const,
      sourceSizeBytes: 1_000, sourceCodec: "h265",
      terminalOutcome: null, tdarrStatus: "Processing", submittedAt: "2026-08-27T10:00:00.000Z",
      lastCheckedAt: "2026-08-27T10:05:00.000Z", error: null,
    };
    const updateTdarrQueueItem = vi.fn();
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => [item]), updateTdarrQueueItem } as unknown as ReturnType<typeof createOperationsRepository>;
    const client = { getFileStatus: vi.fn(async () => { throw new Error("Tdarr offline"); }) } as unknown as TdarrClient;
    const qualityControlRepository = { recordTranscodeResult: vi.fn() } as unknown as QualityControlRepository;

    await createTdarrQueueService({ client, operationsRepository, qualityControlRepository }).refreshActive();

    expect(updateTdarrQueueItem).toHaveBeenCalledWith(expect.objectContaining({
      checkedAt: item.lastCheckedAt,
      error: "Tdarr offline",
    }));
  });

  it("joins an overlapping refresh instead of checking the same rows twice, so a late failure cannot roll back a finished item", async () => {
    const item = {
      id: 9, batchId: "batch", mediaId: 9, externalRunId: "tdarr:batch:9", title: "Source",
      sourcePath: "/movies/source.mkv", tdarrPath: "/mnt/media/movies/source.mkv",
      tdarrLibraryId: "movies", tdarrLibraryName: "Movies", status: "processing" as const,
      sourceSizeBytes: 1_000, sourceCodec: "h265",
      terminalOutcome: null, tdarrStatus: "Processing", submittedAt: "2026-08-27T10:00:00.000Z",
      lastCheckedAt: "2026-08-27T10:05:00.000Z", error: null,
    };
    const updateTdarrQueueItem = vi.fn();
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => [item]), updateTdarrQueueItem } as unknown as ReturnType<typeof createOperationsRepository>;
    let finish!: () => void;
    const getFileStatus = vi.fn(() => new Promise(resolve => { finish = () => resolve({ status: "completed", detail: "Transcode success" }); }));
    const client = { getFileStatus } as unknown as TdarrClient;
    const qualityControlRepository = { recordTranscodeResult: vi.fn() } as unknown as QualityControlRepository;
    const service = createTdarrQueueService({ client, operationsRepository, qualityControlRepository });
    const first = service.refreshActive();
    const second = service.refreshActive();
    await vi.waitFor(() => expect(getFileStatus).toHaveBeenCalled());
    finish();
    expect(await second).toEqual(await first);
    expect(getFileStatus).toHaveBeenCalledOnce();
    expect(updateTdarrQueueItem).toHaveBeenCalledOnce();
    expect(updateTdarrQueueItem).toHaveBeenCalledWith(expect.objectContaining({ status: "completed", terminalOutcome: "completed" }));
  });

  it("settles stale run records after every refresh, also when nothing is active", async () => {
    const settleStaleRuns = vi.fn(() => ({ superseded: 0, unconfirmed: 0 }));
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => []) } as unknown as ReturnType<typeof createOperationsRepository>;
    const qualityControlRepository = { settleStaleRuns } as unknown as QualityControlRepository;
    await createTdarrQueueService({ client: {} as TdarrClient, operationsRepository, qualityControlRepository }).refreshActive();
    expect(settleStaleRuns).toHaveBeenCalledOnce();
  });

  it("reports settled runs so the statistics can refresh, and stays quiet when nothing changed", async () => {
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => []) } as unknown as ReturnType<typeof createOperationsRepository>;
    const onRunsSettled = vi.fn();
    const settleStaleRuns = vi.fn().mockReturnValueOnce({ superseded: 0, unconfirmed: 2 }).mockReturnValueOnce({ superseded: 0, unconfirmed: 0 });
    const service = createTdarrQueueService({ client: {} as TdarrClient, operationsRepository,
      qualityControlRepository: { settleStaleRuns } as unknown as QualityControlRepository, onRunsSettled });
    await service.refreshActive();
    await service.refreshActive();
    expect(onRunsSettled).toHaveBeenCalledOnce();
  });

  it("copies exact preservation evidence into the dashboard-managed run", async () => {
    const item: TdarrQueueItem = {
      id: 7,
      batchId: "batch-42",
      mediaId: 42,
      externalRunId: "tdarr:batch-42:42",
      title: "Source",
      sourcePath: "/movies/source.mkv",
      tdarrPath: "/mnt/media/movies/source.mkv",
      tdarrLibraryId: "movies",
      tdarrLibraryName: "Movies",
      sourceSizeBytes: 2_000,
      sourceCodec: "h265",
      status: "processing",
      terminalOutcome: null,
      tdarrStatus: null,
      submittedAt: "2026-08-27T10:00:00.000Z",
      lastCheckedAt: null,
      error: null,
    };
    const evidence = {
      provenance: "tdarr-flow" as const,
      quality: "exact" as const,
      tdarrJobId: "job-42",
      metric: "vmaf" as const,
      threshold: 97,
      maximumSourcePercent: 85,
      observations: [{ cq: 33, score: 98, predictedSourcePercent: 174 }],
    };
    const updateTdarrQueueItem = vi.fn();
    const operationsRepository = {
      listActiveTdarrQueueItems: vi.fn(() => [item]),
      updateTdarrQueueItem,
    } as unknown as ReturnType<typeof createOperationsRepository>;
    const recordTranscodeResult = vi.fn();
    const qualityControlRepository = {
      getRecentPreservation: vi.fn(() => ({
        reason: "quality-size-tradeoff" as const,
        detail: "CQ 33 haalde VMAF 98 maar voorspelde 174% van de bronvideo.",
        evidence,
        error: "Bewust behouden: geen kandidaat voldeed aan kwaliteit én ruimtewinst.",
        updatedAt: "2026-08-27T10:05:00.000Z",
      })),
      recordTranscodeResult,
    } as unknown as QualityControlRepository;
    const client = {
      getFileStatus: vi.fn(async () => ({
        status: "failed" as const,
        detail: "Not required",
        codec: "hevc",
        preservationReason: "legacy-unspecified" as const,
      })),
    } as unknown as TdarrClient;

    const result = await createTdarrQueueService({ client, operationsRepository, qualityControlRepository }).refreshActive();

    expect(result).toEqual({ checked: 1, failed: 0 });
    expect(updateTdarrQueueItem).toHaveBeenCalledWith(expect.objectContaining({ terminalOutcome: "retained" }));
    expect(recordTranscodeResult).toHaveBeenCalledWith(expect.objectContaining({
      externalRunId: item.externalRunId,
      preservationReason: "quality-size-tradeoff",
      preservationEvidence: evidence,
      completedAt: expect.any(String),
    }));
  });

  it.each(["queued", "processing", "completed", "failed"] as const)("records an end time only for terminal %s observations", async (status) => {
    const item = {
      id: 9, mediaId: 9, externalRunId: "tdarr:batch:9", sourcePath: "/movies/source.mkv",
      tdarrPath: "/mnt/media/movies/source.mkv", sourceSizeBytes: null, sourceCodec: null,
      submittedAt: "2026-08-27T10:00:00.000Z",
    } as TdarrQueueItem;
    const recordTranscodeResult = vi.fn();
    const updateTdarrQueueItem = vi.fn();
    const client = { getFileStatus: vi.fn(async () => ({ status, detail: status })) } as unknown as TdarrClient;
    const operationsRepository = { listActiveTdarrQueueItems: () => [item], updateTdarrQueueItem } as unknown as ReturnType<typeof createOperationsRepository>;
    const qualityControlRepository = { recordTranscodeResult } as unknown as QualityControlRepository;

    await createTdarrQueueService({ client, operationsRepository, qualityControlRepository }).refreshActive();

    const checkedAt = updateTdarrQueueItem.mock.calls[0][0].checkedAt;
    expect(recordTranscodeResult).toHaveBeenCalledWith(expect.objectContaining({
      state: status,
      completedAt: status === "completed" || status === "failed" ? checkedAt : null,
    }));
  });

  it("uses only queued or processing as proof after an ambiguous handoff", async () => {
    const queued: TdarrQueueTarget = {
      id: 1, title: "Queued", path: "/movies/queued.mkv", tdarrPath: "/mnt/media/queued.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null,
    };
    const oldTerminal: TdarrQueueTarget = {
      id: 2, title: "Old terminal", path: "/movies/old.mkv", tdarrPath: "/mnt/media/old.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: "Success",
    };
    const client = {
      getFileStatus: vi.fn(async (path: string) => path.includes("queued")
        ? { status: "queued" as const, detail: "Queued" }
        : { status: "completed" as const, detail: "Success" }),
    } as unknown as TdarrClient;
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => []) } as unknown as ReturnType<typeof createOperationsRepository>;
    const qualityControlRepository = {} as QualityControlRepository;

    const service = createTdarrQueueService({ client, operationsRepository, qualityControlRepository });
    const probe = await service.probeDelivery!([queued, oldTerminal]);

    expect(probe.confirmed).toEqual([queued]);
    expect(probe.unresolved).toEqual([expect.objectContaining({ target: oldTerminal, status: "completed" })]);
  });

  it("classifies stale and unknown active work as operator action required", () => {
    const active = [{
      id: 1, batchId: "batch", mediaId: 1, externalRunId: "tdarr:batch:1", title: "Unknown",
      sourcePath: "/movies/source.mkv", tdarrPath: "/mnt/media/source.mkv", tdarrLibraryId: "movies",
      tdarrLibraryName: "Movies", status: "unknown" as const, terminalOutcome: null, tdarrStatus: null,
      submittedAt: "2026-08-27T10:00:00.000Z", lastCheckedAt: "2026-08-27T10:00:00.000Z", error: null,
    }];
    const operationsRepository = { listActiveTdarrQueueItems: vi.fn(() => active) } as unknown as ReturnType<typeof createOperationsRepository>;
    const client = {} as TdarrClient;
    const qualityControlRepository = {} as QualityControlRepository;
    const service = createTdarrQueueService({
      client, operationsRepository, qualityControlRepository,
      now: () => "2026-08-27T10:30:00.000Z",
      staleAfterMs: 20 * 60_000,
    });

    expect(service.getReconciliationState!()).toMatchObject({
      status: "action-required",
      active: 1,
      stale: 1,
      unknown: 1,
      oldestActiveAt: "2026-08-27T10:00:00.000Z",
    });
  });

  it("persists the original source generation when rebuilding queue tracking", () => {
    const target: TdarrQueueTarget = {
      id: 3, title: "Source", path: "/movies/source.mkv", tdarrPath: "/mnt/media/source.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null,
    };
    const saveTdarrQueueItems = vi.fn();
    const operationsRepository = { saveTdarrQueueItems, listActiveTdarrQueueItems: vi.fn(() => []) } as unknown as ReturnType<typeof createOperationsRepository>;
    const recordTranscodeResult = vi.fn();
    const qualityControlRepository = { recordTranscodeResult } as unknown as QualityControlRepository;
    const service = createTdarrQueueService({ client: {} as TdarrClient, operationsRepository, qualityControlRepository });

    service.recordSubmission(
      "batch",
      [target],
      new Map([[3, 1234]]),
      new Map([[3, "hevc"]]),
      new Map([[3, "2026-08-27T09:59:00.000Z"]]),
      "2026-08-27T10:00:00.000Z",
    );

    expect(recordTranscodeResult).toHaveBeenCalledWith(expect.objectContaining({
      sourceSizeBytes: 1234,
      sourceImportedAt: "2026-08-27T09:59:00.000Z",
      startedAt: "2026-08-27T10:00:00.000Z",
    }));
  });
  it("persists source metadata and restores active tracking without queueing Tdarr again", () => {
    const target = {
      id: 42,
      title: "Source",
      path: "/movies/source.mkv",
      tdarrPath: "/mnt/media/movies/source.mkv",
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: null,
    };
    const active: TdarrQueueItem = {
      id: 42,
      batchId: "batch-42",
      mediaId: 42,
      externalRunId: "tdarr:batch-42:42",
      title: "Source",
      sourcePath: target.path,
      tdarrPath: target.tdarrPath,
      tdarrLibraryId: target.libraryId,
      tdarrLibraryName: target.libraryName,
      sourceSizeBytes: 12_345,
      sourceCodec: "hevc",
      status: "processing",
      terminalOutcome: null,
      tdarrStatus: "Processing",
      submittedAt: "2026-09-11T10:00:00.000Z",
      lastCheckedAt: null,
      error: null,
    };
    const saveTdarrQueueItems = vi.fn();
    const operationsRepository = {
      saveTdarrQueueItems,
      listActiveTdarrQueueItems: vi.fn(() => [active]),
    } as unknown as ReturnType<typeof createOperationsRepository>;
    const recordTranscodeResult = vi.fn();
    const getTranscodeRunState = vi.fn(() => null);
    const qualityControlRepository = { recordTranscodeResult, getTranscodeRunState } as unknown as QualityControlRepository;
    const client = { queue: vi.fn(), getFileStatus: vi.fn() } as unknown as TdarrClient;
    const service = createTdarrQueueService({ client, operationsRepository, qualityControlRepository });

    service.recordSubmission(
      active.batchId,
      [target],
      new Map([[target.id, active.sourceSizeBytes]]),
      new Map([[target.id, active.sourceCodec]]),
    );

    expect(saveTdarrQueueItems).toHaveBeenCalledWith([expect.objectContaining({
      mediaId: target.id,
      sourceSizeBytes: active.sourceSizeBytes,
      sourceCodec: active.sourceCodec,
    })]);

    recordTranscodeResult.mockClear();
    expect(service.recoverTracking?.()).toEqual({ recovered: 1 });
    expect(getTranscodeRunState).toHaveBeenCalledWith(active.externalRunId);
    expect(client.queue).not.toHaveBeenCalled();
    expect(client.getFileStatus).not.toHaveBeenCalled();
    expect(recordTranscodeResult).toHaveBeenCalledWith(expect.objectContaining({
      externalRunId: active.externalRunId,
      state: "processing",
      sourceSizeBytes: active.sourceSizeBytes,
      sourceCodec: active.sourceCodec,
      startedAt: active.submittedAt,
    }));

    expect(service.recoverTracking?.()).toEqual({ recovered: 1 });
    expect(recordTranscodeResult).toHaveBeenLastCalledWith(expect.objectContaining({
      externalRunId: active.externalRunId,
      sourceSizeBytes: active.sourceSizeBytes,
      sourceCodec: active.sourceCodec,
    }));
  });

  it.each(["completed", "failed"] as const)("does not regress an existing terminal %s run during restart recovery", (terminalState) => {
    const active = {
      id: 77,
      batchId: "batch-77",
      mediaId: 77,
      externalRunId: "tdarr:batch-77:77",
      title: "Finished elsewhere",
      sourcePath: "/movies/finished.mkv",
      tdarrPath: "/mnt/media/movies/finished.mkv",
      tdarrLibraryId: "movies",
      tdarrLibraryName: "Movies",
      sourceSizeBytes: 99_000,
      sourceCodec: "hevc",
      status: "processing",
      terminalOutcome: null,
      tdarrStatus: "Processing",
      submittedAt: "2026-09-11T10:00:00.000Z",
      lastCheckedAt: null,
      error: null,
    } satisfies TdarrQueueItem;
    const operationsRepository = {
      listActiveTdarrQueueItems: vi.fn(() => [active]),
    } as unknown as ReturnType<typeof createOperationsRepository>;
    const recordTranscodeResult = vi.fn();
    const getTranscodeRunState = vi.fn(() => terminalState);
    const qualityControlRepository = { recordTranscodeResult, getTranscodeRunState } as unknown as QualityControlRepository;
    const client = { queue: vi.fn(), getFileStatus: vi.fn() } as unknown as TdarrClient;
    const service = createTdarrQueueService({ client, operationsRepository, qualityControlRepository });

    expect(service.recoverTracking?.()).toEqual({ recovered: 0 });
    expect(getTranscodeRunState).toHaveBeenCalledWith(active.externalRunId);
    expect(recordTranscodeResult).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
  });
});
