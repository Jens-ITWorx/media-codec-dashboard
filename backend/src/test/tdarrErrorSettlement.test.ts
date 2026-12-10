import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createTdarrClient } from "../integrations/tdarrClient";
import { createOperationsRouter, type OperationsRouteDeps } from "../routes/operations";
import { createSessionSecurity } from "../security";
import { createSourceFileExistence } from "../services/sourceFileFingerprint";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createOperationsRepository } from "../repositories/operationsRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
}

describe("settling stale Tdarr error entries", () => {
  it("changes only an entry that is still on error, reads it back and never deletes media", async () => {
    const path = "/mnt/media/Series/Show/Show - S01E01.mkv";
    let decision: string | null = "Transcode error";
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      if (url.endsWith("/api/v2/cruddb") && body.data.mode === "getById") return jsonResponse(decision === null ? {} : { _id: path, file: path, TranscodeDecisionMaker: decision });
      if (url.endsWith("/api/v2/bulk-update-files")) { decision = body.data.updatedObj.TranscodeDecisionMaker; return jsonResponse("OK"); }
      if (url.endsWith("/api/v2/cruddb") && body.data.mode === "removeOne") { decision = null; return jsonResponse("OK"); }
      throw new Error(`unexpected ${url}`);
    });
    const client = createTdarrClient({ baseUrl: "http://tdarr.local:8265", pathMappings: [], fetchImpl });

    expect(await client.settleErrorFile!(path, "success")).toBe("settled");
    expect(calls.find(call => call.url.endsWith("/bulk-update-files"))?.body).toEqual({ data: { fileIds: [path], updatedObj: { TranscodeDecisionMaker: "Transcode success" } } });
    // Already settled: compare-and-set refuses a second write.
    const writes = calls.length;
    expect(await client.settleErrorFile!(path, "not-required")).toBe("changed");
    expect(calls).toHaveLength(writes + 1);

    decision = "Transcode error";
    expect(await client.settleErrorFile!(path, "remove")).toBe("settled");
    expect(calls.some(call => call.body && (call.body as { data: { mode?: string; collection?: string } }).data.mode === "removeOne"
      && (call.body as { data: { collection: string } }).data.collection === "FileJSONDB")).toBe(true);
    expect(calls.some(call => /delete-file/.test(call.url))).toBe(false);
    expect(await client.settleErrorFile!(path, "remove")).toBe("not-found");
  });

  it("reports a file missing only when the library root itself is reachable", async () => {
    const root = mkdtempSync(join(tmpdir(), "media-root-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const exists = createSourceFileExistence(root, ["/Series", "/Films"]);
    expect(await exists("/Series/Show/a.mkv")).toBe("unknown");
    mkdirSync(join(root, "Series", "Show"), { recursive: true });
    writeFileSync(join(root, "Series", "Show", "a.mkv"), "x");
    expect(await exists("/Series/Show/a.mkv")).toBe("present");
    expect(await exists("/Series/Show/gone.mkv")).toBe("missing");
    expect(await exists("/Series/../etc/passwd")).toBe("unknown");
    expect(await exists("/Other/a.mkv")).toBe("unknown");
  });

  it("re-reviews every item and derives the settlement itself, behind authentication, CSRF and confirmation", async () => {
    const files = ["converted", "retained", "missing", "eligible", "requested", "no-video", "stale-run", "source-problem"].map(name => ({ tdarrPath: `/mnt/media/Series/${name}.mkv`, sourcePath: `/Series/${name}.mkv`, status: "Transcode error" }));
    const reviewRecovery = vi.fn(() => files.map(file => {
      const name = file.tdarrPath.split("/").at(-1)!.replace(".mkv", "");
      return { ...file, mediaId: 1, failedRunId: null, title: name, reason: name, recoveryStatus: null,
        status: name === "missing" ? "blocked" : name, ...(name === "stale-run" ? { staleRunId: "run-stuck" } : {}) };
    }));
    const settleErrorFile = vi.fn(async () => "settled" as const);
    const sourceExists = vi.fn(async (path: string) => path.includes("missing") || path.includes("requested") ? "missing" as const : "present" as const);
    const addIntegrationAudit = vi.fn();
    const closeAbandonedRun = vi.fn(() => true);
    const deps = {
      repository: { addIntegrationAudit },
      tdarr: { client: { getRecoveryFiles: async () => files, settleErrorFile }, queueService: {}, qualityRetries: { reviewRecovery, closeAbandonedRun }, sourceExists },
    } as unknown as OperationsRouteDeps;
    const security = createSessionSecurity({ appAccessToken: "test-access-token" });
    const app = express(); app.use(express.json()); app.use("/api/auth", security.authRouter);
    app.use(security.accessMiddleware, security.csrfMiddleware);
    app.use("/api/operations", createOperationsRouter(deps));
    const all = files.map(({ tdarrPath }) => ({ tdarrPath }));
    const body = { confirm: "SETTLE", items: all };

    await request(app).post("/api/operations/tdarr/settle-errors").send(body).expect(401);
    const agent = request.agent(app);
    const login = await agent.post("/api/auth/login").send({ token: "test-access-token" }).expect(200);
    await agent.post("/api/operations/tdarr/settle-errors").send(body).expect(403);
    const csrf = { "x-csrf-token": login.body.csrfToken };
    await agent.post("/api/operations/tdarr/settle-errors").set(csrf).send({ ...body, confirm: "YES" }).expect(400);
    await agent.post("/api/operations/tdarr/settle-errors").set(csrf).send({ ...body, items: [all[0], all[0]] }).expect(400);
    await agent.post("/api/operations/tdarr/settle-errors").set(csrf).send({ confirm: "SETTLE", items: all, action: "remove" }).expect(400);
    expect(settleErrorFile).not.toHaveBeenCalled();

    const review = await agent.get("/api/operations/tdarr/recovery-review").expect(200);
    expect(review.body.items.map((item: { status: string }) => item.status)).toEqual(["converted", "retained", "missing", "eligible", "requested", "no-video", "stale-run", "source-problem"]);

    const response = await agent.post("/api/operations/tdarr/settle-errors").set(csrf).send(body).expect(200);
    expect(settleErrorFile.mock.calls).toEqual([
      ["/mnt/media/Series/converted.mkv", "success"],
      ["/mnt/media/Series/retained.mkv", "not-required"],
      ["/mnt/media/Series/missing.mkv", "remove"],
      ["/mnt/media/Series/no-video.mkv", "not-required"],
    ]);
    // A stuck run is closed in the dashboard only; Tdarr is not written for it.
    expect(closeAbandonedRun).toHaveBeenCalledExactlyOnceWith("run-stuck");
    expect(response.body.settled).toBe(5);
    // Retryable, already requested and source problems are never settled.
    expect(response.body.results.filter((item: { result: string }) => item.result === "ineligible")).toHaveLength(3);
    expect(addIntegrationAudit).toHaveBeenCalledWith(expect.objectContaining({ integration: "tdarr", action: "settle-errors", itemCount: 5 }));
  });

  describe("while an Unraid data disk is down", () => {
    const disk7Down = { known: true, dataHealthy: false, problems: [{ slot: 7, disk: "disk7", status: "DISK_DSBL" }] };
    function guardedApp(arrayState: () => { known: boolean; dataHealthy: boolean; problems: Array<{ slot: number; disk: string; status: string }> }) {
      const files = ["gone", "here"].map(name => ({ tdarrPath: `/mnt/media/Series/${name}.mkv`, sourcePath: `/Series/${name}.mkv`, status: "Transcode error" }));
      const reviewRecovery = vi.fn(() => files.map(file => ({ ...file, mediaId: 1, failedRunId: null, title: file.tdarrPath, reason: "blocked", recoveryStatus: null, status: "blocked" })));
      const settleErrorFile = vi.fn(async () => "settled" as const);
      const sourceExists = vi.fn(async (path: string) => path.includes("gone") ? "missing" as const : "present" as const);
      const deps = {
        repository: { addIntegrationAudit: vi.fn() },
        tdarr: { client: { getRecoveryFiles: async () => files, settleErrorFile }, queueService: {}, qualityRetries: { reviewRecovery }, sourceExists, arrayState },
      } as unknown as OperationsRouteDeps;
      const app = express(); app.use(express.json());
      app.use("/api/operations", createOperationsRouter(deps));
      return { app, settleErrorFile, sourceExists, files };
    }

    it("never reports a file missing and says why in the review", async () => {
      const arrayState = vi.fn(() => disk7Down);
      const { app, sourceExists } = guardedApp(arrayState);
      const review = await request(app).get("/api/operations/tdarr/recovery-review").expect(200);
      expect(review.body.items.map((item: { status: string }) => item.status)).toEqual(["blocked", "blocked"]);
      expect(review.body.arrayGuard).toEqual({ active: true, problems: disk7Down.problems });
      // Read once per review; the per-file checks still run as before.
      expect(arrayState).toHaveBeenCalledTimes(1);
      expect(sourceExists).toHaveBeenCalledTimes(2);
    });

    it("refuses to remove a would-be-missing entry from Tdarr when settling", async () => {
      const { app, settleErrorFile, files } = guardedApp(() => disk7Down);
      const response = await request(app).post("/api/operations/tdarr/settle-errors").send({ confirm: "SETTLE", items: files.map(({ tdarrPath }) => ({ tdarrPath })) }).expect(200);
      expect(settleErrorFile).not.toHaveBeenCalled();
      expect(response.body.results.map((item: { result: string }) => item.result)).toEqual(["ineligible", "ineligible"]);
      expect(response.body.settled).toBe(0);
    });

    it("keeps reporting missing files when every data disk is fine or the array state is unknown", async () => {
      for (const state of [{ known: true, dataHealthy: true, problems: [] }, { known: false, dataHealthy: true, problems: [] }]) {
        const { app } = guardedApp(() => state);
        const review = await request(app).get("/api/operations/tdarr/recovery-review").expect(200);
        expect(review.body.items.map((item: { status: string }) => item.status)).toEqual(["missing", "blocked"]);
        expect(review.body.arrayGuard).toEqual({ active: false, problems: [] });
      }
    });
  });

  it("lists only the latest failed handoff per source whose cause is the source itself", () => {
    const db = createDatabaseConnection(":memory:");
    runMigrations(db);
    cleanup.push(() => db.close());
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name,
      status, submitted_at, terminal_outcome, failure_reason_code, failure_summary, failure_action) VALUES (?, ?, ?, ?, ?, 'lib', 'Series', ?, ?, ?, ?, ?, ?)`);
    insert.run("batch-h1", 1, "h1", "/Series/A/a.mkv", "/mnt/media/Series/A/a.mkv", "failed", "2026-10-24T10:00:00Z", "failed", "source-damaged", "Bron beschadigd", "Vervang");
    insert.run("batch-h2", 2, "h2", "/Series/B/b.mkv", "/mnt/media/Series/B/b.mkv", "failed", "2026-10-24T09:00:00Z", "failed", "source-irregular", "Onregelmatig", null);
    // Superseded by a newer handoff for the same file: no longer a current problem.
    insert.run("batch-h3", 3, "h3", "/Series/C/c.mkv", "/mnt/media/Series/C/c.mkv", "failed", "2026-10-23T09:00:00Z", "failed", "source-damaged", "Oud", null);
    insert.run("batch-h4", 3, "h4", "/Series/C/c.mkv", "/mnt/media/Series/C/c.mkv", "completed", "2026-10-24T11:00:00Z", "completed", null, null, null);
    insert.run("batch-h5", 4, "h5", "/Series/D/d.mkv", "/mnt/media/Series/D/d.mkv", "failed", "2026-10-24T08:00:00Z", "failed", "encoder", "Encoder", null);
    const problems = createOperationsRepository(db).listSourceProblems();
    expect(problems.map(problem => [problem.tdarrPath, problem.reasonCode, problem.summary])).toEqual([
      ["/mnt/media/Series/A/a.mkv", "source-damaged", "Bron beschadigd"],
      ["/mnt/media/Series/B/b.mkv", "source-irregular", "Onregelmatig"],
    ]);
    expect(problems[0]).toMatchObject({ title: "a.mkv", action: "Vervang", mediaId: 1 });
  });

  it("drops a source problem once the library holds a replacement file", () => {
    const db = createDatabaseConnection(":memory:");
    runMigrations(db);
    cleanup.push(() => db.close());
    db.exec("PRAGMA foreign_keys = OFF");
    const media = db.prepare(`INSERT INTO media_items (id, source, media_type, title, codec_normalized, status, size_bytes, path, external_media_id, updated_at, last_imported_at)
      VALUES (?, 'sonarr', 'episode', ?, 'h264', 'non-av1', ?, ?, ?, '2026-11-20T00:00:00Z', ?)`);
    const handoff = db.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name,
      status, submitted_at, terminal_outcome, failure_reason_code, failure_summary, source_size_bytes) VALUES (?, ?, ?, ?, ?, 'lib', 'Series', 'failed', '2026-11-10T10:00:00.000Z', 'failed', 'source-damaged', 'Bron beschadigd', 1000)`);
    // Still the same file: same path, same size, imported before the failure.
    media.run(1, "Same", 1000, "/Series/A/a.mkv", "1", "2026-11-01T00:00:00Z");
    // Replaced under another name (a new release): the library now points elsewhere.
    media.run(2, "Renamed", 2000, "/Series/B/b - Remux.mkv", "2", "2026-11-19T00:00:00Z");
    // Replaced under the same name: a different size.
    media.run(3, "Resized", 1500, "/Series/C/c.mkv", "3", "2026-11-01T00:00:00Z");
    // Replaced under the same name and size: imported after the failure.
    media.run(4, "Reimported", 1000, "/Series/D/d.mkv", "4", "2026-11-19T00:00:00Z");
    for (const [id, path] of [[1, "/Series/A/a.mkv"], [2, "/Series/B/b.mkv"], [3, "/Series/C/c.mkv"], [4, "/Series/D/d.mkv"]] as const) {
      handoff.run(`batch-r${id}`, id, `r${id}`, path, `/mnt/media${path}`);
    }
    expect(createOperationsRepository(db).listSourceProblems().map(problem => problem.title)).toEqual(["Same"]);
  });
});
