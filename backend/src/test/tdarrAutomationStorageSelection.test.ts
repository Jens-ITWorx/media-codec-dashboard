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

  type Capacity = ReturnType<NonNullable<Parameters<typeof createTdarrAutomationService>[0]["getStorageCapacity"]>>;
  const NOW = "2026-09-16T18:00:00.000Z";
  function oneCandidate(getStorageCapacity: () => Capacity, options: { sizeBytes?: number; queueService?: Partial<TdarrQueueService> } = {}) {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    for (const id of [1, 2]) database.prepare(`
      INSERT INTO media_items (id, source, instance_id, media_type, title, codec_raw, codec_normalized, status, path, external_media_id, updated_at)
      VALUES (?, 'radarr', 'default', 'movie', ?, 'h264', 'h264', 'non-av1', ?, ?, ?)
    `).run(id, `Media ${id}`, `/Films/Media ${id}.mkv`, String(id), NOW);
    const target: TdarrQueueTarget = { id: 1, title: "Media 1", path: "/Films/Media 1.mkv", tdarrPath: "/mnt/media/Films/Media 1.mkv",
      libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };
    const client = clientFor([target]);
    const operationsRepository = createOperationsRepository(database);
    const service = createTdarrAutomationService({
      enabled: true, intervalMs: 60_000, batchSize: 1, maxActive: 1, client, operationsRepository,
      queueService: { recordSubmission: vi.fn(), refreshActive: vi.fn(), list: vi.fn(() => []), ...options.queueService } as unknown as TdarrQueueService,
      qualityControlRepository: qualityRepository(),
      getMediaItems: () => [{ id: 1, title: "Media 1", path: "/Films/Media 1.mkv", source: "radarr", status: "non-av1", codecNormalized: "h264", sizeBytes: options.sizeBytes ?? 100 }],
      minimumFreeBytes: 100, getStorageCapacity, now: () => NOW, createBatchId: () => "00000000-0000-4000-8000-000000000091",
    });
    /** A finished handoff of the other title, `minutesAgo` before now. */
    const finished = (id: string, status: "failed" | "completed", minutesAgo: number, reasonCode: string | null = null) => {
      const at = new Date(Date.parse(NOW) - minutesAgo * 60_000).toISOString();
      database.prepare("INSERT INTO conversion_batches (batch_id, selection_hash, idempotency_key, media_ids_json, status, created_at, updated_at) VALUES (?, ?, ?, '[2]', 'submitted', ?, ?)").run(id, id, id, at, at);
      database.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name,
        status, terminal_outcome, submitted_at, last_checked_at, failure_reason_code) VALUES (?, 2, ?, '/Films/Media 2.mkv', '/mnt/media/Films/Media 2.mkv', 'movies', 'Movies', ?, ?, ?, ?, ?)`)
        .run(id, `tdarr:${id}:2`, status, status, at, at, reasonCode);
    };
    return { client, database, finished, service };
  }

  it("pauses on a full pool and says so, however much the whole array has free", async () => {
    const blocker = "De ssd-pool is vol: een origineel dat daarop staat kan niet worden vervangen. Maak daar ruimte vrij.";
    const { client, service } = oneCandidate(() => ({ availableBytes: 100_000, totalBytes: 200_000, blocker }));

    expect(await service.run()).toMatchObject({ status: "attention", lastSubmitted: 0, lastErrorCode: "storage",
      lastError: `Automatische overdracht gepauzeerd: ${blocker}`, storage: { safe: false, blocker } });
    expect(client.checkConnection).not.toHaveBeenCalled();
    expect(client.queue).not.toHaveBeenCalled();
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 100 }])).toBe(`Handmatige overdracht geweigerd: ${blocker}`);
    await expect(service.startConservatively!()).resolves.toMatchObject({ lastErrorCode: "storage" });
  });

  it("explains that most of the free space lies below the floor of the disks", async () => {
    const GiB = 1024 ** 3;
    const { service } = oneCandidate(() => ({ availableBytes: 0, totalBytes: 40_000 * GiB, filesystemFreeBytes: 200 * GiB }));
    const state = await service.run();
    expect(state).toMatchObject({ lastErrorCode: "storage", storage: { availableBytes: 0, filesystemFreeBytes: 200 * GiB, safe: false } });
    expect(state.lastError).toContain("0 GiB bruikbaar (200 GiB vrij, maar grotendeels onder de ondergrens van de schijven)");
  });

  it("does not offer a file that no single disk can take", async () => {
    let largestFileBytes = 99;
    const { client, service } = oneCandidate(() => ({ availableBytes: 100_000, totalBytes: 200_000, largestFileBytes }));
    const state = await service.run();
    expect(state).toMatchObject({ lastSubmitted: 0, lastErrorCode: "storage", storage: { safe: false } });
    expect(state.lastError).toContain("geen enkele schijf");
    expect(client.queue).not.toHaveBeenCalled();
    expect(await service.manualAdmissionBlocker!([{ id: 1, sizeBytes: 100 }])).toContain("geen enkele schijf");
    largestFileBytes = 100;
    expect(await service.run()).toMatchObject({ lastSubmitted: 1, lastErrorCode: null, storage: { safe: true, blocker: null } });
  });

  it("holds new work for an hour after a replacement ran out of space, unless a later conversion succeeded", async () => {
    const capacity = () => ({ availableBytes: 100_000, totalBytes: 200_000 });
    const held = oneCandidate(capacity);
    held.finished("b1", "failed", 59, "storage-full");
    const state = await held.service.run();
    expect(state).toMatchObject({ lastSubmitted: 0, lastErrorCode: "storage", storage: { safe: false } });
    expect(state.lastError).toContain("vorige vervanging");
    expect(state.storage.blocker).toContain("vorige vervanging");
    held.finished("b2", "completed", 10);
    expect(await held.service.run()).toMatchObject({ lastSubmitted: 1 });

    const expired = oneCandidate(capacity);
    expired.finished("b1", "failed", 61, "storage-full");
    expired.finished("b3", "failed", 5, "encoder");
    expect(await expired.service.run()).toMatchObject({ lastSubmitted: 1 });
  });

  it("looks up why the last job failed before it offers the next one", async () => {
    const context = oneCandidate(() => ({ availableBytes: 100_000, totalBytes: 200_000 }), { queueService: {
      enrichFailureCauses: vi.fn(async () => {
        context.database.prepare("UPDATE tdarr_queue_items SET failure_reason_code = 'storage-full', failure_checked_at = ? WHERE status = 'failed'").run(NOW);
        return { checked: 1, found: 1 };
      }),
    } });
    context.finished("b1", "failed", 1);
    expect(await context.service.run()).toMatchObject({ lastSubmitted: 0, lastErrorCode: "storage" });
    expect(context.client.queue).not.toHaveBeenCalled();
  });

  it("still offers work when the reason of the last failure cannot be read", async () => {
    const enrichFailureCauses = vi.fn(async () => { throw new Error("Tdarr te traag"); });
    const context = oneCandidate(() => ({ availableBytes: 100_000, totalBytes: 200_000 }), { queueService: { enrichFailureCauses } });
    context.finished("b1", "failed", 1);
    expect(await context.service.run()).toMatchObject({ lastSubmitted: 1 });
    expect(enrichFailureCauses).toHaveBeenCalledTimes(1);
  });
});
