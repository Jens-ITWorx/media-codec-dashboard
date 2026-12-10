import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import type { TdarrClient, TdarrQueueTarget } from "../integrations/tdarrClient";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createOperationsRouter, type OperationsRouteDeps } from "../routes/operations";
import type { TdarrQueueService } from "../services/tdarrQueueService";

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()?.();
});

function appFor(deps: OperationsRouteDeps) {
  const app = express();
  app.use(express.json());
  app.use("/api/operations", createOperationsRouter(deps));
  return app;
}

function baseDeps(
  repository: ReturnType<typeof createOperationsRepository>,
  client: TdarrClient,
  queueService: TdarrQueueService,
  getMediaItems: OperationsRouteDeps["getMediaItems"],
): OperationsRouteDeps {
  return {
    repository,
    backupService: {
      list: () => [],
      create: vi.fn(async () => ({ name: "backup.db", createdAt: "2026-09-11T00:00:00.000Z", sizeBytes: 1, valid: true, schemaVersion: "027" })),
      resolve: () => null,
      scheduleRestore: vi.fn(),
    },
    queueManualSync: () => true,
    syncRunning: () => false,
    securityPosture: {
      accessTokenConfigured: true,
      webhookSecretConfigured: true,
      publicBaseUrlConfigured: true,
      tlsConfigured: false,
      reverseProxyConfigured: false,
    },
    tdarr: { client, queueService },
    getMediaItems,
    getConversionEligibility: () => ({ eligible: true, reason: "Approved", state: "ready-to-encode" }),
  };
}

const target: TdarrQueueTarget = {
  id: 2,
  title: "H265",
  path: "/Films/H265.mkv",
  tdarrPath: "/mnt/media/Films/H265.mkv",
  libraryId: "movies",
  libraryName: "Movies",
  indexed: true,
  tdarrDecision: null,
};

function client(queue: ReturnType<typeof vi.fn>): TdarrClient {
  return {
    checkConnection: vi.fn(),
    getFileStatus: vi.fn(),
    preflight: vi.fn(async () => [target]),
    queue,
  } as unknown as TdarrClient;
}

describe("manual Tdarr handoff recovery", () => {
  it("recovers a failed Tdarr response only when current queue state proves the exact delivery", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createOperationsRepository(database);
    const queue = vi.fn(async () => { throw new Error("connection closed after write"); });
    const recordSubmission = vi.fn();
    const probeDelivery = vi.fn(async () => ({ confirmed: [target], unresolved: [], failedChecks: 0 }));
    const queueService = {
      list: vi.fn(() => []),
      refreshActive: vi.fn(),
      recordSubmission,
      probeDelivery,
    } as TdarrQueueService;
    const media = {
      id: 2,
      title: "H265",
      path: "/Films/H265.mkv",
      source: "radarr",
      status: "non-av1",
      codecNormalized: "h265",
      sizeBytes: 2_000,
      lastImportedAt: "2026-09-10T23:00:00.000Z",
    };
    const app = appFor(baseDeps(repository, client(queue), queueService, () => [media]));

    const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] });
    const handoff = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });

    expect(preview.status).toBe(200);
    expect(handoff.status).toBe(202);
    expect(handoff.body).toMatchObject({ submitted: 1, integration: "tdarr", recovered: true });
    expect(probeDelivery).toHaveBeenCalledWith([target]);
    expect(recordSubmission).toHaveBeenCalledWith(
      preview.body.batchId,
      [target],
      new Map([[2, 2_000]]),
      new Map([[2, "h265"]]),
      new Map([[2, "2026-09-10T23:00:00.000Z"]]),
      expect.any(String),
    );
    expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("submitted");
  });

  it("keeps unproven delivery indeterminate and does not fabricate tracking", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createOperationsRepository(database);
    const queue = vi.fn(async () => { throw new Error("timeout"); });
    const recordSubmission = vi.fn();
    const queueService = {
      list: vi.fn(() => []),
      refreshActive: vi.fn(),
      recordSubmission,
      probeDelivery: vi.fn(async () => ({
        confirmed: [],
        unresolved: [{ target, status: "scanning", detail: "No current queue evidence" }],
        failedChecks: 0,
      })),
    } as TdarrQueueService;
    const media = {
      id: 2,
      title: "H265",
      path: "/Films/H265.mkv",
      source: "radarr",
      status: "non-av1",
      codecNormalized: "h265",
      sizeBytes: 2_000,
      lastImportedAt: "2026-09-10T23:00:00.000Z",
    };
    const app = appFor(baseDeps(repository, client(queue), queueService, () => [media]));

    const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] });
    const handoff = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });

    expect(handoff.status).toBe(502);
    expect(handoff.body).toMatchObject({ batchId: preview.body.batchId, status: "indeterminate" });
    expect(recordSubmission).not.toHaveBeenCalled();
    expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("indeterminate");
  });

  it("restores tracking from the persisted source generation instead of a later same-path replacement", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    cleanup.push(() => database.close());
    const repository = createOperationsRepository(database);
    const recordSubmission = vi.fn();
    const queueService = {
      list: vi.fn(() => []),
      refreshActive: vi.fn(),
      recordSubmission,
    } as TdarrQueueService;
    let media = {
      id: 2,
      title: "H265",
      path: "/Films/H265.mkv",
      source: "radarr",
      status: "non-av1",
      codecNormalized: "h265",
      sizeBytes: 2_000,
      lastImportedAt: "2026-09-10T23:00:00.000Z",
    };
    const app = appFor(baseDeps(repository, client(vi.fn(async () => undefined)), queueService, () => [media]));

    const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] });
    const batch = repository.findConversionBatch(preview.body.batchId)!;
    repository.claimConversionBatch(batch.batchId, "2026-09-11T00:01:00.000Z", batch.payloadJson!);
    repository.finishConversionBatchAttempt(batch.batchId, "indeterminate", "2026-09-11T00:01:01.000Z", "Test ambiguity");
    media = {
      ...media,
      sizeBytes: 9_000,
      lastImportedAt: "2026-09-11T00:02:00.000Z",
    };

    const reconciled = await request(app)
      .post(`/api/operations/conversion-handoff/${batch.batchId}/reconcile`)
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_DELIVERED" });

    expect(reconciled.status).toBe(200);
    expect(recordSubmission).toHaveBeenCalledWith(
      batch.batchId,
      [target],
      new Map([[2, 2_000]]),
      new Map([[2, "h265"]]),
      new Map([[2, "2026-09-10T23:00:00.000Z"]]),
      expect.any(String),
    );
    expect(recordSubmission.mock.calls[0][2].get(2)).not.toBe(9_000);
  });
});
