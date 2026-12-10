import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";

import { createOperationsRouter, type OperationsRouteDeps } from "../routes/operations";
import { createSessionSecurity } from "../security";

type File = { tdarrPath: string; sourcePath: string; status: "Transcode error"; hasVideo: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(options: { files?: File[]; logger?: OperationsRouteDeps["logger"] } = {}) {
  let files: File[] = options.files ?? [{ tdarrPath: "/mnt/media/Series/a.mkv", sourcePath: "/Series/a.mkv", status: "Transcode error", hasVideo: null }];
  const getRecoveryFiles = vi.fn(async () => files);
  const reviewRecovery = vi.fn((input: File[]) => input.map(file => ({ ...file, mediaId: 1, failedRunId: "run-1", title: "A",
    status: "converted", reason: "Al omgezet", recoveryStatus: null })));
  const requestRecovery = vi.fn(() => [{ external_run_id: "recovery:one", status: "pending" }]);
  const settleErrorFile = vi.fn(async (_path: string, _settlement: string) => "settled" as string);
  const addIntegrationAudit = vi.fn();
  const deps = {
    ...(options.logger ? { logger: options.logger } : {}),
    repository: { addIntegrationAudit },
    tdarr: { client: { getRecoveryFiles, settleErrorFile }, queueService: {}, qualityRetries: { reviewRecovery, requestRecovery } },
  } as unknown as OperationsRouteDeps;
  const security = createSessionSecurity({ appAccessToken: "test-access-token" });
  const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
  app.use(security.accessMiddleware, security.csrfMiddleware);
  app.use("/api/operations", createOperationsRouter(deps));
  const agent = request.agent(app);
  const login = await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
  return { app, agent, csrf: { "x-csrf-token": login.body.csrfToken as string }, getRecoveryFiles, reviewRecovery, requestRecovery, settleErrorFile, addIntegrationAudit,
    setFiles: (next: File[]) => { files = next; } };
}

describe("recovery review: last completed review and fresh re-review", () => {
  it("keeps the last completed review, with when it was checked, behind authentication", async () => {
    const { app, agent, getRecoveryFiles } = await setup();
    await request(app).get("/api/operations/tdarr/recovery-review/last").expect(401);
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body).toEqual({ review: null });

    const fresh = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(fresh.headers["cache-control"]).toBe("no-store");
    const last = await agent.get("/api/operations/tdarr/recovery-review/last").expect(200);
    expect(last.headers["cache-control"]).toBe("no-store");
    expect(last.body.review).toEqual({ items: fresh.body.items, total: 1, checkedAt: fresh.body.checkedAt, arrayGuard: { active: false, problems: [] } });
    expect(Number.isFinite(Date.parse(last.body.review.checkedAt))).toBe(true);
    // Reading the last review never touches Tdarr or the media share.
    expect(getRecoveryFiles).toHaveBeenCalledTimes(1);
  });

  it("always re-reads Tdarr for an explicit review, sharing only a review that is already running", async () => {
    const { agent, getRecoveryFiles } = await setup();
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(2);

    const gate = deferred<void>();
    getRecoveryFiles.mockImplementationOnce(async () => { await gate.promise; return [{ tdarrPath: "/mnt/media/Series/a.mkv", sourcePath: "/Series/a.mkv", status: "Transcode error", hasVideo: null }]; });
    const first = agent.get("/api/operations/tdarr/recovery-review").then(response => response);
    const second = agent.get("/api/operations/tdarr/recovery-review").then(response => response);
    await vi.waitFor(() => expect(getRecoveryFiles).toHaveBeenCalledTimes(3));
    gate.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(a.status).toBe(200); expect(b.status).toBe(200);
    expect(b.body.checkedAt).toBe(a.body.checkedAt);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(3);
  });

  it("keeps the previous review when a new one fails", async () => {
    const { agent, getRecoveryFiles } = await setup();
    const fresh = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    getRecoveryFiles.mockRejectedValueOnce(new Error("Tdarr unavailable"));
    await agent.get("/api/operations/tdarr/recovery-review").expect(502);
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body.review.checkedAt).toBe(fresh.body.checkedAt);
  });

  it("settles only after its own fresh review and then forgets the old review", async () => {
    const { agent, csrf, getRecoveryFiles } = await setup();
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    const response = await agent.post("/api/operations/tdarr/settle-errors").set(csrf)
      .send({ confirm: "SETTLE", items: [{ tdarrPath: "/mnt/media/Series/a.mkv" }] }).expect(200);
    expect(response.body.settled).toBe(1);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(2);
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body).toEqual({ review: null });
  });

  it("forgets the old review after recovery requests are registered", async () => {
    const { agent, csrf, requestRecovery } = await setup();
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    await agent.post("/api/operations/tdarr/recover-failed").set(csrf)
      .send({ confirm: "RETRY", items: [{ mediaId: 1, failedRunId: "run-1" }] }).expect(202);
    expect(requestRecovery).toHaveBeenCalledOnce();
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body).toEqual({ review: null });
  });

  it("never stores or shares a review that was running when an action changed the queue", async () => {
    const { agent, csrf, getRecoveryFiles } = await setup();
    const gate = deferred<void>();
    getRecoveryFiles.mockImplementationOnce(async () => { await gate.promise; return [{ tdarrPath: "/mnt/media/Series/old.mkv", sourcePath: "/Series/old.mkv", status: "Transcode error", hasVideo: null }]; });
    const running = agent.get("/api/operations/tdarr/recovery-review").then(response => response);
    await vi.waitFor(() => expect(getRecoveryFiles).toHaveBeenCalledTimes(1));
    await agent.post("/api/operations/tdarr/recover-failed").set(csrf)
      .send({ confirm: "RETRY", items: [{ mediaId: 1, failedRunId: "run-1" }] }).expect(202);
    // A review asked for after the action starts its own Tdarr read.
    const after = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(2);
    expect(after.body.items.map((item: { tdarrPath: string }) => item.tdarrPath)).toEqual(["/mnt/media/Series/a.mkv"]);
    gate.resolve();
    expect((await running).status).toBe(200);
    // The stale in-flight result does not replace the newer review.
    const last = (await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body.review;
    expect(last.items.map((item: { tdarrPath: string }) => item.tdarrPath)).toEqual(["/mnt/media/Series/a.mkv"]);
    expect(last.checkedAt).toBe(after.body.checkedAt);
  });

  it("answers every waiter of a failed shared review with 502 and starts a new read afterwards", async () => {
    const { agent, getRecoveryFiles } = await setup();
    let fail!: (error: Error) => void;
    getRecoveryFiles.mockImplementationOnce(() => new Promise<File[]>((_resolve, reject) => { fail = reject; }));
    const first = agent.get("/api/operations/tdarr/recovery-review").then(response => response);
    const second = agent.get("/api/operations/tdarr/recovery-review").then(response => response);
    await vi.waitFor(() => expect(getRecoveryFiles).toHaveBeenCalledTimes(1));
    // Both requests are waiting on the same review before it fails.
    await new Promise(resolve => setTimeout(resolve, 50));
    fail(new Error("Tdarr unavailable"));
    const [a, b] = await Promise.all([first, second]);
    expect([a.status, b.status]).toEqual([502, 502]);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(1);
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(getRecoveryFiles).toHaveBeenCalledTimes(2);
  });

  it("forgets the kept review when settling starts and again when it ends, even if the end fails", async () => {
    const { agent, csrf, settleErrorFile, addIntegrationAudit } = await setup();
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    const gate = deferred<void>();
    settleErrorFile.mockImplementationOnce(async () => { await gate.promise; return "settled"; });
    addIntegrationAudit.mockImplementationOnce(() => { throw new Error("audit write failed"); });
    const settling = agent.post("/api/operations/tdarr/settle-errors").set(csrf)
      .send({ confirm: "SETTLE", items: [{ tdarrPath: "/mnt/media/Series/a.mkv" }] }).then(response => response);
    await vi.waitFor(() => expect(settleErrorFile).toHaveBeenCalledOnce());
    // While Tdarr is being written, the old review is no longer offered...
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body).toEqual({ review: null });
    // ...and a review that completes mid-settlement is not kept afterwards.
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    gate.resolve();
    expect((await settling).status).toBe(500);
    expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body).toEqual({ review: null });
  });

  it("logs where the time went for failed reviews too", async () => {
    const write = vi.fn();
    const { agent, getRecoveryFiles } = await setup({ logger: { write } });
    await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(write).toHaveBeenLastCalledWith("info", "tdarr.recovery_review.completed", expect.objectContaining({ items: 1, tdarrMs: expect.any(Number), sourceCheckMs: expect.any(Number) }));
    getRecoveryFiles.mockRejectedValueOnce(new Error("Tdarr unavailable"));
    await agent.get("/api/operations/tdarr/recovery-review").expect(502);
    expect(write).toHaveBeenLastCalledWith("warn", "tdarr.recovery_review.failed", expect.objectContaining({ stage: "tdarr", durationMs: expect.any(Number) }));
  });
});

describe("recovery review: source checks", () => {
  it("lists the folders of every checked source once before checking them, skipping already requested items", async () => {
    const files = ["a", "b", "c"].map(name => ({ tdarrPath: `/mnt/media/Series/${name}.mkv`, sourcePath: `/Series/${name}.mkv`, status: "Transcode error" as const, hasVideo: null }));
    const order: string[] = [];
    const prepare = vi.fn(async (paths: readonly string[]) => { order.push(`prepare:${paths.join(",")}`); });
    const check = vi.fn(async (path: string) => { order.push(`check:${path}`); return path.endsWith("b.mkv") ? "missing" as const : "present" as const; });
    const sourceExists = Object.assign(vi.fn(), { forReview: () => Object.assign(check, { prepare }) });
    const deps = {
      repository: { addIntegrationAudit: vi.fn() },
      tdarr: { client: { getRecoveryFiles: async () => files }, queueService: {}, sourceExists,
        qualityRetries: { reviewRecovery: (input: typeof files) => input.map((file, index) => ({ ...file, mediaId: index + 1, failedRunId: null, title: file.tdarrPath,
          status: index === 2 ? "requested" : "eligible", reason: "x", recoveryStatus: null })) } },
    } as unknown as OperationsRouteDeps;
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    app.use("/api/operations", createOperationsRouter(deps));
    const agent = request.agent(app);
    await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    const review = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(review.body.items.map((item: { status: string }) => item.status)).toEqual(["eligible", "missing", "requested"]);
    expect(order).toEqual(["prepare:/Series/a.mkv,/Series/b.mkv", "check:/Series/a.mkv", "check:/Series/b.mkv"]);
  });
});

describe("recovery review: warm-up after start", () => {
  function app(options: { warmupMs?: number; shuttingDown?: boolean }) {
    const getRecoveryFiles = vi.fn(async () => [{ tdarrPath: "/mnt/media/Series/a.mkv", sourcePath: "/Series/a.mkv", status: "Transcode error" as const, hasVideo: null }]);
    const deps = {
      repository: { addIntegrationAudit: vi.fn() },
      ...(options.warmupMs !== undefined ? { recoveryReviewWarmupMs: options.warmupMs } : {}),
      ...(options.shuttingDown !== undefined ? { isShuttingDown: () => options.shuttingDown } : {}),
      tdarr: { client: { getRecoveryFiles }, queueService: {},
        qualityRetries: { reviewRecovery: (input: File[]) => input.map(file => ({ ...file, mediaId: 1, failedRunId: null, title: "A", status: "eligible", reason: "x", recoveryStatus: null })) } },
    } as unknown as OperationsRouteDeps;
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const server = express(); server.use(express.json()); server.use("/api/auth", security.authRouter);
    server.use(security.accessMiddleware, security.csrfMiddleware);
    server.use("/api/operations", createOperationsRouter(deps));
    return { server, getRecoveryFiles };
  }

  it("reviews once in the background after start, so the drawer has a previous review after a deploy", async () => {
    const { server, getRecoveryFiles } = app({ warmupMs: 5 });
    await vi.waitFor(() => expect(getRecoveryFiles).toHaveBeenCalledOnce());
    const agent = request.agent(server);
    await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    await vi.waitFor(async () => expect((await agent.get("/api/operations/tdarr/recovery-review/last").expect(200)).body.review?.total).toBe(1));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(getRecoveryFiles).toHaveBeenCalledOnce();
  });

  it("skips the background review once the server is shutting down", async () => {
    const { getRecoveryFiles } = app({ warmupMs: 5, shuttingDown: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(getRecoveryFiles).not.toHaveBeenCalled();
  });

  it("does not review in the background unless asked to", async () => {
    const { getRecoveryFiles } = app({});
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(getRecoveryFiles).not.toHaveBeenCalled();
  });
});
