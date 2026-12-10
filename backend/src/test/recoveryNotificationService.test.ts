import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createRecoveryNotificationService } from "../services/recoveryNotificationService";
import { createRecoveryProgressService, type RecoveryProgressItem } from "../services/recoveryProgressService";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach(close => close()));

function database() {
  const db = createDatabaseConnection(":memory:");
  runMigrations(db);
  cleanup.push(() => db.close());
  return db;
}

function progressItem(requestId: string, outcome: RecoveryProgressItem["outcome"], runId: string | null): RecoveryProgressItem {
  return { requestId, mediaId: null, title: requestId, sourcePath: `/Films/${requestId}.mkv`, createdAt: "2026-10-18T00:00:00.000Z", outcome, runId };
}

describe("durable recovery transition notifications", () => {
  it("baselines first-seen historical terminal requests without notifying after restart", () => {
    const db = database();
    const operations = createOperationsRepository(db);
    const items = [progressItem("old-failure", "failed", "old-run"), progressItem("old-success", "completed", "old-success-run")];
    const observer = createRecoveryNotificationService(db, { snapshot: () => ({ items }), notifications: operations, now: () => "2026-10-18T01:00:00.000Z" });

    expect(observer.publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(createRecoveryNotificationService(db, { snapshot: () => ({ items }), notifications: operations }).publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(operations.listNotifications()).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS count FROM recovery_notification_state").get()).toEqual({ count: 2 });
  });

  it("notifies a new request first observed terminal after it completed between polls", () => {
    const db = database();
    const operations = createOperationsRepository(db);
    let at = "2026-10-18T01:00:00.000Z";
    let items: RecoveryProgressItem[] = [];
    const observer = createRecoveryNotificationService(db, { snapshot: () => ({ items }), notifications: operations, now: () => at });

    expect(observer.publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    at = "2026-10-18T01:00:30.000Z";
    items = [{ ...progressItem("short-lived", "completed", "verified-run"), createdAt: "2026-10-18T01:00:10.000Z" }];
    expect(observer.publish()).toEqual({ completed: 1, retained: 0, failed: 0 });
    expect(operations.listNotifications() as Array<{ kind: string }>).toMatchObject([{ kind: "recovery-completed" }]);
    expect(observer.publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(operations.listNotifications()).toHaveLength(1);
  });

  it("groups repeated failed transitions and keeps retained work distinct from successful encodes", () => {
    const db = database();
    const operations = createOperationsRepository(db);
    let items = [progressItem("failed-a", "pending", null), progressItem("failed-b", "pending", null), progressItem("retained-c", "pending", null)];
    const observer = createRecoveryNotificationService(db, { snapshot: () => ({ items }), notifications: operations });
    observer.publish();

    items = [progressItem("failed-a", "failed", "failed-run-a"), progressItem("failed-b", "failed", "failed-run-b"), progressItem("retained-c", "retained", "retained-run")];
    expect(observer.publish()).toEqual({ completed: 0, retained: 1, failed: 2 });
    const notifications = operations.listNotifications(10) as Array<{ kind: string; title: string; message: string }>;
    expect(notifications).toHaveLength(2);
    expect(notifications.find(item => item.kind === "recovery-failed")).toMatchObject({ title: "Herstel vraagt opnieuw aandacht", message: expect.stringContaining("2 hersteltaken zijn opnieuw mislukt") });
    expect(notifications.find(item => item.kind === "recovery-retained")).toMatchObject({ title: "Herstelde bronnen bewust behouden", message: expect.stringContaining("telt niet als geslaagde omzetting") });
    expect(observer.publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(operations.listNotifications(10)).toHaveLength(2);
  });

  it("rolls notification and observer state back together when delivery fails", () => {
    const db = database();
    const operations = createOperationsRepository(db);
    let items = [progressItem("recovery", "pending", null)];
    const snapshot = () => ({ items });
    const observer = createRecoveryNotificationService(db, {
      snapshot,
      notifications: { addNotification(input) { operations.addNotification(input); throw new Error("simulated notification failure"); } },
    });
    observer.publish();
    items = [progressItem("recovery", "completed", "verified-run")];

    expect(() => observer.publish()).toThrow("simulated notification failure");
    expect(db.prepare("SELECT outcome,run_id AS runId FROM recovery_notification_state WHERE request_id='recovery'").get()).toEqual({ outcome: "pending", runId: null });
    expect(operations.listNotifications()).toEqual([]);

    expect(createRecoveryNotificationService(db, { snapshot, notifications: operations }).publish()).toEqual({ completed: 1, retained: 0, failed: 0 });
    expect(operations.listNotifications()).toHaveLength(1);
  });

  it("notifies completion only after existing-generation quality proof verifies, and remains idempotent across restarts", () => {
    const db = database();
    createMediaRepository(db).upsertMany([{ source: "radarr", mediaType: "movie", title: "Recovered film", secondaryTitle: null,
      codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 100000,
      path: "/Films/recovered.mkv", qualityProfile: "Bluray", externalMediaId: "recovered-1", updatedAt: "2026-10-18T00:00:00.000Z", lastImportedAt: "2026-10-18T00:00:00.000Z" }]);
    const media = db.prepare("SELECT id FROM media_items WHERE path='/Films/recovered.mkv'").get() as { id: number };
    db.prepare(`INSERT INTO transcode_runs(external_run_id,media_id,source_path,state,source_size_bytes,source_imported_at,created_at,updated_at)
      VALUES ('failed-original',?,'/Films/recovered.mkv','failed',100000,'2026-10-18T00:00:00.000Z','2026-10-18T00:01:00.000Z','2026-10-18T00:01:00.000Z')`).run(media.id);
    db.prepare(`INSERT INTO quality_recovery_requests(external_run_id,failed_run_id,media_id,source_path,source_size_bytes,source_imported_at,attempt,status,created_at)
      VALUES ('recovery-plan','failed-original',?,'/Films/recovered.mkv',100000,'2026-10-18T00:00:00.000Z',1,'pending','2026-10-18T00:02:00.000Z')`).run(media.id);
    const quality = createQualityControlRepository(db);
    const progress = createRecoveryProgressService(db, { getVerifiedQueueCompletion: quality.getVerifiedQueueCompletion });
    const operations = createOperationsRepository(db);
    const observer = createRecoveryNotificationService(db, { snapshot: () => progress.summary(true), notifications: operations });
    observer.publish(); // First observation is a baseline.

    db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
      VALUES ('batch','hash','[]','submitted','2026-10-18T00:03:00.000Z','2026-10-18T00:03:00.000Z','key')`).run();
    db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,submitted_at,source_size_bytes)
      VALUES ('batch',?,'recovery-queue','/Films/recovered.mkv','/mnt/Films/recovered.mkv','films','Films','completed','2026-10-18T00:03:00.000Z',100000)`).run(media.id);
    db.prepare(`INSERT INTO transcode_runs(external_run_id,media_id,source_path,state,source_size_bytes,source_imported_at,created_at,updated_at)
      VALUES ('recovery-queue',?,'/Films/recovered.mkv','completed',100000,'2026-10-18T00:00:00.000Z','2026-10-18T00:03:00.000Z','2026-10-18T00:03:00.000Z')`).run(media.id);
    db.prepare("UPDATE quality_recovery_requests SET status='submitted' WHERE external_run_id='recovery-plan'").run();
    progress.bind("recovery-plan", "recovery-queue");
    db.prepare(`INSERT INTO transcode_runs(external_run_id,media_id,source_path,output_path,source_size_bytes,source_imported_at,output_size_bytes,output_codec,output_generation_key,state,created_at,completed_at,updated_at)
      VALUES ('tdarr-flow:recovered',?,'/Films/recovered.mkv','/Films/recovered.mkv',100000,'2026-10-18T00:00:00.000Z',50000,'av1','generation-1','completed','2026-10-18T00:04:00.000Z','2026-10-18T00:04:00.000Z','2026-10-18T00:04:00.000Z')`).run(media.id);
    expect(progress.summary(true).counts.verifying).toBe(1);
    expect(observer.publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(operations.listNotifications()).toEqual([]);

    quality.recordTranscodeResult({ externalRunId: "tdarr-flow:recovered", mediaId: media.id, sourcePath: "/Films/recovered.mkv", sourceSizeBytes: 100000,
      sourceImportedAt: "2026-10-18T00:00:00.000Z", outputPath: "/Films/recovered.mkv", outputSizeBytes: 50000, outputCodec: "av1", outputGenerationKey: "generation-1",
      state: "completed", completedAt: "2026-10-18T00:04:00.000Z",
      comparisons: [{ metric: "vmaf", model: "final", modelVersion: "1", meanScore: 96, threshold: 95, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5 }],
      validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } });
    db.prepare("UPDATE media_items SET size_bytes=50000,last_imported_at='2026-10-18T00:04:05.000Z' WHERE id=?").run(media.id);
    expect(progress.summary(true).items[0]).toMatchObject({ outcome: "completed", runId: "tdarr-flow:recovered" });
    const beforeRead = db.prepare("SELECT total_changes() AS totalChanges").get();
    progress.summary(true);
    expect(db.prepare("SELECT total_changes() AS totalChanges").get()).toEqual(beforeRead);
    expect(observer.publish()).toEqual({ completed: 1, retained: 0, failed: 0 });
    const events = operations.listNotifications() as Array<{ kind: string }>;
    expect(events.map(notification => notification.kind)).toEqual(["recovery-completed"]);
    expect(createRecoveryNotificationService(db, { snapshot: () => progress.summary(true), notifications: operations }).publish()).toEqual({ completed: 0, retained: 0, failed: 0 });
    expect(operations.listNotifications()).toHaveLength(1);
  });

  it("suppresses identical open notifications until acknowledgment", () => {
    const db = database();
    const operations = createOperationsRepository(db);
    const notification = { kind: "backlog-threshold", severity: "warning" as const, title: "Backlog threshold reached", message: "500 files", createdAt: "2026-10-18T00:00:00.000Z" };
    operations.addNotification(notification);
    operations.addNotification(notification);
    operations.addNotification(notification);
    expect(operations.listNotifications()).toHaveLength(1);
    operations.acknowledgeNotification(1, "2026-10-18T01:00:00.000Z");
    operations.addNotification({ ...notification, createdAt: "2026-10-18T02:00:00.000Z" });
    expect(operations.listNotifications()).toHaveLength(2);
    const events = operations.listNotifications() as Array<{ acknowledgedAt: string | null }>;
    expect(events.filter(item => item.acknowledgedAt === null)).toHaveLength(1);
  });
});
