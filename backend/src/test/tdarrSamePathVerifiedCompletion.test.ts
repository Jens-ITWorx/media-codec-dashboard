import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityControlRepository, type TranscodeResultInput } from "../repositories/qualityControlRepository";
import { createOperationsRouter, type OperationsRouteDeps } from "../routes/operations";
import { createTdarrQueueService } from "../services/tdarrQueueService";
import type { TdarrClient, TdarrObservedStatus } from "../integrations/tdarrClient";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const notifyFailure: TdarrObservedStatus = { status: "failed", detail: "Transcode error", codec: null };

// Mirrors queue 4441: same-path MKV replacement, Sonarr keeps dateAdded, sync sees AV1 + output size later.
function fixture(observed: TdarrObservedStatus = notifyFailure) {
  const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
  const media = createMediaRepository(db), operations = createOperationsRepository(db);
  const quality = createQualityControlRepository(db, { mapAssessmentPath: path => path.replace(/^\/mnt\/media/, "") });
  const original = { externalMediaId: "1", source: "sonarr" as const, mediaType: "episode" as const, title: "Lisa", secondaryTitle: "S01E11",
    path: "/Series/Lisa/Lisa - S01E11.mkv", sizeBytes: 1000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
    qualityProfile: null, resolution: "1080p", lastImportedAt: "2026-09-15T21:07:46Z", updatedAt: "2026-09-15T21:10:00Z" };
  media.upsertMany([original]); const id = media.listAll()[0]!.id;
  db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
    VALUES ('batch','test','[]','submitted','2026-10-18T22:40:00Z','2026-10-18T22:40:00Z','test')`).run();
  const client = { getFileStatus: vi.fn(async () => observed) } as unknown as TdarrClient;
  const service = createTdarrQueueService({ client, operationsRepository: operations, qualityControlRepository: quality, now: () => "2026-10-21T22:00:00.000Z" });
  service.recordSubmission("batch", [{ id, path: original.path, title: "Lisa", tdarrPath: `/mnt/media${original.path}`, libraryId: "tv", libraryName: "TV", indexed: true, tdarrDecision: "Queued" }], new Map([[id, 1000]]), new Map([[id, "h264"]]), new Map([[id, original.lastImportedAt]]), "2026-10-18T22:40:09.461Z");
  const reporter: TranscodeResultInput = { externalRunId: "tdarr-flow:proof", mediaId: id, sourcePath: original.path, sourceSizeBytes: 1000,
    sourceImportedAt: original.lastImportedAt, outputPath: `/mnt/media${original.path}`, outputSizeBytes: 800, outputCodec: "av1",
    outputGenerationKey: "proof", state: "completed", completedAt: "2026-10-18T22:45:30.435Z",
    comparisons: [{ metric: "vmaf", model: "final", modelVersion: "1", meanScore: 96.29, threshold: 95, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5 }],
    validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } };
  quality.recordTranscodeResult(reporter);
  media.upsertMany([{ ...original, sizeBytes: 800, codecRaw: "AV1", codecNormalized: "av1" as const, status: "av1" as const, updatedAt: "2026-10-19T10:22:11.116Z" }]);
  const queueId = operations.listTdarrQueueItems()[0]!.id;
  return { db, operations, quality, reporter, service, id, queueId };
}

function admittedProbe(quality: ReturnType<typeof createQualityControlRepository>, operations: ReturnType<typeof createOperationsRepository>) {
  return quality.getVerifiedQueueCompletion(operations.listTdarrQueueItems()[0]!);
}

describe("same-path verified completion proof", () => {
  it("accepts an in-place AV1 replacement observed by a later library sync", () => {
    const { quality, operations } = fixture();
    expect(admittedProbe(quality, operations)).toEqual({ reporterRunId: "tdarr-flow:proof", route: "same-path-sync", completedAt: "2026-10-18T22:45:30.435Z" });
  });

  it.each(["sync-before-completion", "changed-import", "not-av1", "wrong-size", "other-path", "missing-import"])("rejects %s", variant => {
    const { db, quality, operations } = fixture();
    if (variant === "sync-before-completion") db.prepare("UPDATE media_items SET updated_at='2026-10-18T22:45:00Z'").run();
    if (variant === "changed-import") db.prepare("UPDATE media_items SET last_imported_at='2026-10-01T00:00:00Z'").run();
    if (variant === "not-av1") db.prepare("UPDATE media_items SET codec_normalized='h265'").run();
    if (variant === "wrong-size") db.prepare("UPDATE media_items SET size_bytes=801").run();
    if (variant === "other-path") {
      db.prepare("UPDATE transcode_runs SET output_path='/mnt/media/Series/Lisa/Lisa - S01E11 [AV1].mkv' WHERE external_run_id='tdarr-flow:proof'").run();
      db.prepare("UPDATE media_items SET path='/Series/Lisa/Lisa - S01E11 [AV1].mkv'").run();
    }
    if (variant === "missing-import") db.prepare("UPDATE media_items SET last_imported_at=NULL").run();
    expect(admittedProbe(quality, operations)).toBeNull();
  });

  it("closes an active native failure through the same-path route during refresh", async () => {
    const { service } = fixture();
    await service.refreshActive();
    expect(service.list()[0]).toMatchObject({ status: "completed", terminalOutcome: "completed" });
    expect(service.list()[0]!.tdarrStatus).toContain("op hetzelfde pad vervangen");
  });
});

describe("bounded terminal reconciliation", () => {
  async function terminalFixture(observed?: TdarrObservedStatus) {
    const value = fixture(observed);
    // Reproduce the historical terminal row: refreshed as failed before this route existed.
    value.db.prepare("UPDATE tdarr_queue_items SET status='failed', terminal_outcome='failed', tdarr_status='Transcode error', last_checked_at='2026-10-18T22:45:39.429Z'").run();
    return value;
  }

  it("previews without writes and applies only the queue row", async () => {
    const { service, queueId, db, operations } = await terminalFixture();
    const runsBefore = db.prepare("SELECT * FROM transcode_runs ORDER BY external_run_id").all();
    const mediaBefore = db.prepare("SELECT * FROM media_items").all();
    const preview = service.reconcileVerifiedCompletion!(queueId, "preview");
    expect(preview).toMatchObject({ result: "eligible", reporterRunId: "tdarr-flow:proof", route: "same-path-sync",
      before: { status: "failed", terminalOutcome: "failed", tdarrStatus: "Transcode error" },
      after: { status: "completed", terminalOutcome: "completed" } });
    expect(operations.findTdarrQueueItem(queueId)).toMatchObject({ status: "failed", terminalOutcome: "failed" });
    const applied = service.reconcileVerifiedCompletion!(queueId, "apply");
    expect(applied.result).toBe("applied");
    const row = operations.findTdarrQueueItem(queueId)!;
    expect(row).toMatchObject({ status: "completed", terminalOutcome: "completed", lastCheckedAt: "2026-10-21T22:00:00.000Z", error: null });
    expect(row.tdarrStatus).toContain("Let op");
    expect(row.tdarrStatus).toContain("Transcode error");
    expect(db.prepare("SELECT * FROM transcode_runs ORDER BY external_run_id").all()).toEqual(runsBefore);
    expect(db.prepare("SELECT * FROM media_items").all()).toEqual(mediaBefore);
    expect(service.reconcileVerifiedCompletion!(queueId, "apply")).toMatchObject({ result: "already-reconciled" });
  });

  it("refuses rows without exact proof, retained rows and active rows", async () => {
    const noProof = await terminalFixture();
    noProof.db.prepare("UPDATE media_items SET updated_at='2026-10-18T22:00:00Z'").run();
    expect(noProof.service.reconcileVerifiedCompletion!(noProof.queueId, "apply")).toMatchObject({ result: "ineligible" });
    expect(noProof.operations.findTdarrQueueItem(noProof.queueId)).toMatchObject({ status: "failed", terminalOutcome: "failed" });

    const retained = await terminalFixture();
    retained.db.prepare("UPDATE tdarr_queue_items SET terminal_outcome='retained'").run();
    expect(retained.service.reconcileVerifiedCompletion!(retained.queueId, "apply")).toMatchObject({ result: "ineligible" });

    const active = fixture({ status: "processing", detail: "Bezig", codec: null });
    expect(active.service.reconcileVerifiedCompletion!(active.queueId, "apply")).toMatchObject({ result: "ineligible" });
    expect(active.operations.findTdarrQueueItem(active.queueId)?.terminalOutcome).toBeNull();
    expect(active.service.reconcileVerifiedCompletion!(999, "preview")).toEqual({ result: "not-found" });
  });

  it("refuses a genuine earlier failure whose proof belongs to a later retry", async () => {
    const failedEarlier = await terminalFixture();
    failedEarlier.db.prepare("UPDATE tdarr_queue_items SET last_checked_at='2026-10-18T22:41:00Z'").run();
    expect(failedEarlier.service.reconcileVerifiedCompletion!(failedEarlier.queueId, "preview")).toMatchObject({ result: "ineligible", reason: expect.stringContaining("latere poging") });

    const retried = await terminalFixture();
    retried.db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
      VALUES ('retry','retry-hash','[]','submitted','2026-10-18T22:42:00Z','2026-10-18T22:42:00Z','retry')`).run();
    retried.db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,source_size_bytes,source_codec,status,submitted_at)
      SELECT 'retry',media_id,external_run_id||':retry',source_path,tdarr_path,tdarr_library_id,tdarr_library_name,source_size_bytes,source_codec,'queued','2026-10-18T22:42:00Z' FROM tdarr_queue_items WHERE id=?`).run(retried.queueId);
    expect(retried.service.reconcileVerifiedCompletion!(retried.queueId, "apply")).toMatchObject({ result: "ineligible" });
    expect(retried.operations.findTdarrQueueItem(retried.queueId)).toMatchObject({ status: "failed", terminalOutcome: "failed" });
  });

  it("lists only eligible rows read-only and drops them once reconciled or disproven", async () => {
    const { service, queueId, db, operations } = await terminalFixture();
    const before = db.prepare("SELECT * FROM tdarr_queue_items").all();
    const listed = service.listVerifiedCompletionCandidates!();
    expect(listed).toMatchObject({ scanned: 1, candidates: [{ id: queueId, title: "Lisa", secondaryTitle: "S01E11", reporterRunId: "tdarr-flow:proof", route: "same-path-sync" }] });
    expect(db.prepare("SELECT * FROM tdarr_queue_items").all()).toEqual(before);
    expect(operations.listIntegrationAudit(10)).toHaveLength(0);
    service.reconcileVerifiedCompletion!(queueId, "apply");
    expect(service.listVerifiedCompletionCandidates!()).toEqual({ scanned: 0, candidates: [] });

    const retry = await terminalFixture();
    retry.db.prepare("UPDATE tdarr_queue_items SET last_checked_at='2026-10-18T22:41:00Z'").run();
    expect(retry.service.listVerifiedCompletionCandidates!()).toEqual({ scanned: 1, candidates: [] });
  });

  it("leaves rows a later handoff already resolved out of the candidate list", async () => {
    const { service, queueId, db } = await terminalFixture();
    db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
      VALUES ('later','later-hash','[]','submitted','2026-10-20T00:00:00Z','2026-10-20T00:00:00Z','later')`).run();
    db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,terminal_outcome,submitted_at)
      SELECT 'later',media_id,external_run_id||':later',source_path,tdarr_path,tdarr_library_id,tdarr_library_name,'failed','retained','2026-10-20T00:00:00Z' FROM tdarr_queue_items WHERE id=?`).run(queueId);
    expect(service.listVerifiedCompletionCandidates!().candidates).toEqual([]);
  });

  it("exposes a read-only preview and a confirmed, audited apply route", async () => {
    const { service, queueId, operations } = await terminalFixture();
    const app = express(); app.use(express.json());
    app.use("/api/operations", createOperationsRouter({ repository: operations, tdarr: { client: {} as TdarrClient, queueService: service } } as unknown as OperationsRouteDeps));
    const preview = await request(app).get(`/api/operations/tdarr/queue/${queueId}/verified-completion`);
    expect(preview.status).toBe(200); expect(preview.body.result).toBe("eligible");
    expect((await request(app).post(`/api/operations/tdarr/queue/${queueId}/verified-completion`).send({})).status).toBe(400);
    expect((await request(app).post(`/api/operations/tdarr/queue/${queueId}/verified-completion`).send({ confirm: "CONFIRM_VERIFIED_COMPLETION", extra: 1 })).status).toBe(400);
    expect(operations.listIntegrationAudit(10)).toHaveLength(0);
    const applied = await request(app).post(`/api/operations/tdarr/queue/${queueId}/verified-completion`).send({ confirm: "CONFIRM_VERIFIED_COMPLETION" });
    expect(applied.status).toBe(200); expect(applied.body.result).toBe("applied");
    expect(operations.listIntegrationAudit(10)[0]).toMatchObject({ action: "reconcile-verified-completion", itemCount: 1, status: "submitted" });
    const again = await request(app).post(`/api/operations/tdarr/queue/${queueId}/verified-completion`).send({ confirm: "CONFIRM_VERIFIED_COMPLETION" });
    expect(again.body.result).toBe("already-reconciled"); expect(operations.listIntegrationAudit(10)).toHaveLength(1);
    expect((await request(app).get("/api/operations/tdarr/queue/verified-completion-candidates")).body).toEqual({ scanned: 0, candidates: [] });
    expect((await request(app).post("/api/operations/tdarr/queue/verified-completion-candidates")).status).toBe(404);
    expect((await request(app).get("/api/operations/tdarr/queue/999/verified-completion")).status).toBe(404);
    expect((await request(app).get("/api/operations/tdarr/queue/abc/verified-completion")).status).toBe(400);
  });
});
