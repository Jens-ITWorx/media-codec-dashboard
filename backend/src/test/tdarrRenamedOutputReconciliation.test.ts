import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityControlRepository, type TranscodeResultInput } from "../repositories/qualityControlRepository";
import { createTdarrQueueService } from "../services/tdarrQueueService";
import type { TdarrClient } from "../integrations/tdarrClient";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
function fixture() {
  const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
  const media = createMediaRepository(db), operations = createOperationsRepository(db);
  const quality = createQualityControlRepository(db, { mapAssessmentPath: path => path.replace(/^\/mnt\/media/, "") });
  const original = { externalMediaId: "1", source: "sonarr" as const, mediaType: "episode" as const, title: "Episode", secondaryTitle: "S01E01",
    path: "/Series/Episode.mp4", sizeBytes: 1000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
    qualityProfile: null, resolution: "720p", lastImportedAt: "2026-10-13T10:00:00Z", updatedAt: "2026-10-13T10:00:00Z" };
  media.upsertMany([original]); const id = media.listAll()[0]!.id;
  db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
    VALUES ('batch','test','[]','submitted','2026-10-13T11:00:00Z','2026-10-13T11:00:00Z','test')`).run();
  const client = { getFileStatus: vi.fn(async () => ({ status: "scanning", detail: "Waiting for Tdarr to index the file", codec: null })) } as unknown as TdarrClient;
  const service = createTdarrQueueService({ client, operationsRepository: operations, qualityControlRepository: quality });
  service.recordSubmission("batch", [{ id, path: original.path, title: "Episode", tdarrPath: `/mnt/media${original.path}`, libraryId: "tv", libraryName: "TV", indexed: true, tdarrDecision: "Queued" }], new Map([[id, 1000]]), new Map([[id, "h264"]]), new Map([[id, original.lastImportedAt]]), "2026-10-13T11:00:00Z");
  const reporter: TranscodeResultInput = { externalRunId: "tdarr-flow:proof", mediaId: id, sourcePath: original.path, sourceSizeBytes: 1000,
    sourceImportedAt: original.lastImportedAt, outputPath: "/mnt/media/Series/Episode.mkv", outputSizeBytes: 800, outputCodec: "av1",
    outputGenerationKey: "proof", state: "completed", completedAt: "2026-10-13T11:05:00Z",
    comparisons: [{ metric: "vmaf", model: "final", modelVersion: "1", meanScore: 96, threshold: 95, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5 }],
    validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } };
  quality.recordTranscodeResult(reporter);
  media.upsertMany([{ ...original, path: "/Series/Episode.mkv", sizeBytes: 800, lastImportedAt: "2026-10-13T11:05:05Z" }]);
  return { db, media, original, operations, quality, reporter, service, id };
}
describe("renamed output admission reconciliation", () => {
  it("closes the original MP4 admission from the exact verified MKV reporter without queue writes", async () => {
    const { service, operations, quality, id, db } = fixture();
    const before = db.prepare("SELECT * FROM transcode_runs ORDER BY external_run_id").all();
    const beforeWorkflow = quality.listWorkflow();
    await service.refreshActive();
    expect(operations.listActiveTdarrQueueItems()).toHaveLength(0);
    expect(service.list()[0]).toMatchObject({ status: "completed", terminalOutcome: "completed" });
    expect(quality.getTranscodeRunState(`tdarr:batch:${id}`)).toBe("queued");
    expect(db.prepare("SELECT * FROM transcode_runs ORDER BY external_run_id").all()).toEqual(before);
    expect(createQualityControlRepository(db, { mapAssessmentPath: path => path.replace(/^\/mnt\/media/, "") }).listWorkflow()).toEqual(beforeWorkflow);
    expect(db.prepare("SELECT COUNT(*) AS count FROM transcode_runs WHERE state='completed'").get()).toEqual({ count: 1 });
    await service.refreshActive(); expect(operations.listActiveTdarrQueueItems()).toHaveLength(0);
  });
  it.each(["old-result", "invalid-completion", "wrong-import", "wrong-size", "wrong-output", "old-output-import", "failed-validation", "failed-comparison", "missing-import", "ambiguous", "missing-proof"])("keeps admission closed to new work for %s", async variant => {
    const { db, service, reporter, quality } = fixture();
    if (variant === "old-result") db.prepare("UPDATE transcode_runs SET completed_at='2026-10-12T00:00:00Z' WHERE external_run_id=?").run(reporter.externalRunId);
    if (variant === "invalid-completion") db.prepare("UPDATE transcode_runs SET completed_at='invalid' WHERE external_run_id=?").run(reporter.externalRunId);
    if (variant === "wrong-import") db.prepare("UPDATE transcode_runs SET source_imported_at='other' WHERE external_run_id=?").run(reporter.externalRunId);
    if (variant === "wrong-size") db.prepare("UPDATE transcode_runs SET source_size_bytes=999 WHERE external_run_id=?").run(reporter.externalRunId);
    if (variant === "wrong-output") db.prepare("UPDATE media_items SET size_bytes=801").run();
    if (variant === "old-output-import") db.prepare("UPDATE media_items SET last_imported_at='2026-10-13T10:00:00Z'").run();
    if (variant === "failed-validation") db.prepare("UPDATE stream_validations SET audio_passed=0").run();
    if (variant === "failed-comparison") db.prepare("UPDATE quality_comparisons SET mean_score=94").run();
    if (variant === "missing-import") db.prepare("UPDATE transcode_runs SET source_imported_at=NULL").run();
    if (variant === "ambiguous") quality.recordTranscodeResult({ ...reporter, externalRunId: "tdarr-flow:duplicate" });
    if (variant === "missing-proof") db.prepare("DELETE FROM stream_validations").run();
    await service.refreshActive();
    expect(service.list()[0]?.status).toBe("scanning");
  });
});
