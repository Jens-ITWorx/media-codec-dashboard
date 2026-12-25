import { createIntegrationStatusService } from "../services/integrationStatusService";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

import { createOperationsRouter, type OperationsRouteDeps } from "../routes/operations";
import type { ConversionBatch, ConversionBatchStatus } from "../repositories/operationsRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createSessionSecurity } from "../security";
import { createTdarrAutomationService } from "../services/tdarrAutomationService";

function createDeps(overrides: Partial<OperationsRouteDeps> = {}): OperationsRouteDeps {
  return {
    repository: {
      listSyncRuns: () => [], listSnapshots: () => [], getDecision: () => undefined, listDecisions: () => [],
      saveDecision: vi.fn(), removeDecision: vi.fn(), listNotifications: () => [],
      getNotificationRules: () => ({ backlogCountThreshold: null, syncFailureEnabled: true, updatedAt: null }),
      saveNotificationRules: vi.fn(), acknowledgeNotification: vi.fn(), addIntegrationAudit: vi.fn(), listIntegrationAudit: () => [],
      getOrCreateConversionBatch: vi.fn((input) => ({
        ...createConversionBatch(input.status),
        batchId: input.batchId,
        selectionHash: input.selectionHash,
        mediaIdsJson: JSON.stringify(input.mediaIds),
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        idempotencyKey: `conversion-batch:${input.batchId}`,
        payloadJson: input.payloadJson,
      })), findConversionBatchByHash: () => undefined, findConversionBatch: () => undefined,
      claimConversionBatch: () => undefined, finishConversionBatchAttempt: vi.fn(), reconcileConversionBatch: () => undefined,
    },
    backupService: { list: () => [], create: vi.fn(async () => ({ name: "media-codec-dashboard-2026-07-29T20-00-00-000Z.db", createdAt: new Date().toISOString(), sizeBytes: 1, valid: true, schemaVersion: "003_operations.sql" })), resolve: () => null, scheduleRestore: vi.fn() },
    queueManualSync: () => true,
    syncRunning: () => false,
    securityPosture: { accessTokenConfigured: true, webhookSecretConfigured: true, publicBaseUrlConfigured: true, tlsConfigured: true, reverseProxyConfigured: false },
    getMediaItems: () => [],
    getConversionEligibility: () => ({ eligible: true, reason: "Test source approved", state: "ready-to-encode" }),
    restartProcess: vi.fn(),
    ...overrides,
  };
}

const conversionBatchId = "4df00a36-e229-46df-9ec3-e1d78ea8be98";

function createTestSelectionHash(): string {
  return createHash("sha256").update(JSON.stringify([{
    id: 2,
    source: "radarr",
    instanceId: "default",
    externalMediaId: "2",
    path: "/h265.mkv",
    codec: "h265",
    sizeBytes: null,
    lastImportedAt: null,
  }])).digest("hex");
}

function createConversionBatch(status: ConversionBatchStatus = "previewed"): ConversionBatch {
  return {
    batchId: conversionBatchId,
    selectionHash: createTestSelectionHash(),
    mediaIdsJson: "[2]",
    status,
    createdAt: "2026-08-23T10:00:00.000Z",
    updatedAt: "2026-08-23T10:00:00.000Z",
    detail: null,
    idempotencyKey: `conversion-batch:${conversionBatchId}`,
    payloadJson: null,
    attemptCount: status === "previewed" ? 0 : 1,
    lastAttemptAt: status === "previewed" ? null : "2026-08-23T10:01:00.000Z",
  };
}

function createConversionRepository(initialStatus: ConversionBatchStatus = "previewed") {
  const baseRepository = createDeps().repository;
  let batch = createConversionBatch(initialStatus);
  const claimConversionBatch = vi.fn((batchId: string, claimedAt: string, payloadJson: string) => {
    if (batchId !== batch.batchId || (batch.status !== "previewed" && batch.status !== "failed")) return undefined;
    batch = {
      ...batch,
      status: "submitting",
      updatedAt: claimedAt,
      lastAttemptAt: claimedAt,
      attemptCount: batch.attemptCount + 1,
      detail: null,
      payloadJson: batch.payloadJson ?? payloadJson,
    };
    return batch;
  });
  const finishConversionBatchAttempt = vi.fn((
    batchId: string,
    status: "submitted" | "failed" | "indeterminate",
    updatedAt: string,
    detail?: string,
  ) => {
    if (batchId !== batch.batchId || batch.status !== "submitting") throw new Error("Batch is not submitting");
    batch = { ...batch, status, updatedAt, detail: detail ?? null };
  });
  const reconcileConversionBatch = vi.fn((
    batchId: string,
    status: "submitted" | "failed",
    reconciledAt: string,
    detail: string,
  ) => {
    if (batchId !== batch.batchId || batch.status !== "indeterminate") return undefined;
    batch = { ...batch, status, updatedAt: reconciledAt, detail };
    return batch;
  });
  const addIntegrationAudit = vi.fn();

  return {
    repository: {
      ...baseRepository,
      findConversionBatch: (batchId: string) => batchId === batch.batchId ? batch : undefined,
      findConversionBatchByHash: () => batch,
      getOrCreateConversionBatch: () => batch,
      claimConversionBatch,
      finishConversionBatchAttempt,
      reconcileConversionBatch,
      addIntegrationAudit,
    },
    currentBatch: () => batch,
    claimConversionBatch,
    finishConversionBatchAttempt,
    reconcileConversionBatch,
    addIntegrationAudit,
  };
}

function createTestApp(deps: OperationsRouteDeps) {
  const app = express();
  app.use(express.json());
  app.use("/api/operations", createOperationsRouter(deps));
  return app;
}

it("counts only failures without a later safe outcome in the failure alert", async () => {
  const now = new Date().toISOString();
  const failed = (id: number, laterOutcome: unknown) => ({ id, status: "failed", terminalOutcome: "failed", submittedAt: now, lastCheckedAt: now, laterOutcome });
  const appFor = (queue: unknown[]) => createTestApp(createDeps({ tdarr: { client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
    queueService: { list: () => queue, refreshActive: vi.fn(), recordSubmission: vi.fn() } as never } }));
  const mixed = await request(appFor([failed(1, { queueItemId: 5, outcome: "completed", at: now }), failed(2, null), failed(3, { queueItemId: 6, outcome: "retained", at: null })])).get("/api/operations/tdarr");
  expect(mixed.body.alerts).toContainEqual(expect.objectContaining({ id: "queue-failed", title: "1 verwerking mislukt" }));
  const resolved = await request(appFor([failed(1, { queueItemId: 5, outcome: "completed", at: now })])).get("/api/operations/tdarr");
  expect(resolved.body.alerts.map((alert: { id: string }) => alert.id)).not.toContain("queue-failed");
});

it("flags old indexing even when status checks remain fresh, without releasing the slot", async () => {
  const update = vi.fn();
  const item = {id:1,status:"scanning",submittedAt:new Date(Date.now()-31*60_000).toISOString(),lastCheckedAt:new Date().toISOString()};
  const app=createTestApp(createDeps({tdarr:{client:{checkConnection:async()=>({reachable:true,nodes:[]}),getRuntime:async()=>({nodes:[]})} as never,queueService:{list:()=>[item],refreshActive:vi.fn(),recordSubmission:vi.fn(),update} as never}}));
  const response=await request(app).get("/api/operations/tdarr");
  expect(response.status).toBe(200);
  expect(response.body.alerts).toContainEqual(expect.objectContaining({id:"indexing-stalled",severity:"warning"}));
  expect(response.body.queue[0].status).toBe("scanning");
  expect(update).not.toHaveBeenCalled();
});

describe("operations routes", () => {
  it("returns a fresh global pause snapshot and fails closed when Tdarr cannot provide one", async () => {
    const getGlobalPause = vi.fn(async () => ({ paused: false, reason: null }));
    const app = createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }), getGlobalPause,
    } as never, queueService: { list: () => [] } as never } }));
    const response = await request(app).get("/api/operations/tdarr").expect(200);
    expect(response.body.globalPause).toMatchObject({ paused: false, reason: null, stale: false, error: null });
    expect(Date.parse(response.body.globalPause.checkedAt)).toBeGreaterThan(0);

    const unavailable = await request(createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }),
    } as never, queueService: { list: () => [] } as never } }))).get("/api/operations/tdarr").expect(200);
    expect(unavailable.body.globalPause).toMatchObject({ paused: null, stale: false });
    expect(unavailable.body.globalPause.error).toMatch(/niet bevestigen/);
  });

  it("marks failed refreshes stale and does not keep a failed first read green", async () => {
    const getGlobalPause = vi.fn()
      .mockResolvedValueOnce({ paused: true, reason: "manual" })
      .mockRejectedValueOnce(new Error("Tdarr unavailable"));
    const app = createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }), getGlobalPause,
    } as never, queueService: { list: () => [] } as never } }));
    expect((await request(app).get("/api/operations/tdarr").expect(200)).body.globalPause).toMatchObject({ paused: true, reason: "manual", stale: false });
    expect((await request(app).get("/api/operations/tdarr").expect(200)).body.globalPause).toMatchObject({ paused: true, stale: true });

    const failingApp = createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }), getGlobalPause: vi.fn().mockRejectedValue(new Error("Tdarr unavailable")),
    } as never, queueService: { list: () => [] } as never } }));
    expect((await request(failingApp).get("/api/operations/tdarr").expect(200)).body.globalPause).toMatchObject({ paused: null, stale: false });
  });

  it("includes the Unraid array state, read once per request, so Overzicht and Verwerking can show a downed data disk", async () => {
    const appWith = (arrayState?: () => { known: boolean; dataHealthy: boolean; problems: Array<{ slot: number; disk: string; status: string }> }) => createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }),
    } as never, queueService: { list: () => [] } as never, arrayState } }));
    const down = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const read = vi.fn(() => down);
    expect((await request(appWith(read)).get("/api/operations/tdarr").expect(200)).body.arrayState).toEqual(down);
    expect(read).toHaveBeenCalledTimes(1);
    expect((await request(appWith(() => ({ known: true, dataHealthy: true, problems: [] }))).get("/api/operations/tdarr").expect(200)).body.arrayState)
      .toEqual({ known: true, dataHealthy: true, problems: [] });
    expect((await request(appWith(() => ({ known: false, dataHealthy: true, problems: [] }))).get("/api/operations/tdarr").expect(200)).body.arrayState)
      .toEqual({ known: false, dataHealthy: true, problems: [] });
    // Without a reader (tests, other hosts) the field is simply absent.
    expect((await request(appWith()).get("/api/operations/tdarr").expect(200)).body).not.toHaveProperty("arrayState");
  });

  it("shares an in-flight global pause read and bounds slow reads without replacing the in-flight promise", async () => {
    let resolvePause!: (value: { paused: boolean; reason: "manual" | "cache" | null }) => void;
    const getGlobalPause = vi.fn()
      .mockImplementationOnce(() => new Promise<{ paused: boolean; reason: "manual" | "cache" | null }>((resolve) => { resolvePause = resolve; }))
      .mockResolvedValue({ paused: false, reason: null });
    const app = createTestApp(createDeps({ tdarr: { client: {
      checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }), getGlobalPause,
    } as never, queueService: { list: () => [] } as never } }));
    const startedAt = Date.now();
    const [first, second] = await Promise.all([
      request(app).get("/api/operations/tdarr").expect(200),
      request(app).get("/api/operations/tdarr").expect(200),
    ]);
    expect(Date.now() - startedAt).toBeLessThan(1_800);
    expect(getGlobalPause).toHaveBeenCalledOnce();
    expect(first.body.globalPause).toMatchObject({ paused: null, stale: false });
    expect(second.body.globalPause).toMatchObject({ paused: null, stale: false });

    resolvePause({ paused: false, reason: null });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const recovered = await request(app).get("/api/operations/tdarr").expect(200);
    expect(recovered.body.globalPause).toMatchObject({ paused: false, stale: false, error: null });
    expect(getGlobalPause).toHaveBeenCalledTimes(2);
  });

  it("starts live Tdarr reads while a cold connection check is pending", async () => {
    let release!: () => void;
    let observedRuntime!: () => void;
    const startedRuntime = new Promise<void>(resolve => { observedRuntime = resolve; });
    const connection = new Promise<void>(resolve => { release = resolve; });
    const getRuntime = vi.fn(async () => { observedRuntime(); return { nodes: [] }; });
    const response = request(createTestApp(createDeps({ tdarr: {
      client: { checkConnection: async () => { await connection; return { reachable: true, nodes: [] }; }, getRuntime } as never,
      queueService: { list: () => [] } as never,
    } }))).get("/api/operations/tdarr").then(value => value);
    try {
      await Promise.race([startedRuntime, new Promise((_, reject) => setTimeout(() => reject(new Error("Runtime read waited for connection")), 1000))]);
      expect(getRuntime).toHaveBeenCalledOnce();
    } finally { release(); }
    expect((await response).status).toBe(200);
  });

  it("awaits fresh quality preparation before deriving the Tdarr funnel", async () => {
    let prepared = false;
    const prepareQualitySummary = vi.fn(async () => {
      await new Promise<void>(resolve => setImmediate(resolve));
      prepared = true;
    });
    const getQualitySummary = vi.fn(() => {
      expect(prepared).toBe(true);
      return { total: 2, states: { "ready-to-encode": 2 }, needsAttention: 0, unlinkedEvidence: 0, assessedPercent: 100, verifiedPercent: 0 };
    });
    const response = await request(createTestApp(createDeps({
      prepareQualitySummary, getQualitySummary,
      tdarr: { client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
        queueService: { list: () => [] } as never },
    }))).get("/api/operations/tdarr").expect(200);
    expect(response.body.funnel.ready).toBe(2);
    expect(prepareQualitySummary).toHaveBeenCalledOnce();
    expect(getQualitySummary).toHaveBeenCalledOnce();
  });

  it("authenticates the candidate preview and does not start or queue work", async () => {
    const preview = { checkedAt: "2026-10-11T10:00:00Z", selectionStrategy: "quality-yield", totalEligible: 2, excludedUncertain: 1, items: [] };
    const getCandidatePreview = vi.fn(async () => preview);
    const queue = vi.fn(); const run = vi.fn();
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    const deps = createDeps({ tdarr: { client: { queue } as never, queueService: {} as never, automation: { getCandidatePreview, run } as never } });
    app.use("/api/operations", createOperationsRouter(deps));
    await request(app).get("/api/operations/tdarr/automation/candidates").expect(401);
    expect(getCandidatePreview).not.toHaveBeenCalled();
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    const response = await agent.get("/api/operations/tdarr/automation/candidates").expect(200);
    expect(response.body).toEqual(preview);
    expect(queue).not.toHaveBeenCalled(); expect(run).not.toHaveBeenCalled();
    expect(deps.repository.addIntegrationAudit).not.toHaveBeenCalled();
    getCandidatePreview.mockRejectedValueOnce(new Error("stale source snapshot"));
    await agent.get("/api/operations/tdarr/automation/candidates").expect(503);
  });

  it("returns persistent recovery progress only to authenticated readers without queue writes", async () => {
    const progress = { total: 396, counts: { completed: 300, failed: 96 }, items: [], checkedAt: "2026-10-11T12:00:00Z" };
    const summary = vi.fn(() => progress);
    const queue = vi.fn(); const bind = vi.fn();
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    app.use("/api/operations", createOperationsRouter(createDeps({ tdarr: { client: { queue } as never,
      queueService: {} as never, qualityRetries: { settings: () => ({}), list: () => [], recoveries: () => [], recoverySummary: () => ({}) } as never,
      recoveryProgress: { summary, bind } as never } })));
    await request(app).get("/api/operations/tdarr/quality-retries").expect(401);
    expect(summary).not.toHaveBeenCalled();
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    const result = await agent.get("/api/operations/tdarr/quality-retries").expect(200);
    expect(result.body.recoveryProgress).toEqual(progress);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(queue).not.toHaveBeenCalled(); expect(bind).not.toHaveBeenCalled();
  });

  it("authenticates a read-only full recovery review and fails explicitly when Tdarr cannot be read", async () => {
    const files = [{ tdarrPath: "/mnt/media/a.mkv", sourcePath: "/Films/a.mkv", status: "Transcode error" }];
    const getRecoveryFiles = vi.fn(async () => files);
    const items = [{ ...files[0], status: "eligible", mediaId: 1, failedRunId: "failed", reason: "Approved" }];
    const reviewRecovery = vi.fn(() => items);
    const queue = vi.fn();
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    app.use("/api/operations", createOperationsRouter(createDeps({ tdarr: { client: { queue, getRecoveryFiles } as never,
      queueService: {} as never, qualityRetries: { reviewRecovery } as never } })));
    await request(app).get("/api/operations/tdarr/recovery-review").expect(401);
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    const response = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(response.body).toMatchObject({ items, total: 1 });
    expect(reviewRecovery).toHaveBeenCalledWith(files);
    expect(queue).not.toHaveBeenCalled();
    getRecoveryFiles.mockRejectedValueOnce(new Error("Tdarr unavailable"));
    await agent.get("/api/operations/tdarr/recovery-review").expect(502);
  });
  it("requires authentication, CSRF, explicit confirmation and unique bounded recovery targets without direct queue writes", async () => {
    const requestRecovery = vi.fn(() => [{ external_run_id: "recovery:one", status: "pending" }]);
    const queue = vi.fn();
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    app.use("/api/operations", createOperationsRouter(createDeps({ tdarr: {
      client: { queue } as never, queueService: {} as never, qualityRetries: { requestRecovery } as never,
    } })));
    const body = { confirm: "RETRY", items: [{ mediaId: 1, failedRunId: "failed" }] };
    await request(app).post("/api/operations/tdarr/recover-failed").send(body).expect(401);
    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    await agent.post("/api/operations/tdarr/recover-failed").send(body).expect(403);
    await agent.post("/api/operations/tdarr/recover-failed").set("x-csrf-token", login.body.csrfToken).send({ ...body, confirm: "YES" }).expect(400);
    await agent.post("/api/operations/tdarr/recover-failed").set("x-csrf-token", login.body.csrfToken).send({ ...body, items: [body.items[0], body.items[0]] }).expect(400);
    await agent.post("/api/operations/tdarr/recover-failed").set("x-csrf-token", login.body.csrfToken).send(body).expect(202);
    expect(requestRecovery).toHaveBeenCalledExactlyOnceWith(body.items);
    expect(queue).not.toHaveBeenCalled();
    requestRecovery.mockImplementationOnce(() => { throw new Error("stale evidence"); });
    await agent.post("/api/operations/tdarr/recover-failed").set("x-csrf-token", login.body.csrfToken).send(body).expect(409);
  });
  it("changes only a known Tdarr node and records the confirmed action", async () => {
    const node = { id: "nodeA", name: "GPU", paused: true, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] };
    const setNodePaused = vi.fn(async () => ({ node, changed: true }));
    const addIntegrationAudit = vi.fn();
    const base = createDeps();
    const app = createTestApp(createDeps({
      repository: { ...base.repository, addIntegrationAudit },
      tdarr: { client: { checkConnection: vi.fn(), preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn(), setNodePaused }, queueService: { list: vi.fn(), refreshActive: vi.fn(), recordSubmission: vi.fn() } },
    }));
    expect((await request(app).patch("/api/operations/tdarr/nodes/nodeA").send({ paused: "true" })).status).toBe(400);
    expect(setNodePaused).not.toHaveBeenCalled();
    const response = await request(app).patch("/api/operations/tdarr/nodes/nodeA").send({ paused: true });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ changed: true, node: { id: "nodeA", paused: true } });
    expect(setNodePaused).toHaveBeenCalledWith("nodeA", true);
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ integration: "tdarr", action: "pause-node", status: "submitted", detail: "nodeA" }));
  });

  it("fails closed when Tdarr cannot confirm a node change", async () => {
    const base = createDeps();
    const addIntegrationAudit = vi.fn();
    const setNodePaused = vi.fn().mockRejectedValue(new Error("unconfirmed"));
    const app = createTestApp(createDeps({
      repository: { ...base.repository, addIntegrationAudit },
      tdarr: { client: { checkConnection: vi.fn(), preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn(), setNodePaused }, queueService: { list: vi.fn(), refreshActive: vi.fn(), recordSubmission: vi.fn() } },
    }));
    const response = await request(app).patch("/api/operations/tdarr/nodes/nodeA").send({ paused: false });
    expect(response.status).toBe(502);
    expect(response.body.error).toMatch(/niet bevestigen/);
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "resume-node", status: "failed" }));
  });

  it("invalidates the cached node status after a confirmed pause", async () => {
    let paused = false;
    const node = () => ({ id: "nodeA", name: "GPU", paused, workers: 1, activeWorkers: 0, gpuWorkers: 1, cpuWorkers: 0, healthCheckWorkers: 0, active: [] });
    const checkConnection = vi.fn(async () => ({ configured: true as const, reachable: true, status: "good", version: "2.90.01", checkedAt: new Date().toISOString(), libraries: [], nodes: [node()], qualityReporting: { ready: true, configuredFlows: 0, requiredFlows: 0, missingLibraries: [], error: null }, error: null }));
    const setNodePaused = vi.fn(async () => { paused = true; return { node: node(), changed: true }; });
    const app = createTestApp(createDeps({
      tdarr: { client: { checkConnection, preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn(), setNodePaused }, queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission: vi.fn() } },
    }));
    expect((await request(app).get("/api/operations/tdarr")).body.nodes[0].paused).toBe(false);
    expect((await request(app).patch("/api/operations/tdarr/nodes/nodeA").send({ paused: true })).status).toBe(200);
    expect((await request(app).get("/api/operations/tdarr")).body.nodes[0].paused).toBe(true);
    expect(checkConnection).toHaveBeenCalledTimes(2);
  });

  it("requires explicit confirmation and reports a safe start blocker without changing a node", async () => {
    const startConservatively = vi.fn().mockRejectedValue(new Error("Omzettingen blijven uit: 480 GiB vrij, minimaal 500 GiB vereist."));
    const setNodePaused = vi.fn();
    const base = createDeps();
    const addIntegrationAudit = vi.fn();
    const app = createTestApp(createDeps({
      repository: { ...base.repository, addIntegrationAudit },
      tdarr: {
        client: { checkConnection: vi.fn(), preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn(), setNodePaused },
        queueService: { list: vi.fn(), refreshActive: vi.fn(), recordSubmission: vi.fn() },
        automation: { startConservatively } as unknown as NonNullable<NonNullable<OperationsRouteDeps["tdarr"]>["automation"]>,
      },
    }));
    expect((await request(app).post("/api/operations/tdarr/automation/start").send({})).status).toBe(400);
    expect(startConservatively).not.toHaveBeenCalled();
    const response = await request(app).post("/api/operations/tdarr/automation/start").send({ confirm: "START" });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/480 GiB/);
    expect(setNodePaused).not.toHaveBeenCalled();
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ integration: "tdarr-auto", action: "start", status: "failed" }));
  });

  it("accepts enabled admission with no immediate submission and audits the waiting reason", async () => {
    const state = { enabled: true, lastSubmitted: 0, lastError: "Kwaliteitsvoorraad wordt vernieuwd." };
    const base = createDeps();
    const addIntegrationAudit = vi.fn();
    const app = createTestApp(createDeps({
      repository: { ...base.repository, addIntegrationAudit },
      tdarr: {
        client: { checkConnection: vi.fn(), preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn() },
        queueService: { list: vi.fn(), refreshActive: vi.fn(), recordSubmission: vi.fn() },
        automation: { startConservatively: vi.fn().mockResolvedValue(state) } as unknown as NonNullable<NonNullable<OperationsRouteDeps["tdarr"]>["automation"]>,
      },
    }));
    const response = await request(app).post("/api/operations/tdarr/automation/start").send({ confirm: "START" });
    expect(response.status).toBe(200);
    expect(response.body).toEqual(state);
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "start", itemCount: 0, detail: expect.stringContaining(state.lastError) }));
  });

  it("does not audit a start cancelled by Stop as enabled", async () => {
    const base = createDeps();
    const addIntegrationAudit = vi.fn();
    const app = createTestApp(createDeps({
      repository: { ...base.repository, addIntegrationAudit },
      tdarr: {
        client: { checkConnection: vi.fn(), preflight: vi.fn(), queue: vi.fn(), getFileStatus: vi.fn() },
        queueService: { list: vi.fn(), refreshActive: vi.fn(), recordSubmission: vi.fn() },
        automation: { startConservatively: vi.fn().mockResolvedValue({ enabled: false, lastSubmitted: 0 }) } as unknown as NonNullable<NonNullable<OperationsRouteDeps["tdarr"]>["automation"]>,
      },
    }));
    const response = await request(app).post("/api/operations/tdarr/automation/start").send({ confirm: "START" });
    expect(response.status).toBe(409);
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "start", status: "failed" }));
  });

  it("polls sync status without evaluating backups or unrelated operations data", async () => {
    const runs = [{ id: 7, status: "running" }];
    const syncRunning = vi.fn(() => true);
    const listSyncRuns = vi.fn(() => runs);
    const listBackups = vi.fn(() => []);
    const listDecisions = vi.fn(() => []);
    const listNotifications = vi.fn(() => []);
    const listSnapshots = vi.fn(() => []);
    const listIntegrationAudit = vi.fn(() => []);
    const getNotificationRules = vi.fn(() => ({ backlogCountThreshold: null, syncFailureEnabled: true, updatedAt: null }));
    const baseDeps = createDeps();
    const response = await request(createTestApp(createDeps({
      backupService: { ...baseDeps.backupService, list: listBackups },
      repository: {
        ...baseDeps.repository,
        getNotificationRules,
        listDecisions,
        listIntegrationAudit,
        listNotifications,
        listSnapshots,
        listSyncRuns,
      },
      syncRunning,
    }))).get("/api/operations/status");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ sync: { running: true, runs } });
    expect(syncRunning).toHaveBeenCalledOnce();
    expect(listSyncRuns).toHaveBeenCalledOnce();
    expect(listBackups).not.toHaveBeenCalled();
    expect(listDecisions).not.toHaveBeenCalled();
    expect(listNotifications).not.toHaveBeenCalled();
    expect(listSnapshots).not.toHaveBeenCalled();
    expect(listIntegrationAudit).not.toHaveBeenCalled();
    expect(getNotificationRules).not.toHaveBeenCalled();
  });

  it("loads one local decision without evaluating backups or listing all decisions", async () => {
    const decision = {
      mediaId: 42,
      disposition: "planned" as const,
      note: "High-impact candidate",
      updatedAt: "2026-08-23T10:00:00.000Z",
    };
    const getDecision = vi.fn(() => decision);
    const listDecisions = vi.fn(() => []);
    const listBackups = vi.fn(() => []);
    const baseDeps = createDeps();
    const response = await request(createTestApp(createDeps({
      backupService: { ...baseDeps.backupService, list: listBackups },
      conversionWebhookUrl: "https://converter.invalid/queue",
      repository: { ...baseDeps.repository, getDecision, listDecisions },
    }))).get("/api/operations/decisions/42");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      decision,
      conversionConfigured: true,
      conversionIntegration: "webhook",
      conversionEligibility: { eligible: true, reason: "Test source approved", state: "ready-to-encode" },
    });
    expect(getDecision).toHaveBeenCalledOnce();
    expect(getDecision).toHaveBeenCalledWith(42);
    expect(listDecisions).not.toHaveBeenCalled();
    expect(listBackups).not.toHaveBeenCalled();
  });

  it("returns an empty decision state and rejects invalid media ids", async () => {
    const getDecision = vi.fn(() => undefined);
    const baseDeps = createDeps();
    const app = createTestApp(createDeps({
      repository: { ...baseDeps.repository, getDecision },
    }));

    const missing = await request(app).get("/api/operations/decisions/99");
    const invalid = await request(app).get("/api/operations/decisions/not-a-number");

    expect(missing.status).toBe(200);
    expect(missing.body).toEqual({
      decision: null,
      conversionConfigured: false,
      conversionIntegration: "none",
      conversionEligibility: { eligible: true, reason: "Test source approved", state: "ready-to-encode" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toEqual({ error: "Invalid media id" });
    expect(getDecision).toHaveBeenCalledOnce();
    expect(getDecision).toHaveBeenCalledWith(99);
  });

  it("atomically rejects a manual sync when no reservation is available", async () => {
    const queueManualSync = vi.fn(() => false);
    const response = await request(createTestApp(createDeps({ queueManualSync }))).post("/api/operations/sync");
    expect(response.status).toBe(409);
    expect(queueManualSync).toHaveBeenCalledOnce();
  });

  it("accepts a reserved manual sync", async () => {
    const response = await request(createTestApp(createDeps())).post("/api/operations/sync");
    expect(response.status).toBe(202);
  });

  it.each([
    { method: "GET", sendRequest: (app: ReturnType<typeof createTestApp>) => request(app).get("/api/operations/tdarr") },
    { method: "POST", sendRequest: (app: ReturnType<typeof createTestApp>) => request(app).post("/api/operations/tdarr/refresh") },
  ])("uses one automatic Tdarr state snapshot for $method operations responses", async ({ method, sendRequest }) => {
    const automationState = {
      enabled: true,
      status: "idle" as const,
      intervalMs: 60_000,
      batchSize: 10,
      maxActive: 10,
      active: 4,
      pendingReady: 26,
      blockedItems: 0,
      lastRunAt: "2026-08-26T10:00:00.000Z",
      lastSubmitted: 6,
      lastBatchId: "auto-batch",
      lastError: null,
      settings: { enabled: true, batchSize: 10, maxActive: 10, perCollectionLimit: 2, maintenanceStart: null, maintenanceEnd: null, updatedAt: null },
      maintenanceActive: true,
      selectionStrategy: "balanced" as const,
      storage: { availableBytes: 2_000_000_000_000, minimumFreeBytes: 536_870_912_000, reservedForBatchBytes: 10_000_000_000, safe: true },
      forecast: {
        averageEncodeSeconds: 3600,
        completed24h: 2,
        retained: 1,
        completed: 5,
        verifiedConversions: 3,
        sourceBytes: 2_000_000,
        outputBytes: 1_000_000,
        savedBytes: 1_000_000,
        savingPercent: 50,
        estimatedDrainSeconds: 7200,
      },
    };
    const getAutomationState = vi.fn()
      .mockReturnValueOnce(automationState)
      .mockReturnValue({ ...automationState, enabled: false, lastError: "A second read changed during the same request" });
    const refreshActive = vi.fn(async () => ({ checked: 0, failed: 0 }));
    const response = await sendRequest(createTestApp(createDeps({
      tdarr: {
        client: {
          checkConnection: vi.fn(async () => ({
            configured: true as const,
            reachable: true,
            status: "ok",
            version: "2.68.01",
            checkedAt: "2026-08-26T10:00:00.000Z",
            nodes: [],
            libraries: [],
            qualityReporting: { ready: true, requiredFlows: 2, configuredFlows: 2, missingLibraries: [], error: null },
            error: null,
          })),
          getFileStatus: vi.fn(),
          preflight: vi.fn(),
          queue: vi.fn(),
        },
        queueService: { list: vi.fn(() => []), refreshActive, recordSubmission: vi.fn() },
        automation: {
          getCandidatePreview: vi.fn(),
          getState: getAutomationState,
          getAdmissionState: vi.fn(() => ({ enabled: automationState.enabled, maintenanceActive: automationState.maintenanceActive })),
          run: vi.fn(),
          startConservatively: vi.fn(),
          updateSettings: vi.fn(),
        },
      },
    })));

    expect(response.status).toBe(200);
    expect(response.body.automation).toEqual(automationState);
    expect(response.body.alerts).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: "automation" })]));
    expect(getAutomationState).toHaveBeenCalledTimes(1);
    if (method === "GET") expect(response.headers["server-timing"]).toMatch(/^connection;dur=\d+\.\d, runtime;dur=\d+\.\d, global-pause;dur=\d+\.\d, operations;dur=\d+\.\d$/);
    if (method === "POST") expect(refreshActive).toHaveBeenCalledOnce();
  });

  it("hides a Tdarr error after a later preservation result resolved the same file", async () => {
    const sourcePath = "/media/Series/Episode.mkv";
    const response = await request(createTestApp(createDeps({
      tdarr: {
        client: {
          checkConnection: vi.fn(async () => ({
            configured: true as const,
            reachable: true,
            status: "ok",
            version: "2.68.01",
            checkedAt: "2026-08-26T10:00:00.000Z",
            nodes: [],
            libraries: [],
            qualityReporting: { ready: true, requiredFlows: 2, configuredFlows: 2, missingLibraries: [], error: null },
            error: null,
          })),
          getRuntime: vi.fn(async () => ({
            nodes: [],
            gpu: { configured: false, available: false, updatedAt: null, devices: [], error: null },
            problems: [{
              jobId: "job-1", file: sourcePath, title: "Episode.mkv", libraryId: "series", nodeName: "worker",
              status: "error" as const, startedAt: "2026-08-26T10:00:00.000Z", completedAt: "2026-08-26T10:05:00.000Z",
              durationSeconds: 300, reasonCode: "webhook-timeout" as const, summary: "Resultaat niet tijdig ontvangen",
              technicalDetail: null, action: "Controleer de rapportage", reportAvailable: true,
            }],
            problemDiagnostics: { configured: true, available: true, error: null },
          })),
          getFileStatus: vi.fn(),
          preflight: vi.fn(),
          queue: vi.fn(),
        },
        queueService: {
          list: vi.fn(() => [{
            id: 1, batchId: conversionBatchId, mediaId: 2, externalRunId: "run-1", title: "Episode", sourcePath,
            tdarrPath: sourcePath, tdarrLibraryId: "series", tdarrLibraryName: "Series", status: "failed" as const,
            sourceSizeBytes: null, sourceCodec: null,
            terminalOutcome: "retained" as const, tdarrStatus: "Bewust behouden", submittedAt: "2026-08-26T09:55:00.000Z",
            lastCheckedAt: "2026-08-26T10:06:00.000Z", error: null,
          }]),
          refreshActive: vi.fn(),
          recordSubmission: vi.fn(),
        },
        automation: null,
      },
    }))).get("/api/operations/tdarr");

    expect(response.status).toBe(200);
    expect(response.body.problems).toEqual([]);
  });

  it("requires typed confirmation before staging a restore", async () => {
    const scheduleRestore = vi.fn();
    const app = createTestApp(createDeps({ backupService: { list: () => [], create: vi.fn(), resolve: () => null, scheduleRestore } }));
    expect((await request(app).post("/api/operations/restore").send({ name: "backup.db" })).status).toBe(400);
    expect(scheduleRestore).not.toHaveBeenCalled();
  });

  it("requests a graceful restart only after a restore response is flushed", async () => {
    const scheduleRestore = vi.fn();
    const restartProcess = vi.fn();
    const response = await request(createTestApp(createDeps({
      backupService: {
        list: () => [],
        create: vi.fn(),
        resolve: () => null,
        scheduleRestore,
      },
      restartProcess,
    }))).post("/api/operations/restore").send({
      name: "media-codec-dashboard-2026-08-23T20-00-00-000Z.db",
      confirm: "RESTORE",
    });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ accepted: true, restartRequired: true });
    expect(scheduleRestore).toHaveBeenCalledWith(
      "media-codec-dashboard-2026-08-23T20-00-00-000Z.db",
    );
    expect(restartProcess).toHaveBeenCalledOnce();
  });

  it("persists a canonical, sorted webhook payload with the preview batch", async () => {
    const baseRepository = createDeps().repository;
    const getOrCreateConversionBatch = vi.fn(baseRepository.getOrCreateConversionBatch);
    const response = await request(createTestApp(createDeps({
      repository: { ...baseRepository, getOrCreateConversionBatch },
      getMediaItems: () => [
        { id: 2, title: "Second", path: "/second.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
        { id: 1, title: "First", path: "/first.mkv", source: "sonarr", status: "non-av1", codecNormalized: "h264" },
      ],
    }))).post("/api/operations/conversion-preview").send({ mediaIds: [2, 1] });

    expect(response.status).toBe(200);
    expect(getOrCreateConversionBatch).toHaveBeenCalledOnce();
    const savedBatch = getOrCreateConversionBatch.mock.calls[0][0] as { batchId: string; payloadJson: string };
    const payload = JSON.parse(savedBatch.payloadJson) as {
      batchId: string;
      idempotencyKey: string;
      requestedAt: string;
      items: Array<{ id: number }>;
    };
    expect(payload).toMatchObject({
      batchId: savedBatch.batchId,
      idempotencyKey: `conversion-batch:${savedBatch.batchId}`,
      requestedAt: expect.any(String),
    });
    expect(payload.items.map((item) => item.id)).toEqual([1, 2]);
  });

  it("blocks conversion preview until every source assessment has passed", async () => {
    const getOrCreateConversionBatch = vi.fn();
    const baseRepository = createDeps().repository;
    const response = await request(createTestApp(createDeps({
      repository: { ...baseRepository, getOrCreateConversionBatch },
      getMediaItems: () => [
        { id: 2, title: "H265", path: "/h265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
      ],
      getConversionEligibility: () => ({
        eligible: false,
        reason: "Source assessment is required before conversion.",
        state: "assessment-pending",
      }),
    }))).post("/api/operations/conversion-preview").send({ mediaIds: [2] });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      error: "Every selected file needs a passed source assessment before conversion preview.",
      blocked: [{ id: 2, eligible: false, state: "assessment-pending" }],
      missing: [],
    });
    expect(getOrCreateConversionBatch).not.toHaveBeenCalled();
  });

  it("returns one persisted preview winner across independent connections and rotates on replacement content", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "media-codec-dashboard-preview-race-"));
    const databasePath = join(tempRoot, "preview-race.db");
    const firstDatabase = createDatabaseConnection(databasePath);
    const secondDatabase = createDatabaseConnection(databasePath);
    runMigrations(firstDatabase);
    const firstRepository = createOperationsRepository(firstDatabase);
    const secondRepository = createOperationsRepository(secondDatabase);
    const originalItem = {
      id: 42,
      title: "Original",
      path: "/media/original.mkv",
      source: "radarr",
      status: "non-av1",
      codecNormalized: "h265",
      sizeBytes: 1_000,
      instanceId: "radarr-main",
      externalMediaId: "movie-42",
      lastImportedAt: "2026-08-20T10:00:00.000Z",
      updatedAt: "2026-08-23T10:00:00.000Z",
    };

    try {
      const firstApp = createTestApp(createDeps({ repository: firstRepository, getMediaItems: () => [originalItem] }));
      const secondApp = createTestApp(createDeps({ repository: secondRepository, getMediaItems: () => [originalItem] }));
      const [first, second] = await Promise.all([
        request(firstApp).post("/api/operations/conversion-preview").send({ mediaIds: [42] }),
        request(secondApp).post("/api/operations/conversion-preview").send({ mediaIds: [42] }),
      ]);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body.batchId).toBe(second.body.batchId);
      expect(first.body.items).toEqual(second.body.items);
      expect((firstDatabase.prepare("SELECT COUNT(*) AS count FROM conversion_batches").get() as { count: number }).count).toBe(1);

      const routineObservation = await request(createTestApp(createDeps({
        repository: firstRepository,
        getMediaItems: () => [{ ...originalItem, updatedAt: "2026-08-23T10:04:00.000Z" }],
      }))).post("/api/operations/conversion-preview").send({ mediaIds: [42] });
      expect(routineObservation.body.batchId).toBe(first.body.batchId);
      expect((firstDatabase.prepare("SELECT COUNT(*) AS count FROM conversion_batches").get() as { count: number }).count).toBe(1);

      const submittedBatch = firstRepository.findConversionBatch(first.body.batchId as string);
      expect(submittedBatch?.payloadJson).toBeTruthy();
      firstRepository.claimConversionBatch(
        first.body.batchId as string,
        "2026-08-23T10:05:00.000Z",
        submittedBatch?.payloadJson ?? "",
      );
      firstRepository.finishConversionBatchAttempt(
        first.body.batchId as string,
        "submitted",
        "2026-08-23T10:05:01.000Z",
      );

      const replaced = await request(createTestApp(createDeps({
        repository: firstRepository,
        getMediaItems: () => [{
          ...originalItem,
          title: "Replacement",
          sizeBytes: 2_000,
          lastImportedAt: "2026-08-23T10:59:00.000Z",
          updatedAt: "2026-08-23T11:00:00.000Z",
        }],
      }))).post("/api/operations/conversion-preview").send({ mediaIds: [42] });

      expect(replaced.status).toBe(200);
      expect(replaced.body.batchId).not.toBe(first.body.batchId);
      expect((firstDatabase.prepare("SELECT COUNT(*) AS count FROM conversion_batches").get() as { count: number }).count).toBe(2);
    } finally {
      secondDatabase.close();
      firstDatabase.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  describe("Unraid array admission gate on manual start paths", () => {
    const disk7Down = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    const reason = "Array niet volledig: disk7 uitgeschakeld; nieuwe omzettingen wachten tot alle dataschijven in orde zijn.";
    const target = { id: 2, title: "H265", path: "/Films/H265.mkv", tdarrPath: "/mnt/media/Films/H265.mkv", libraryId: "movies", libraryName: "Movies", indexed: true, tdarrDecision: null };

    function handoffApp(arrayState: () => { known: boolean; dataHealthy: boolean; problems: Array<{ slot: number; disk: string; status: string }> }) {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      const repository = createOperationsRepository(database);
      const queue = vi.fn(async () => undefined);
      const app = createTestApp(createDeps({
        repository,
        tdarr: { client: { checkConnection: vi.fn(), getFileStatus: vi.fn(), preflight: vi.fn(async () => [target]), queue },
          queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission: vi.fn() }, arrayState },
        getMediaItems: () => [{ id: 2, title: "H265", path: "/Films/H265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 2_000 }],
      }));
      return { app, database, queue, repository };
    }

    it("refuses a conversion handoff with 409 and the reason while a data disk is down, without writing Tdarr", async () => {
      let array = disk7Down;
      const { app, database, queue, repository } = handoffApp(() => array);
      try {
        // The preview only reads; it stays available so the operator can see what would be sent.
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        const refused = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ error: reason, batchId: preview.body.batchId, status: "previewed" });
        expect(queue).not.toHaveBeenCalled();
        expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("previewed");
        array = { known: true, dataHealthy: true, problems: [] };
        await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" }).expect(202);
        expect(queue).toHaveBeenCalledOnce();
      } finally { database.close(); }
    });

    it("keeps the automation's array refusal out of the alerts by its code, also once it is stale", async () => {
      const automation = { getState: () => ({ enabled: true, lastError: reason, lastErrorCode: "array" }) } as never;
      const appFor = (arrayState: () => typeof disk7Down | { known: boolean; dataHealthy: boolean; problems: never[] }) => createTestApp(createDeps({ tdarr: {
        client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
        queueService: { list: () => [] } as never, automation, arrayState } }));
      const down = await request(appFor(() => disk7Down)).get("/api/operations/tdarr").expect(200);
      expect(down.body.alerts.map((alert: { id: string }) => alert.id)).not.toContain("automation");
      // Once the disk is back the refusal is stale; the next successful tick clears it.
      const healthy = await request(appFor(() => ({ known: true, dataHealthy: true, problems: [] }))).get("/api/operations/tdarr").expect(200);
      expect(healthy.body.alerts.map((alert: { id: string }) => alert.id)).not.toContain("automation");
      // Any other automation error is still an alert, whatever its text.
      const other = createTestApp(createDeps({ tdarr: {
        client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
        queueService: { list: () => [] } as never, automation: { getState: () => ({ enabled: true, lastError: reason, lastErrorCode: null }) } as never, arrayState: () => disk7Down } }));
      expect((await request(other).get("/api/operations/tdarr").expect(200)).body.alerts).toContainEqual(expect.objectContaining({ id: "automation" }));
      // Waiting for the graphics card passes by itself: worth a line, never something to act on.
      const waiting = createTestApp(createDeps({ tdarr: {
        client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
        queueService: { list: () => [] } as never, automation: { getState: () => ({ enabled: true, lastError: "Nieuwe omzettingen wachten", lastErrorCode: "gpu" }) } as never } }));
      expect((await request(waiting).get("/api/operations/tdarr").expect(200)).body.alerts.filter((alert: { id: string }) => alert.id === "automation"))
        .toEqual([expect.objectContaining({ severity: "info", message: "Nieuwe omzettingen wachten" })]);
      // The no-worker refusal while every node is paused is the pause itself: no second automation alert either.
      const paused = createTestApp(createDeps({ tdarr: {
        client: { checkConnection: async () => ({ reachable: true, nodes: [] }), getRuntime: async () => ({ nodes: [] }) } as never,
        queueService: { list: () => [] } as never, automation: { getState: () => ({ enabled: true, lastError: "Tdarr heeft geen actieve verwerkingsworker", lastErrorCode: "paused" }) } as never } }));
      expect((await request(paused).get("/api/operations/tdarr").expect(200)).body.alerts.map((alert: { id: string }) => alert.id)).not.toContain("automation");
    });

    it("rechecks the array right before claiming a handoff: a disk lost during preflight refuses without claim or queue", async () => {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      try {
        const repository = createOperationsRepository(database);
        const claim = vi.spyOn(repository, "claimConversionBatch");
        const healthy = { known: true, dataHealthy: true, problems: [] as Array<{ slot: number; disk: string; status: string }> };
        let array = healthy;
        let handoffStarted = false;
        const queue = vi.fn(async () => undefined);
        const preflight = vi.fn(async () => {
          // The disk drops while the remote preflight of the handoff is awaited.
          if (handoffStarted) array = disk7Down;
          return [target];
        });
        const app = createTestApp(createDeps({
          repository,
          tdarr: { client: { checkConnection: vi.fn(), getFileStatus: vi.fn(), preflight, queue },
            queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission: vi.fn() }, arrayState: () => array },
          getMediaItems: () => [{ id: 2, title: "H265", path: "/Films/H265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 2_000 }],
        }));
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        handoffStarted = true;
        const refused = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ error: reason, batchId: preview.body.batchId, status: "previewed" });
        expect(preflight).toHaveBeenCalledTimes(2);
        expect(claim).not.toHaveBeenCalled();
        expect(queue).not.toHaveBeenCalled();
        expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("previewed");
      } finally { database.close(); }
    });

    it("does not block a conversion handoff when the array state is unknown", async () => {
      const { app, database, queue } = handoffApp(() => ({ known: false, dataHealthy: true, problems: [] }));
      try {
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" }).expect(202);
        expect(queue).toHaveBeenCalledOnce();
      } finally { database.close(); }
    });

    it("refuses a manual handoff of a source whose earlier handoff is still uncertain, without claim or queue", async () => {
      const { app, database, queue, repository } = handoffApp(() => ({ known: true, dataHealthy: true, problems: [] }));
      try {
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        // The automation claimed the same file and is still waiting on Tdarr.
        repository.getOrCreateConversionBatch({ batchId: "auto-1", selectionHash: "auto-hash", mediaIds: [2], status: "submitting",
          createdAt: "2026-12-24T09:00:00.000Z", payloadJson: JSON.stringify({ items: [{ id: 2, path: "/Films/H265.mkv", tdarrPath: "/mnt/media/Films/H265.mkv" }] }) });
        const refused = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(refused.status).toBe(409);
        expect(refused.body.error).toMatch(/onzekere overdracht/);
        expect(queue).not.toHaveBeenCalled();
        expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("previewed");
      } finally { database.close(); }
    });

    it("refuses a manual handoff with 409, not 500, while an uncertain handoff has no readable target record", async () => {
      const { app, database, queue } = handoffApp(() => ({ known: true, dataHealthy: true, problems: [] }));
      try {
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        database.prepare("INSERT INTO conversion_batches (batch_id,selection_hash,media_ids_json,status,created_at,updated_at,payload_json,idempotency_key) VALUES ('bad','bad-hash','[9]','indeterminate','2026-12-24T09:00:00Z','2026-12-24T09:00:00Z','not json','conversion-batch:bad')").run();
        const refused = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(refused.status).toBe(409);
        expect(refused.body.error).toMatch(/geen leesbaar doelbewijs/);
        expect(queue).not.toHaveBeenCalled();
      } finally { database.close(); }
    });

    it("refuses a manual handoff with the automation's own storage or pause reason, without claim or queue", async () => {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      try {
        const repository = createOperationsRepository(database);
        const queue = vi.fn(async () => undefined);
        let blocker: string | null = "Handmatige overdracht geweigerd: 20 GiB vrij, minimaal 36 GiB nodig inclusief reserve.";
        const manualAdmissionBlocker = vi.fn(async () => blocker);
        const app = createTestApp(createDeps({
          repository,
          tdarr: { client: { checkConnection: vi.fn(), getFileStatus: vi.fn(), preflight: vi.fn(async () => [target]), queue },
            queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission: vi.fn() },
            automation: { getState: () => ({ enabled: true }), manualAdmissionBlocker } as never },
          getMediaItems: () => [{ id: 2, title: "H265", path: "/Films/H265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 2_000 }],
        }));
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        const refused = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ error: blocker, status: "previewed" });
        expect(manualAdmissionBlocker).toHaveBeenCalledWith([expect.objectContaining({ id: 2, sizeBytes: 2_000 })]);
        expect(queue).not.toHaveBeenCalled();
        blocker = null;
        await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" }).expect(202);
        expect(queue).toHaveBeenCalledOnce();
      } finally { database.close(); }
    });

    it("ends a manual handoff uncertain, not submitting, when recording keeps failing after Tdarr accepted it", async () => {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      try {
        const repository = createOperationsRepository(database);
        const recordSubmission = vi.fn(() => { throw new Error("SQLITE_BUSY: database is locked"); });
        const app = createTestApp(createDeps({
          repository,
          tdarr: { client: { checkConnection: vi.fn(), getFileStatus: vi.fn(), preflight: vi.fn(async () => [target]), queue: vi.fn(async () => undefined) },
            queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission,
              probeDelivery: vi.fn(async () => ({ confirmed: [target], unresolved: [], failedChecks: 0 })) } as never },
          getMediaItems: () => [{ id: 2, title: "H265", path: "/Films/H265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 2_000 }],
        }));
        const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] }).expect(200);
        const failed = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
        expect(failed.status).toBe(502);
        expect(repository.findConversionBatch(preview.body.batchId)).toMatchObject({ status: "indeterminate", detail: expect.stringContaining("SQLITE_BUSY") });
      } finally { database.close(); }
    });

    it("refuses starting automatic conversions with 409 and the reason while a data disk is down", async () => {
      const database = createDatabaseConnection(":memory:");
      runMigrations(database);
      try {
        const repository = createOperationsRepository(database);
        const client = { checkConnection: vi.fn(), getFileStatus: vi.fn(), preflight: vi.fn(async () => []), queue: vi.fn() };
        const queueService = { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission: vi.fn() };
        const automation = createTdarrAutomationService({
          enabled: false, intervalMs: 60_000, batchSize: 1, maxActive: 1, client: client as never, queueService: queueService as never,
          operationsRepository: repository, qualityControlRepository: { getWorkspace: vi.fn() } as never, getMediaItems: () => [],
          getStorageCapacity: () => ({ availableBytes: 100_000, totalBytes: 200_000 }), getArrayState: () => disk7Down,
        });
        const app = createTestApp(createDeps({ repository, tdarr: { client: client as never, queueService: queueService as never, automation, arrayState: () => disk7Down } }));
        const refused = await request(app).post("/api/operations/tdarr/automation/start").send({ confirm: "START" });
        expect(refused.status).toBe(409);
        expect(refused.body).toEqual({ error: reason });
        expect(automation.getState().enabled).toBe(false);
        expect(client.queue).not.toHaveBeenCalled();
      } finally { database.close(); }
    });
  });

  it("preflights and submits an approved batch directly to Tdarr", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    const repository = createOperationsRepository(database);
    const target = {
      id: 2,
      title: "H265",
      path: "/Films/H265.mkv",
      tdarrPath: "/mnt/media/Films/H265.mkv",
      libraryId: "movies",
      libraryName: "Movies",
      indexed: true,
      tdarrDecision: "Transcode success",
    };
    const preflight = vi.fn(async () => [target]);
    const queue = vi.fn(async () => undefined);
    const recordSubmission = vi.fn();
    const app = createTestApp(createDeps({
      repository,
      tdarr: {
        client: {
          checkConnection: vi.fn(),
          getFileStatus: vi.fn(),
          preflight,
          queue,
        },
        queueService: { list: vi.fn(() => []), refreshActive: vi.fn(), recordSubmission },
      },
      getMediaItems: () => [{
        id: 2,
        title: "H265",
        path: "/Films/H265.mkv",
        source: "radarr",
        status: "non-av1",
        codecNormalized: "h265",
        sizeBytes: 2_000,
        lastImportedAt: "2026-08-26T10:00:00.000Z",
      }],
    }));

    try {
      const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [2] });
      expect(preview.status).toBe(200);
      expect(preview.body.items[0]).toMatchObject({
        tdarrPath: "/mnt/media/Films/H265.mkv",
        tdarrLibraryName: "Movies",
        tdarrIndexed: true,
        tdarrDecision: "Transcode success",
      });

      const handoff = await request(app).post("/api/operations/conversion-handoff").send({ batchId: preview.body.batchId, confirm: "SUBMIT" });
      expect(handoff.status).toBe(202);
      expect(handoff.body).toMatchObject({ submitted: 1, integration: "tdarr" });
      expect(preflight).toHaveBeenCalledTimes(2);
      expect(queue).toHaveBeenCalledWith([target]);
      expect(recordSubmission).toHaveBeenCalledWith(
        preview.body.batchId,
        [target],
        new Map([[2, 2_000]]),
        new Map([[2, "h265"]]),
        new Map([[2, "2026-08-26T10:00:00.000Z"]]),
        expect.any(String),
      );
      expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("submitted");
    } finally {
      database.close();
    }
  });

  it("rejects a preview when the media generation changes before handoff", async () => {
    const database = createDatabaseConnection(":memory:");
    runMigrations(database);
    const repository = createOperationsRepository(database);
    const fetchMock = vi.fn();
    let item = {
      id: 88,
      title: "Generation one",
      path: "/media/generation-one.mkv",
      source: "radarr",
      instanceId: "radarr-main",
      externalMediaId: "movie-88",
      status: "non-av1",
      codecNormalized: "h265",
      sizeBytes: 1_000,
      lastImportedAt: "2026-08-23T09:00:00.000Z",
      updatedAt: "2026-08-23T10:00:00.000Z",
    };
    const app = createTestApp(createDeps({
      repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
      getMediaItems: () => [item],
    }));

    try {
      const preview = await request(app).post("/api/operations/conversion-preview").send({ mediaIds: [88] });
      expect(preview.status).toBe(200);
      item = {
        ...item,
        title: "Generation two",
        path: "/media/generation-two.mkv",
        sizeBytes: 2_000,
        lastImportedAt: "2026-08-23T10:30:00.000Z",
        updatedAt: "2026-08-23T11:00:00.000Z",
      };

      const handoff = await request(app)
        .post("/api/operations/conversion-handoff")
        .send({ batchId: preview.body.batchId, confirm: "SUBMIT" });

      expect(handoff.status).toBe(409);
      expect(handoff.body).toMatchObject({
        batchId: preview.body.batchId,
        status: "previewed",
        error: "Conversion preview is stale; create a new preview before submitting",
      });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(repository.findConversionBatch(preview.body.batchId)?.status).toBe("previewed");
    } finally {
      database.close();
    }
  });

  it("submits only the quality-approved canonical preview selection", async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response(null, { status: 202 }));
    const fetchImpl = fetchMock as typeof fetch;
    const batchHarness = createConversionRepository();
    const app = createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl,
      getMediaItems: () => [
        { id: 1, title: "AV1", path: "/av1.mkv", source: "radarr", status: "av1", codecNormalized: "av1" },
        { id: 2, title: "H265", path: "/h265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
      ],
    }));
    const response = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(response.status).toBe(202);
    const requestOptions = fetchMock.mock.calls[0][1];
    const body = JSON.parse(requestOptions?.body as string) as { batchId: string; idempotencyKey: string; items: Array<{ id: number }> };
    expect(body.items.map((item) => item.id)).toEqual([2]);
    expect(body.batchId).toBe(conversionBatchId);
    expect(body.idempotencyKey).toBe(`conversion-batch:${conversionBatchId}`);
    expect(new Headers(requestOptions?.headers).get("Idempotency-Key")).toBe(`conversion-batch:${conversionBatchId}`);
    expect(new Headers(requestOptions?.headers).get("X-Media-Codec-Batch-Id")).toBe(conversionBatchId);
    expect(batchHarness.currentBatch().status).toBe("submitted");
  });

  it("allows only the atomic claim winner to deliver a concurrent handoff", async () => {
    const batchHarness = createConversionRepository();
    let resolveFetch: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve; }));
    const app = createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
      getMediaItems: () => [
        { id: 2, title: "H265", path: "/h265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
      ],
    }));

    const firstRequest = request(app)
      .post("/api/operations/conversion-handoff")
      .send({ batchId: conversionBatchId, confirm: "SUBMIT" })
      .then((response) => response);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());

    const duplicate = await request(app)
      .post("/api/operations/conversion-handoff")
      .send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toMatchObject({ batchId: conversionBatchId, status: "submitting" });
    expect(fetchMock).toHaveBeenCalledOnce();

    resolveFetch?.(new Response(null, { status: 202 }));
    const accepted = await firstRequest;
    expect(accepted.status).toBe(202);
    expect(batchHarness.claimConversionBatch).toHaveBeenCalledTimes(1);
    expect(batchHarness.currentBatch().status).toBe("submitted");
  });

  it("retries an explicit downstream rejection with the same idempotency key", async () => {
    const batchHarness = createConversionRepository();
    let title = "H265";
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    const app = createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
      getMediaItems: () => [
        { id: 2, title, path: "/h265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
      ],
    }));

    const first = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(first.status).toBe(502);
    expect(first.body).toEqual({ error: "Integration returned 503" });
    expect(batchHarness.currentBatch().status).toBe("failed");
    const firstBody = fetchMock.mock.calls[0][1]?.body;

    title = "Renamed-after-preview";
    const retry = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(retry.status).toBe(202);
    const keys = fetchMock.mock.calls.map((call) => new Headers(call[1]?.headers).get("Idempotency-Key"));
    expect(keys).toEqual([
      `conversion-batch:${conversionBatchId}`,
      `conversion-batch:${conversionBatchId}`,
    ]);
    expect(fetchMock.mock.calls[1][1]?.body).toBe(firstBody);
    expect(batchHarness.currentBatch()).toMatchObject({ status: "submitted", attemptCount: 2 });
  });

  it("blocks a retry when the canonical selection is no longer conversion-eligible", async () => {
    const batchHarness = createConversionRepository();
    let status = "non-av1";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
    const app = createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
      getMediaItems: () => [
        { id: 2, title: "H265", path: "/h265.mkv", source: "radarr", status, codecNormalized: status === "av1" ? "av1" : "h265" },
      ],
    }));

    const first = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(first.status).toBe(502);
    status = "av1";

    const retry = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({
      error: "Conversion eligibility changed; review the source evidence and create a new preview.",
      batchId: conversionBatchId,
      status: "failed",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("marks an unacknowledged timeout indeterminate and blocks automatic redelivery", async () => {
    const batchHarness = createConversionRepository();
    const abortError = new Error("request aborted");
    abortError.name = "AbortError";
    const fetchMock = vi.fn().mockRejectedValue(abortError);
    const app = createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
      getMediaItems: () => [
        { id: 2, title: "H265", path: "/h265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265" },
      ],
    }));

    const timedOut = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(timedOut.status).toBe(502);
    expect(timedOut.body).toEqual({
      error: "Conversion handoff timed out; downstream acceptance is unknown",
      batchId: conversionBatchId,
      status: "indeterminate",
    });
    expect(batchHarness.currentBatch().status).toBe("indeterminate");

    const retry = await request(app).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });
    expect(retry.status).toBe(409);
    expect(retry.body).toMatchObject({ batchId: conversionBatchId, status: "indeterminate" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns an already-submitted batch as a duplicate without another delivery", async () => {
    const batchHarness = createConversionRepository("submitted");
    const fetchMock = vi.fn();
    const response = await request(createTestApp(createDeps({
      repository: batchHarness.repository,
      conversionWebhookUrl: "https://converter.invalid/queue",
      fetchImpl: fetchMock as typeof fetch,
    }))).post("/api/operations/conversion-handoff").send({ batchId: conversionBatchId, confirm: "SUBMIT" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ submitted: 1, batchId: conversionBatchId, duplicate: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires outcome-specific typed confirmation for reconciliation", async () => {
    const reconcileConversionBatch = vi.fn();
    const baseRepository = createDeps().repository;
    const app = createTestApp(createDeps({
      repository: { ...baseRepository, reconcileConversionBatch },
    }));

    const invalidBatch = await request(app)
      .post("/api/operations/conversion-handoff/not-a-uuid/reconcile")
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_DELIVERED" });
    const mismatchedConfirmation = await request(app)
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_NOT_DELIVERED" });
    const unexpectedField = await request(app)
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "NOT_DELIVERED", confirm: "CONFIRM_NOT_DELIVERED", force: true });

    expect(invalidBatch.status).toBe(400);
    expect(mismatchedConfirmation.status).toBe(400);
    expect(unexpectedField.status).toBe(400);
    expect(reconcileConversionBatch).not.toHaveBeenCalled();
  });

  it("reconciles verified delivery once and records one integration audit", async () => {
    const batchHarness = createConversionRepository("indeterminate");
    const app = createTestApp(createDeps({ repository: batchHarness.repository }));

    const reconciled = await request(app)
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_DELIVERED" });
    const duplicate = await request(app)
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_DELIVERED" });

    expect(reconciled.status).toBe(200);
    expect(reconciled.body).toEqual({ batchId: conversionBatchId, status: "submitted", reconciled: true });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toEqual({ batchId: conversionBatchId, status: "submitted", reconciled: false, duplicate: true });
    expect(batchHarness.addIntegrationAudit).toHaveBeenCalledOnce();
    expect(batchHarness.addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({
      integration: "conversion-webhook",
      action: "reconcile",
      itemCount: 1,
      status: "submitted",
      detail: "Operator verified downstream delivery",
    }));
  });

  it("makes a verified absent delivery retryable without changing its key or payload", async () => {
    const batchHarness = createConversionRepository("indeterminate");
    const original = batchHarness.currentBatch();
    const response = await request(createTestApp(createDeps({ repository: batchHarness.repository })))
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "NOT_DELIVERED", confirm: "CONFIRM_NOT_DELIVERED" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ batchId: conversionBatchId, status: "failed", reconciled: true });
    expect(batchHarness.currentBatch()).toMatchObject({
      status: "failed",
      idempotencyKey: original.idempotencyKey,
      payloadJson: original.payloadJson,
      detail: "Operator verified downstream absence; batch may be retried",
    });
    expect(batchHarness.addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ status: "failed" }));
  });

  it("rejects reconciliation from a non-indeterminate conflicting state", async () => {
    const batchHarness = createConversionRepository("previewed");
    const response = await request(createTestApp(createDeps({ repository: batchHarness.repository })))
      .post(`/api/operations/conversion-handoff/${conversionBatchId}/reconcile`)
      .send({ outcome: "DELIVERED", confirm: "CONFIRM_DELIVERED" });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ batchId: conversionBatchId, status: "previewed" });
    expect(batchHarness.addIntegrationAudit).not.toHaveBeenCalled();
  });

  it("starts and tracks a confirmed source upgrade search", async () => {
    const base = createDeps();
    const updateSourceUpgradeRequest = vi.fn();
    const searchSourceMedia = vi.fn(async () => ({ commandId: 88 }));
    const response = await request(createTestApp(createDeps({
      repository: {
        ...base.repository,
        createSourceUpgradeRequest: vi.fn((input) => ({ id: 7, mediaId: input.mediaId, source: input.source, instanceId: input.instanceId, externalMediaId: input.externalMediaId, title: input.title, status: "searching" as const, requestedAt: input.requestedAt, detectedAt: null, detail: null })),
        updateSourceUpgradeRequest,
        listSourceUpgradeRequests: () => [],
      },
      getMediaItems: () => [{ id: 42, title: "Better source", path: "/Films/source.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 1000, instanceId: "default", externalMediaId: "42", lastImportedAt: "2026-08-25T00:00:00.000Z" }],
      resolveQualityReportItem: () => ({ mediaId: 42, workflowState: "source-review", recommendation: "Zoek een remux" }),
      searchSourceMedia,
    }))).post("/api/operations/source-upgrades").send({ reportItemId: "abcdef0123456789abcd", confirm: "SEARCH" });

    expect(response.status).toBe(202);
    expect(searchSourceMedia).toHaveBeenCalledWith("radarr", "42", "default");
    expect(updateSourceUpgradeRequest).toHaveBeenCalledWith(7, "searching", "Arr-opdracht 88 gestart");
  });

  it("ends searches that are past the cooldown before it calls a new one a duplicate", async () => {
    const base = createDeps();
    let status: "searching" | "cancelled" = "searching";
    const earlier = () => ({ id: 6, mediaId: 42, source: "radarr" as const, instanceId: "default", externalMediaId: "42", title: "Better source", status, requestedAt: "2026-01-01T00:00:00.000Z", detectedAt: null, detail: null });
    const searchSourceMedia = vi.fn(async () => ({ commandId: 89 }));
    const response = await request(createTestApp(createDeps({
      repository: {
        ...base.repository,
        createSourceUpgradeRequest: vi.fn((input) => ({ id: 7, mediaId: input.mediaId, source: input.source, instanceId: input.instanceId, externalMediaId: input.externalMediaId, title: input.title, status: "searching" as const, requestedAt: input.requestedAt, detectedAt: null, detail: null })),
        updateSourceUpgradeRequest: vi.fn(),
        listSourceUpgradeRequests: () => [earlier()],
        reconcileSourceUpgradeRequests: () => { status = "cancelled"; return 0; },
      },
      getMediaItems: () => [{ id: 42, title: "Better source", path: "/Films/source.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 1000, instanceId: "default", externalMediaId: "42", lastImportedAt: "2026-08-25T00:00:00.000Z" }],
      resolveQualityReportItem: () => ({ mediaId: 42, workflowState: "source-review", recommendation: "Zoek een remux" }),
      searchSourceMedia,
    }))).post("/api/operations/source-upgrades").send({ reportItemId: "abcdef0123456789abcd", confirm: "SEARCH" });

    expect(response.status).toBe(202);
    expect(searchSourceMedia).toHaveBeenCalledOnce();
  });

  it("looks the linked source-upgrade media up by id instead of reading the whole library", async () => {
    const base = createDeps();
    const searchSourceMedia = vi.fn(async () => ({ commandId: 88 }));
    const getMediaItems = vi.fn((selector?: { ids?: readonly number[] }) => selector?.ids?.length === 1 && selector.ids[0] === 42
      ? [{ id: 42, title: "Better source", path: "/Films/source.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 1000, instanceId: "default", externalMediaId: "42", lastImportedAt: "2026-08-25T00:00:00.000Z" }]
      : []);
    const response = await request(createTestApp(createDeps({
      repository: {
        ...base.repository,
        createSourceUpgradeRequest: vi.fn((input) => ({ id: 7, mediaId: input.mediaId, source: input.source, instanceId: input.instanceId, externalMediaId: input.externalMediaId, title: input.title, status: "searching" as const, requestedAt: input.requestedAt, detectedAt: null, detail: null })),
        updateSourceUpgradeRequest: vi.fn(),
        listSourceUpgradeRequests: () => [],
      },
      getMediaItems,
      resolveQualityReportItem: () => ({ mediaId: 42, workflowState: "source-review", recommendation: "Zoek een remux" }),
      searchSourceMedia,
    }))).post("/api/operations/source-upgrades").send({ reportItemId: "abcdef0123456789abcd", confirm: "SEARCH" });

    expect(response.status).toBe(202);
    expect(getMediaItems).toHaveBeenCalledWith({ ids: [42] });
  });

  it("reads only the requested media ids when previewing a conversion", async () => {
    const getMediaItems = vi.fn((selector?: { ids?: readonly number[] }) => (selector?.ids ?? []).includes(2)
      ? [{ id: 2, title: "H265", path: "/Films/H265.mkv", source: "radarr", status: "non-av1", codecNormalized: "h265", sizeBytes: 2_000 }]
      : []);
    const response = await request(createTestApp(createDeps({ getMediaItems })))
      .post("/api/operations/conversion-preview").send({ mediaIds: [2] });

    expect(response.status).toBe(200);
    expect(getMediaItems).toHaveBeenCalledWith({ ids: [2] });
  });
});

it("lists integration cards and runs one throttled, read-only connection test", async () => {
  const probe = vi.fn().mockResolvedValue({ ok: true, detail: "Bereikbaar, versie 4.0.9.", version: "4.0.9" });
  const integrations = createIntegrationStatusService({ minIntervalMs: 60_000, integrations: [
    { id: "sonarr-default", kind: "sonarr", label: "Sonarr · Standaard", explanation: "Levert de series.", configured: true, host: "sonarr:8989", probe },
  ] });
  const app = createTestApp(createDeps({ integrations }));
  const list = await request(app).get("/api/operations/integrations").expect(200);
  expect(list.body.integrations).toEqual([expect.objectContaining({ id: "sonarr-default", state: "untested", testable: true, host: "sonarr:8989" })]);
  const tested = await request(app).post("/api/operations/integrations/sonarr-default/test").expect(200);
  expect(tested.body).toMatchObject({ state: "connected", lastTest: { ok: true, version: "4.0.9" } });
  await request(app).post("/api/operations/integrations/sonarr-default/test").expect(429);
  await request(app).post("/api/operations/integrations/unknown/test").expect(404);
  await request(app).post("/api/operations/integrations/BAD%20ID/test").expect(400);
  expect(probe).toHaveBeenCalledTimes(1);
});

describe("processing window settings", () => {
  it("refuses a window whose start equals its end, which would never open", async () => {
    const updateSettings = vi.fn(async (value: unknown) => value);
    const app = createTestApp(createDeps({ tdarr: { client: {} as never, queueService: {} as never,
      automation: { getState: () => ({}), updateSettings } as never } }));
    const body = { enabled: true, batchSize: 1, maxActive: 1, perCollectionLimit: 1, maintenanceStart: "01:00", maintenanceEnd: "01:00" };
    const refused = await request(app).patch("/api/operations/tdarr/automation").send(body);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body.issues)).toContain("mogen niet gelijk zijn");
    expect(updateSettings).not.toHaveBeenCalled();
    await request(app).patch("/api/operations/tdarr/automation").send({ ...body, maintenanceEnd: "07:00" }).expect(200);
  });
});
