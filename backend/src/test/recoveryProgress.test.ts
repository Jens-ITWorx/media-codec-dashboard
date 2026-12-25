import { afterEach, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createRecoveryProgressService } from "../services/recoveryProgressService";
import { createQualityControlRepository } from "../repositories/qualityControlRepository";
import { createQualityRetryService } from "../services/qualityRetryService";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach(close => close()));
function fixture(count = 1) {
  const db = createDatabaseConnection(":memory:"); runMigrations(db); cleanup.push(() => db.close());
  const media = createMediaRepository(db);
  media.upsertMany(Array.from({ length: count }, (_, index) => ({ source: "radarr" as const, mediaType: "movie" as const, title: `Film ${index + 1}`, secondaryTitle: null,
    codecRaw: "HEVC", codecNormalized: "h265" as const, status: "non-av1" as const, resolution: "1080p", sizeBytes: 100000,
    path: `/Films/${index + 1}.mkv`, qualityProfile: "Bluray", externalMediaId: `${index + 1}`, updatedAt: "2026-10-11T10:00:00Z", lastImportedAt: "2026-10-10T10:00:00Z" })));
  function run(id: string, mediaId: number, state = "failed") {
    db.prepare(`INSERT INTO transcode_runs(external_run_id,media_id,source_path,state,source_size_bytes,source_imported_at,created_at,updated_at)
      VALUES (?,?,?, ?,100000,'2026-10-10T10:00:00Z','2026-10-11T11:00:00Z','2026-10-11T11:00:00Z')`).run(id, mediaId, `/Films/${mediaId}.mkv`, state);
  }
  for (let id = 1; id <= count; id++) {
    run(`old:${id}`, id);
    db.prepare(`INSERT INTO quality_recovery_requests(external_run_id,failed_run_id,media_id,source_path,source_size_bytes,source_imported_at,attempt,status,created_at)
      VALUES (?, ?, ?, ?,100000,'2026-10-10T10:00:00Z',1,'pending','2026-10-11T12:00:00Z')`).run(`recovery:${id}`, `old:${id}`, id, `/Films/${id}.mkv`);
  }
  const service = createRecoveryProgressService(db);
  function attempt(id: string, mediaId: number, number: number, status: string) {
    db.prepare(`INSERT INTO quality_retry_attempts(external_run_id,source_path,source_fingerprint,media_id,source_size_bytes,source_imported_at,attempt,status,reason,created_at)
      VALUES (?,?,'fingerprint',?,100000,'2026-10-10T10:00:00Z',?,?,'test','2026-10-11T13:00:00Z')`).run(id, `/Films/${mediaId}.mkv`, mediaId, number, status);
  }
  function queue(id: string, mediaId: number, status: string) {
    db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
      VALUES (?,?,'[]','submitted','2026-10-11T12:01:00Z','2026-10-11T12:01:00Z',?)`).run(id, id, id);
    db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,submitted_at)
      VALUES (?,?,?, ?,?,'films','Films',?,'2026-10-11T12:01:00Z')`).run(id, mediaId, id, `/Films/${mediaId}.mkv`, `/mnt/Films/${mediaId}.mkv`, status);
    run(id, mediaId, status === "processing" ? "processing" : "queued");
  }
  return { db, service, run, attempt, queue };
}

it("counts every one of 396 persistent requests with bounded detail and never treats their old failure as a new failure", () => {
  const { db, service } = fixture(396);
  const result = service.summary();
  expect(result.total).toBe(396);
  expect(result.counts.pending).toBe(396);
  expect(result.counts.failed).toBe(0);
  expect(result.items).toHaveLength(50);
  const all = createRecoveryProgressService(db).summary(true);
  expect(all).toMatchObject({ total: 396, counts: result.counts });
  expect(all.items).toHaveLength(396);
  const beforeRead = db.prepare("SELECT total_changes() AS totalChanges").get();
  createRecoveryProgressService(db).summary(true);
  expect(db.prepare("SELECT total_changes() AS totalChanges").get()).toEqual(beforeRead);
  expect(Object.values(result.counts).reduce((sum, count) => sum + count, 0)).toBe(396);
});

it("requires exact queue identity and generation for started/failed evidence, and excludes uncertain handoffs", () => {
  const { db, service, queue } = fixture();
  db.prepare("UPDATE quality_recovery_requests SET status='submitted'").run();
  queue("unrelated", 1, "failed");
  expect(service.summary().counts.submitted).toBe(1);
  service.bind("recovery:1", "new-queue");
  expect(service.summary().counts.submitted).toBe(1); // Binding alone is not delivery.
  queue("new-queue", 1, "processing");
  expect(service.summary().counts.processing).toBe(1);
  expect(createRecoveryProgressService(db).summary().counts.processing).toBe(1);
  db.prepare("UPDATE quality_recovery_requests SET status='indeterminate'").run();
  expect(service.summary().counts.indeterminate).toBe(1);
  db.prepare("UPDATE quality_recovery_requests SET status='submitted'").run();
  db.prepare("UPDATE tdarr_queue_items SET status='completed' WHERE external_run_id='new-queue'").run();
  expect(service.summary().counts.verifying).toBe(1); // Native complete is not QC success.
  db.prepare("UPDATE tdarr_queue_items SET status='failed' WHERE external_run_id='new-queue'").run();
  expect(service.summary().counts.failed).toBe(1);
  db.prepare("UPDATE transcode_runs SET source_size_bytes=123 WHERE external_run_id='new-queue'").run();
  expect(service.summary().counts.submitted).toBe(1);
});

it("does not reuse an older queue result when a released request is claimed for a different queue", () => {
  const { db, service, queue } = fixture();
  queue("previous-queue", 1, "failed");
  service.bind("recovery:1", "previous-queue");
  db.prepare("UPDATE quality_recovery_requests SET status='dispatching'").run();
  service.bind("recovery:1", "replacement-queue");
  expect(service.summary().counts.dispatching).toBe(1);
  db.prepare("UPDATE quality_recovery_requests SET status='submitted'").run();
  expect(service.summary().counts.submitted).toBe(1);
  expect(service.summary().counts.failed).toBe(0);
});

it("follows a confirmed recovery result through its bounded quality retry chain without assuming completed output passed QC", () => {
  const { db, service, run, attempt, queue } = fixture();
  run("result-1", 1); attempt("result-1", 1, 1, "pending");
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='result-1'").run();
  expect(service.summary().counts.pending).toBe(1);
  db.prepare("UPDATE quality_retry_attempts SET status='submitted'").run();
  service.bind("result-1", "retry-queue"); queue("retry-queue", 1, "processing");
  expect(service.summary().counts.processing).toBe(1);
  run("result-2", 1, "completed"); attempt("result-2", 1, 2, "finished");
  expect(service.summary().counts.verifying).toBe(1);
  db.prepare("UPDATE transcode_runs SET state='failed',preservation_reason='quality-size-tradeoff' WHERE external_run_id='result-2'").run();
  expect(service.summary().counts.retained).toBe(1);
  db.prepare("UPDATE transcode_runs SET preservation_reason=NULL WHERE external_run_id='result-2'").run();
  expect(service.summary().counts.failed).toBe(1);
});

it("separates source replacement from the directly confirmed output and rejects a stale result binding", () => {
  const { db, service, run, attempt } = fixture();
  run("result", 1, "completed"); attempt("result", 1, 1, "finished");
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='result'").run();
  db.prepare("UPDATE transcode_runs SET output_size_bytes=50000 WHERE external_run_id='result'").run();
  db.prepare("UPDATE media_items SET size_bytes=50000").run();
  expect(service.summary().counts.verifying).toBe(1);
  db.prepare("UPDATE media_items SET last_imported_at='2026-10-11T14:00:00Z'").run();
  expect(service.summary().counts.superseded).toBe(1);
  db.prepare("UPDATE media_items SET size_bytes=100000,last_imported_at='2026-10-10T10:00:00Z'").run();
  db.prepare("UPDATE quality_retry_attempts SET source_size_bytes=50000").run();
  expect(service.summary().counts.unknown).toBe(1);
});

it("reads a directly bound terminal recovery result without requiring a retry-plan row", () => {
  const { db, service, run, queue } = fixture();
  run("tdarr-flow:direct", 1, "completed");
  db.prepare("UPDATE transcode_runs SET created_at='2026-10-11T13:00:00Z',output_size_bytes=50000 WHERE external_run_id='tdarr-flow:direct'").run();
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='tdarr-flow:direct'").run();
  const before = db.prepare("SELECT total_changes() AS n").get();
  expect(service.summary().items[0]).toMatchObject({ outcome: "unknown", runId: null });
  expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
  queue("recovery-queue", 1, "completed");
  db.prepare("UPDATE tdarr_queue_items SET source_size_bytes=100000").run();
  service.bind("recovery:1", "recovery-queue");
  const quality = createQualityControlRepository(db);
  quality.recordTranscodeResult({ externalRunId: "tdarr-flow:direct", mediaId: 1, sourcePath: "/Films/1.mkv", sourceSizeBytes: 100000,
    sourceImportedAt: "2026-10-10T10:00:00Z", outputPath: "/Films/1.mkv", outputSizeBytes: 50000, outputCodec: "av1", outputGenerationKey: "direct-proof",
    state: "completed", completedAt: "2026-10-11T13:00:00Z",
    comparisons: [{ metric: "vmaf", model: "final", modelVersion: "1", meanScore: 96, threshold: 95, passed: true, evidenceScope: "sampled-aggregate", sampleCount: 5 }],
    validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } });
  db.prepare("UPDATE media_items SET size_bytes=50000,last_imported_at='2026-10-11T13:00:05Z'").run();
  const withProof = createRecoveryProgressService(db, { getVerifiedQueueCompletion: quality.getVerifiedQueueCompletion });
  expect(withProof.summary().items[0]).toMatchObject({ outcome: "completed", runId: "tdarr-flow:direct" });
  expect(service.summary().counts.completed).toBe(0); // No completion from legacy size/path evidence alone.
  db.prepare("UPDATE quality_recovery_requests SET result_run_id='missing-bound-result'").run();
  expect(withProof.summary().counts.completed).toBe(0); // QC cannot silently replace an inconsistent durable binding.
  db.prepare("UPDATE quality_recovery_requests SET status='submitted',result_run_id=NULL").run();
  expect(withProof.summary().counts.completed).toBe(1); // Durable admission + exact QC can reconcile a delayed plan result.
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='tdarr-flow:direct'").run();
  db.prepare("UPDATE stream_validations SET audio_passed=0 WHERE external_run_id='tdarr-flow:direct'").run();
  expect(withProof.summary().counts.completed).toBe(0);
  db.prepare("UPDATE media_items SET size_bytes=100000,last_imported_at='2026-10-10T10:00:00Z'").run();
  db.prepare("UPDATE transcode_runs SET state='failed',preservation_reason='quality-size-tradeoff' WHERE external_run_id='tdarr-flow:direct'").run();
  expect(service.summary().counts.retained).toBe(1);
  db.prepare("UPDATE transcode_runs SET preservation_reason=NULL WHERE external_run_id='tdarr-flow:direct'").run();
  expect(service.summary().counts.failed).toBe(1);
});

it("rejects older failures, absent direct results and mismatched direct result generations", () => {
  const { db, service, run } = fixture();
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='old:1'").run();
  expect(service.summary().counts.unknown).toBe(1);
  db.prepare("UPDATE quality_recovery_requests SET result_run_id='missing'").run();
  expect(service.summary().counts.unknown).toBe(1);
  run("other-old", 1);
  db.prepare("UPDATE quality_recovery_requests SET result_run_id='other-old'").run();
  expect(service.summary().counts.unknown).toBe(1);
  db.prepare("UPDATE transcode_runs SET created_at='2026-10-11T13:00:00Z',source_imported_at='changed' WHERE external_run_id='other-old'").run();
  expect(service.summary().counts.unknown).toBe(1);
});

it("verifies a terminal retry output through its preceding dispatch plan after Arr records a new import", () => {
  const { db, service, run, attempt, queue } = fixture();
  run("result-1", 1); attempt("result-1", 1, 1, "finished");
  run("result-2", 1, "completed"); attempt("result-2", 1, 2, "finished");
  db.prepare("UPDATE quality_recovery_requests SET status='finished',result_run_id='result-1'").run();
  db.prepare("UPDATE transcode_runs SET output_size_bytes=50000 WHERE external_run_id='result-2'").run();
  db.prepare("UPDATE media_items SET size_bytes=50000,last_imported_at='2026-10-11T14:00:00Z'").run();
  queue("retry-queue", 1, "completed");
  db.prepare("UPDATE tdarr_queue_items SET source_size_bytes=100000").run();
  const called: string[] = [];
  const withProof = createRecoveryProgressService(db, { getVerifiedQueueCompletion: input => {
    called.push(input.externalRunId);
    return input.externalRunId === "retry-queue" ? { reporterRunId: "result-2", route: "import" as const, completedAt: "2026-10-03T00:00:00Z" } : null;
  } });
  expect(withProof.summary().counts.completed).toBe(0);
  service.bind("result-1", "retry-queue");
  expect(withProof.summary().items[0]).toMatchObject({ outcome: "completed", runId: "result-2" });
  expect(called).toEqual(["retry-queue"]);
  db.prepare("UPDATE transcode_runs SET source_imported_at='wrong-generation' WHERE external_run_id='retry-queue'").run();
  expect(withProof.summary().counts.completed).toBe(0);
});

it.each([
  { score: 90, passed: false, audio: false, decision: "review", imported: false, outcome: "failed" },
  { score: 96, passed: false, audio: true, decision: "finished", imported: false, outcome: "failed" },
  { score: 96, passed: true, audio: false, decision: "review", imported: false, outcome: "failed" },
  { score: 96, passed: true, audio: true, decision: "finished", imported: false, outcome: "verifying" },
  { score: 96, passed: true, audio: true, decision: "finished", imported: true, outcome: "completed" },
])("gates the actual retry writer's completed report on QC and current output proof: %j", evidence => {
  const { db, service, queue } = fixture();
  const quality = createQualityControlRepository(db);
  const retries = createQualityRetryService(db, quality);
  expect(retries.dispatch("recovery:1")).toBe(true);
  retries.delivery("recovery:1", "submitted");
  const fingerprint = "a".repeat(64);
  const plan = retries.plan("/Films/1.mkv", fingerprint, 100000, true);
  queue("actual-admission", 1, "completed");
  db.prepare("UPDATE tdarr_queue_items SET source_size_bytes=100000").run();
  service.bind("recovery:1", "actual-admission");
  retries.record({ externalRunId: "tdarr-flow:failed-qc", mediaId: 1, sourcePath: "/Films/1.mkv", sourceSizeBytes: 100000,
    sourceImportedAt: "2026-10-10T10:00:00Z", outputPath: "/Films/1.mkv", outputSizeBytes: 50000, outputCodec: "av1", outputGenerationKey: "failed-qc",
    cq: 30, state: "completed", completedAt: "2026-10-11T13:00:00Z",
    qualityRetry: { sourceFingerprint: fingerprint, attempt: plan.attempt, parentRunId: plan.parentRunId },
    comparisons: [{ metric: "vmaf", model: "final", modelVersion: "1", meanScore: evidence.score, threshold: 95, passed: evidence.passed, evidenceScope: "sampled-aggregate", sampleCount: 5 }],
    validation: { hdrMetadataPassed: true, audioPassed: evidence.audio, subtitlesPassed: true, containerPassed: true } });
  expect(retries.list()[0]?.status).toBe(evidence.decision);
  expect(retries.recoveries()[0]).toMatchObject({ status: "finished", result_run_id: "tdarr-flow:failed-qc" });
  if (evidence.imported) db.prepare("UPDATE media_items SET size_bytes=50000,last_imported_at='2026-10-11T13:00:05Z'").run();
  const progress = createRecoveryProgressService(db, { getVerifiedQueueCompletion: quality.getVerifiedQueueCompletion });
  const before = db.prepare("SELECT total_changes() AS n").get();
  expect(progress.summary().counts.completed).toBe(evidence.outcome === "completed" ? 1 : 0);
  expect(progress.summary().items[0]?.outcome).toBe(evidence.outcome);
  expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(before);
});

it("reuses the projection while nothing was written and derives it again after any write", () => {
  const { db, service } = fixture(3);
  const first = service.summary(true);
  const again = service.summary(true);
  expect(again.items.every((item, index) => item === first.items[index])).toBe(true);
  expect(again.counts).toEqual(first.counts);
  db.prepare("UPDATE quality_recovery_requests SET status='superseded' WHERE external_run_id='recovery:2'").run();
  const changed = service.summary(true);
  expect(changed.counts.superseded).toBe(1);
  expect(changed.counts.pending).toBe(2);
  expect(changed.items.find((item) => item.requestId === "recovery:2")?.outcome).toBe("superseded");
});

it("keeps its projection while the queue poll only rewrites check times, and recomputes on any read column", () => {
  const { db, service, queue } = fixture();
  db.prepare("UPDATE quality_recovery_requests SET status='submitted'").run();
  queue("polled", 1, "processing");
  service.bind("recovery:1", "polled");
  const first = service.summary(true).items[0];
  expect(first?.outcome).toBe("processing");
  // What refreshActive and recordTranscodeResult write for an unchanged handoff on every 30 s poll.
  db.prepare("UPDATE tdarr_queue_items SET last_checked_at='2026-10-11T12:30:00Z', tdarr_status='Processing', error=NULL WHERE external_run_id='polled'").run();
  db.prepare("UPDATE transcode_runs SET state=state, updated_at='2026-10-11T12:30:00Z' WHERE external_run_id='polled'").run();
  expect(service.summary(true).items[0]).toBe(first);
  db.prepare("UPDATE tdarr_queue_items SET status='failed', last_checked_at='2026-10-11T12:31:00Z' WHERE external_run_id='polled'").run();
  expect(service.summary(true).items[0]?.outcome).toBe("failed");
  db.prepare("UPDATE media_items SET title='Renamed'").run();
  expect(service.summary(true).items[0]?.title).toBe("Renamed");
});

it("never keeps a projection built inside a transaction that is rolled back", () => {
  const { db, service } = fixture();
  expect(service.summary().counts.pending).toBe(1);
  expect(() => db.transaction(() => {
    db.prepare("UPDATE quality_recovery_requests SET status='indeterminate'").run();
    expect(service.summary().counts.indeterminate).toBe(1);
    throw new Error("rollback");
  })()).toThrow("rollback");
  expect(service.summary().counts.pending).toBe(1);
});
