import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { decideQualityRetry } from "../domain/qualityRetry";
import { classifyPreservation } from "../domain/preservation";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createQualityControlRepository, type TranscodeResultInput } from "../repositories/qualityControlRepository";
import { createQualityRetryService } from "../services/qualityRetryService";

const base = { metric: "vmaf" as const, score: 92.3, cq: 42, outputPercent: 42, attempt: 1, validationPassed: true };
describe("bounded quality decisions", () => {
  it("raises quality by reducing CQ and converges without reducing the target", () => {
    expect(decideQualityRetry(base)).toMatchObject({ status: "pending", nextCq: 40 });
    expect(decideQualityRetry({ ...base, cq: 40, score: 94.6, attempt: 2 })).toMatchObject({ status: "pending", nextCq: 39 });
    expect(decideQualityRetry({ ...base, cq: 39, score: 95.1, attempt: 3 })).toMatchObject({ status: "finished", nextCq: null });
    expect(decideQualityRetry({ ...base, score: 94.99, stagnantAttempts: 1 })).toMatchObject({ status: "pending" });
    expect(decideQualityRetry({ ...base, outputPercent: 99.9 })).toMatchObject({ status: "pending" });
    expect(decideQualityRetry({ ...base, outputPercent: 99.9, score: 95.1 })).toMatchObject({ status: "finished" });
  });
  it.each([
    [{ score: 51.324 }, "review"], [{ outputPercent: 100 }, "retained"], [{ outputPercent: 110 }, "retained"],
    [{ validationPassed: false, score: 98 }, "review"], [{ attempt: 6 }, "retained"], [{ cq: 18 }, "retained"], [{ cq: 17 }, "review"],
    [{ score: NaN }, "review"], [{ cq: Infinity }, "review"], [{ stagnantAttempts: 2 }, "review"],
    [{ stagnantAttempts: 3 }, "review"], [{ attempt: 0 }, "review"], [{ outputPercent: 0 }, "review"],
  ] as const)("stops for %j", (change, status) => expect(decideQualityRetry({ ...base, ...change }).status).toBe(status));
  it("uses the HDR metric's own scale and a hard CQ floor", () => {
    expect(decideQualityRetry({ ...base, metric: "xpsnr", score: 40.8 })).toMatchObject({ status: "pending", nextCq: 41 });
    expect(decideQualityRetry({ ...base, metric: "xpsnr", score: 35 })).toMatchObject({ status: "review" });
    expect(decideQualityRetry({ ...base, cq: 19 })).toMatchObject({ nextCq: 18 });
    expect(decideQualityRetry({ ...base, attempt: 2 }, 2)).toMatchObject({ status: "retained" });
  });
});

const cleanup: Array<() => void> = [];
afterEach(() => { cleanup.splice(0).forEach(fn => fn()); });
function fixture() {
  const db = createDatabaseConnection(":memory:"); runMigrations(db); cleanup.push(() => db.close());
  createMediaRepository(db).upsertMany([{ source: "radarr", mediaType: "movie", title: "Source", secondaryTitle: null,
    codecRaw: "HEVC", codecNormalized: "h265", status: "non-av1", resolution: "1080p", sizeBytes: 100000,
    path: "/Films/source.mkv", qualityProfile: "Bluray", externalMediaId: "1", updatedAt: "2026-09-09T10:00:00Z", lastImportedAt: "2026-09-09T10:00:00Z" }]);
  const quality = createQualityControlRepository(db);
  vi.spyOn(quality, "getQualityRetryEligibility").mockReturnValue(true);
  const service = createQualityRetryService(db, quality);
  const input: TranscodeResultInput = { externalRunId: "run1", sourcePath: "/Films/source.mkv", sourceSizeBytes: 100000, outputSizeBytes: 42000,
    sourceCodec: "hevc", outputCodec: "av1", encoder: "av1_nvenc", cq: 42, state: "failed", failureCode: "quality-threshold-failed",
    qualityRetry: { sourceFingerprint: "a".repeat(64), attempt: 1, parentRunId: null },
    comparisons: [{ metric: "vmaf", model: "vmaf", modelVersion: "0.6.1", meanScore: 92.3, threshold: 95, passed: false, evidenceScope: "sampled-aggregate", sampleCount: 5, sampleDurationSeconds: 8 }],
    validation: { hdrMetadataPassed: true, audioPassed: true, subtitlesPassed: true, containerPassed: true } };
  return { db, quality, service, input };
}
describe("persistent retry admission", () => {
  it("previews changed generations without superseding attempts or recovery requests", () => {
    const { db, quality, service, input } = fixture();
    service.record(input);
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    service.requestRecovery([{ mediaId: 1, failedRunId: input.externalRunId }]);
    db.prepare("UPDATE media_items SET size_bytes=200000,last_imported_at='new-generation'").run();
    const attempts = service.list(); const requests = service.recoveries();
    const before = db.prepare("SELECT total_changes() AS total").get();
    expect(service.candidates({ readOnly: true })).toEqual([]);
    expect(db.prepare("SELECT total_changes() AS total").get()).toEqual(before);
    expect(service.list()).toEqual(attempts); expect(service.recoveries()).toEqual(requests);
    expect(service.candidates()).toEqual([]);
    expect(service.list()[0]?.status).toBe("superseded");
    expect(service.recoveries()[0]?.status).toBe("superseded");
  });

  it("excludes stale recovery aliases in memory so read-only and scheduler retry selection agree", () => {
    const { db, quality, service, input } = fixture();
    service.record(input);
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    service.requestRecovery([{ mediaId: 1, failedRunId: input.externalRunId }]);
    // Only the recovery points to an old generation; the pending retry remains current.
    db.prepare("UPDATE quality_recovery_requests SET source_size_bytes=99999").run();
    const before = db.prepare("SELECT total_changes() AS total").get();
    const preview = service.candidates({ readOnly: true });
    expect(preview).toMatchObject([{ external_run_id: input.externalRunId }]);
    expect(db.prepare("SELECT total_changes() AS total").get()).toEqual(before);
    expect(service.candidates()).toEqual(preview);
  });

  it("keeps approved physical-source evidence for an eligible retry whose current media id is not the largest alias id", () => {
    const { db, quality, service, input } = fixture();
    vi.mocked(quality.getQualityRetryEligibility).mockRestore();
    const media = createMediaRepository(db);
    const source = media.listAll()[0]!;
    media.upsertMany([{ ...source, externalMediaId: "older-alias", updatedAt: "2026-09-09T09:00:00Z" }]);
    db.prepare("INSERT INTO quality_scan_runs (id,generated_at,audit_version,imported_at,item_count,completed_at) VALUES ('alias-scan','2026-09-09T11:00:00Z','test','2026-09-09T11:00:00Z',1,'2026-09-09T11:00:00Z')").run();
    db.prepare(`INSERT INTO quality_assessments (scan_run_id,report_item_id,media_id,path,name,codec,resolution,hdr_type,source_tier,source_confidence,action_priority,heuristic_score,deep_analyzed,recommendation,reasons,probe_error,created_at)
      VALUES ('alias-scan','alias-source',1,?,'Source','hevc','1080p','SDR','REMUX','high',0,0,0,'Keep','[]','','2026-09-09T11:00:00Z')`).run(input.sourcePath);
    service.record(input);
    expect(quality.getQualityRetryEligibility(1)).toBe(true);
    expect(service.candidates()).toMatchObject([{ media_id: 1, sourceTier: "REMUX" }]);
  });
  it("carries the latest complete approved source tier into recovery ranking", () => {
    const { db, quality, service, input } = fixture();
    db.prepare("INSERT INTO quality_scan_runs (id,generated_at,audit_version,imported_at,item_count,completed_at) VALUES ('ranking-scan','2026-09-09T11:00:00Z','test','2026-09-09T11:00:00Z',1,'2026-09-09T11:00:00Z')").run();
    db.prepare(`INSERT INTO quality_assessments (scan_run_id,report_item_id,media_id,path,name,codec,resolution,hdr_type,source_tier,source_confidence,action_priority,heuristic_score,deep_analyzed,recommendation,reasons,probe_error,created_at)
      VALUES ('ranking-scan','rank-source',1,?,'Source','hevc','1080p','SDR','REMUX','high',0,0,0,'Keep','[]','','2026-09-09T11:00:00Z')`).run(input.sourcePath);
    service.record({ ...input, qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    service.requestRecovery([{ mediaId: 1, failedRunId: input.externalRunId }]);
    expect(service.candidates()).toMatchObject([{ media_id: 1, sourceTier: "REMUX" }]);
  });
  it("exposes eligible recoveries beyond the first hundred so savings ranking can compare the whole queue", () => {
    const { db, quality, service, input } = fixture();
    const media = createMediaRepository(db);
    const original = media.listAll()[0]!;
    const items = Array.from({ length: 101 }, (_, index) => ({ ...original, path: `/Films/pool-${index}.mkv`, externalMediaId: `pool-${index}` }));
    media.upsertMany(items);
    const sources = media.listAll().filter(item => item.path.startsWith("/Films/pool-"));
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    for (const source of sources) {
      service.record({ ...input, externalRunId: `pool-failed-${source.id}`, sourcePath: source.path, qualityRetry: undefined });
      service.requestRecovery([{ mediaId: source.id, failedRunId: `pool-failed-${source.id}` }]);
    }
    const candidates = service.candidates();
    expect(candidates).toHaveLength(101);
    expect(new Set(candidates.map(candidate => candidate.media_id))).toEqual(new Set(sources.map(source => source.id)));
  });
  it("reviews native failures without writes and distinguishes admitted, retained, unknown and blocked files", () => {
    const { db, quality, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const files = [{ tdarrPath: "/mnt/media/Films/source.mkv", sourcePath: input.sourcePath, status: "Transcode error" },
      { tdarrPath: "/unmapped.mkv", sourcePath: null, status: "Transcode cancelled" }];
    expect(service.reviewRecovery(files)).toMatchObject([{ mediaId: 1, failedRunId: "run1", status: "eligible" }, { status: "blocked" }]);
    expect(service.recoveries()).toHaveLength(0);
    service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }]);
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "requested", recoveryStatus: "pending" });
    db.prepare("UPDATE quality_recovery_requests SET status='indeterminate'").run();
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "blocked", recoveryStatus: "indeterminate" });
    db.prepare("UPDATE quality_recovery_requests SET status='finished'").run();
    db.prepare("UPDATE transcode_runs SET preservation_reason='quality-size-tradeoff'").run();
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "retained" });
    db.prepare("UPDATE transcode_runs SET preservation_reason=NULL,error='Bewust behouden: historische kwaliteitsgrens'").run();
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "retained" });
    db.prepare("UPDATE media_items SET size_bytes=200000,last_imported_at='new-generation'").run();
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "blocked" });
    // Once the library holds the file as AV1, the Tdarr error is only a stale entry.
    db.prepare("UPDATE media_items SET status='av1'").run();
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "converted", mediaId: 1 });
    // A Tdarr file without any video stream and without a library item has nothing to convert.
    expect(service.reviewRecovery([{ tdarrPath: "/mnt/media/Films/x/clip.f251.mkv", sourcePath: "/Films/x/clip.f251.mkv", status: "Transcode error", hasVideo: false }])[0])
      .toMatchObject({ status: "no-video", mediaId: null });
    expect(service.reviewRecovery([{ tdarrPath: "/mnt/media/Films/x/clip.mkv", sourcePath: "/Films/x/clip.mkv", status: "Transcode error", hasVideo: null }])[0])
      .toMatchObject({ status: "blocked" });
  });

  it("finds an abandoned run behind a newer failure marker without changing it during preview", () => {
    const { db, quality, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined, state: "processing" });
    const old = new Date(Date.now() - 2 * 86400000).toISOString();
    db.prepare("UPDATE transcode_runs SET created_at=?,updated_at=? WHERE external_run_id='run1'").run(old, old);
    service.record({ ...input, externalRunId: "failure-marker", qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const files = [{ tdarrPath: "/mnt/media/Films/source.mkv", sourcePath: input.sourcePath, status: "Transcode error" }];
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "stale-run", staleRunId: "run1", failedRunId: "failure-marker" });
    expect(db.prepare("SELECT state FROM transcode_runs WHERE external_run_id='run1'").get()).toEqual({ state: "processing" });
    expect(service.closeAbandonedRun("run1")).toBe(true);
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "eligible", failedRunId: "failure-marker" });
  });

  it("does not offer closure of older-generation or recently active runs behind a failure marker", () => {
    const { db, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined, state: "processing" });
    const old = new Date(Date.now() - 2 * 86400000).toISOString();
    db.prepare("UPDATE transcode_runs SET created_at=?,updated_at=? WHERE external_run_id='run1'").run(old, old);
    service.record({ ...input, externalRunId: "failure-marker", qualityRetry: undefined });
    const files = [{ tdarrPath: "/mnt/media/Films/source.mkv", sourcePath: input.sourcePath, status: "Transcode error" }];
    db.prepare("UPDATE transcode_runs SET source_size_bytes=200000 WHERE external_run_id='run1'").run();
    expect(service.reviewRecovery(files)[0]!.status).not.toBe("stale-run");
    db.prepare("UPDATE transcode_runs SET source_size_bytes=100000,updated_at=? WHERE external_run_id='run1'").run(new Date().toISOString());
    expect(service.reviewRecovery(files)[0]!.status).not.toBe("stale-run");
    db.prepare("UPDATE transcode_runs SET updated_at=? WHERE external_run_id='run1'").run(old);
    service.record({ ...input, externalRunId: "active-run", qualityRetry: undefined, state: "processing" });
    expect(service.reviewRecovery(files)[0]!.status).not.toBe("stale-run");
  });

  it("closes only a dashboard run that stayed open for a day and flags a damaged source instead of retrying it", () => {
    const { db, quality, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const files = [{ tdarrPath: "/mnt/media/Films/source.mkv", sourcePath: input.sourcePath, status: "Transcode error" }];
    const old = new Date(Date.now() - 2 * 86400000).toISOString();
    db.prepare("UPDATE transcode_runs SET state='processing', updated_at=?").run(old);
    const stale = service.reviewRecovery(files)[0]!;
    expect(stale).toMatchObject({ status: "stale-run", staleRunId: "run1", failedRunId: null });
    expect(service.closeAbandonedRun("run1")).toBe(true);
    expect(service.closeAbandonedRun("run1")).toBe(false);
    expect(db.prepare("SELECT state, failure_code FROM transcode_runs WHERE external_run_id='run1'").get()).toEqual({ state: "failed", failure_code: "tdarr-run-abandoned" });
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "eligible", failedRunId: "run1" });
    // A run that is only an hour old is still allowed to finish.
    db.prepare("UPDATE transcode_runs SET state='processing', updated_at=?").run(new Date(Date.now() - 3600000).toISOString());
    expect(service.reviewRecovery(files)[0]!.status).not.toBe("stale-run");
    expect(service.closeAbandonedRun("run1")).toBe(false);
    db.prepare("UPDATE transcode_runs SET state='failed'").run();
    // The latest failed handoff blames the source: no retry, a source problem instead.
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at, terminal_outcome, failure_reason_code, failure_summary)
      VALUES ('batch', 1, 'handoff-1', ?, '/mnt/media/Films/source.mkv', 'lib', 'Films', 'failed', ?, 'failed', 'source-damaged', 'De bron is beschadigd.')`).run(input.sourcePath, new Date().toISOString());
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "source-problem", reason: "De bron is beschadigd." });
    // That handoff saw another file than the one the library holds now: the damaged source was replaced.
    db.prepare("UPDATE tdarr_queue_items SET source_size_bytes = (SELECT size_bytes + 1 FROM media_items WHERE id = 1) WHERE external_run_id = 'handoff-1'").run();
    expect(service.reviewRecovery(files)[0]!.status).not.toBe("source-problem");
  });

  it("blocks recovery review when admission, source generation, settings or attempt budget forbid a new request", () => {
    const { quality, service, input } = fixture();
    service.record({ ...input, comparisons: undefined, outputSizeBytes: undefined });
    const files = [{ tdarrPath: "/mnt/media/Films/source.mkv", sourcePath: input.sourcePath, status: "Transcode error" }];
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(false);
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "blocked" });
    vi.mocked(quality.getOperatorRecoveryEligibility).mockReturnValue(true);
    service.saveSettings({ enabled: false, maxAttempts: 6 });
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "blocked" });
    service.saveSettings({ enabled: true, maxAttempts: 2 });
    service.record({ ...input, externalRunId: "new-run", comparisons: undefined, outputSizeBytes: undefined,
      qualityRetry: { ...input.qualityRetry!, sourceFingerprint: "b".repeat(64) } });
    expect(service.reviewRecovery(files)[0]).toMatchObject({ status: "blocked" });
  });
  it("requires an explicit recovery request, claims once and binds fresh analysis to the current fingerprint", () => {
    const { db, quality, service, input } = fixture();
    service.record({ ...input, comparisons: undefined, cq: undefined, outputSizeBytes: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    expect(service.candidates()).toHaveLength(0);
    const request = service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])[0]!;
    expect(service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])[0]!.external_run_id).toBe(request.external_run_id);
    expect(service.candidates()).toMatchObject([{ external_run_id: request.external_run_id, recovery: true }]);
    expect(service.dispatch(request.external_run_id)).toBe(true);
    expect(service.dispatch(request.external_run_id)).toBe(false);
    service.delivery(request.external_run_id, "submitted");
    expect(() => service.plan(input.sourcePath, "b".repeat(64), 100000, false)).toThrow();
    expect(() => service.plan(input.sourcePath, "b".repeat(64), 99999, true)).toThrow();
    expect(service.plan(input.sourcePath, "b".repeat(64), 100000, true))
      .toEqual({ attempt: 2, parentRunId: "run1", cq: null, reanalysis: true });
    expect(() => service.plan(input.sourcePath, "c".repeat(64), 100000, true)).toThrow();
    expect(() => service.record({ ...input, externalRunId: "run2", qualityRetry: { ...input.qualityRetry!, sourceFingerprint: "b".repeat(64), attempt: 1 } })).toThrow();
    service.record({ ...input, externalRunId: "run2", cq: 39, qualityRetry: { sourceFingerprint: "b".repeat(64), attempt: 2, parentRunId: "run1" } });
    expect(service.list()).toHaveLength(2);
    expect(service.recoveries()).toMatchObject([{ status: "finished", result_run_id: "run2" }]);
    expect(db.prepare("SELECT state FROM transcode_runs WHERE external_run_id='run1'").get()).toEqual({ state: "failed" });
  });
  it("does not grant recovery for stale, preserved, active or exhausted work, and supersedes changed generations", () => {
    const { db, quality, service, input } = fixture();
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(false);
    expect(() => service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])).toThrow();
    vi.mocked(quality.getOperatorRecoveryEligibility).mockReturnValue(true);
    service.record({ ...input, qualityRetry: undefined });
    service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }]);
    db.prepare("UPDATE media_items SET last_imported_at='replaced'").run();
    expect(service.candidates()).toHaveLength(0);
    expect(service.recoveries()).toMatchObject([{ status: "superseded" }]);
  });
  it("starts historical technical failures at attempt one and treats restart or ambiguous delivery as non-repeatable", () => {
    const { db, quality, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const request = service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])[0]!;
    service.dispatch(request.external_run_id);
    const restarted = createQualityRetryService(db, quality);
    expect(restarted.candidates()).toHaveLength(0);
    expect(restarted.recoveries()).toMatchObject([{ status: "indeterminate" }]);
    expect(() => restarted.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();
  });
  it("keeps the attempt ceiling across changed fingerprints and rolls back a mixed invalid request", () => {
    const { db, quality, service, input } = fixture();
    service.record(input);
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockImplementation(id => id === 1);
    expect(() => service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }, { mediaId: 2, failedRunId: "missing" }])).toThrow();
    expect(service.recoveries()).toHaveLength(0);
    service.saveSettings({ enabled: true, maxAttempts: 2 });
    const request = service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])[0]!;
    service.dispatch(request.external_run_id); service.delivery(request.external_run_id, "submitted");
    service.plan(input.sourcePath, "b".repeat(64), 100000, true);
    service.record({ ...input, externalRunId: "run2", cq: 38, comparisons: undefined, outputSizeBytes: undefined,
      qualityRetry: { sourceFingerprint: "b".repeat(64), attempt: 2, parentRunId: "run1" } });
    expect(() => service.requestRecovery([{ mediaId: 1, failedRunId: "run2" }])).toThrow();
    expect(db.prepare("SELECT COUNT(*) AS n FROM quality_retry_attempts").get()).toEqual({ n: 2 });
  });
  it("admits a historical failure at attempt one, releases a proven non-delivery and preserves final quality gates", () => {
    const { quality, service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const request = service.requestRecovery([{ mediaId: 1, failedRunId: "run1" }])[0]!;
    service.dispatch(request.external_run_id); service.releaseDispatch(request.external_run_id);
    expect(service.candidates()).toHaveLength(1);
    service.dispatch(request.external_run_id); service.delivery(request.external_run_id, "submitted");
    expect(service.plan(input.sourcePath, "b".repeat(64), 100000, true)).toEqual({ attempt: 1, parentRunId: null, cq: null });
    service.record({ ...input, externalRunId: "run2", qualityRetry: { sourceFingerprint: "b".repeat(64), attempt: 1, parentRunId: null },
      validation: { hdrMetadataPassed: false, audioPassed: true, subtitlesPassed: true, containerPassed: true } });
    expect(service.list()).toMatchObject([{ status: "review" }]);
    expect(service.candidates()).toHaveLength(0);
  });
  it("carries historical attempts across distinct fingerprints into the last allowed attempt", () => {
    const { quality, service, input } = fixture();
    for (let index = 0; index < 5; index++) service.record({ ...input, externalRunId: `old-${index}`, comparisons: undefined, outputSizeBytes: undefined,
      qualityRetry: { sourceFingerprint: String(index).repeat(64), attempt: 1, parentRunId: null } });
    vi.spyOn(quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    const request = service.requestRecovery([{ mediaId: 1, failedRunId: "old-4" }])[0]!;
    expect(request.attempt).toBe(6);
    service.dispatch(request.external_run_id); service.delivery(request.external_run_id, "submitted");
    expect(service.plan(input.sourcePath, "f".repeat(64), 100000, true)).toMatchObject({ attempt: 6, reanalysis: true });
    service.record({ ...input, externalRunId: "final-attempt", qualityRetry: { sourceFingerprint: "f".repeat(64), attempt: 6, parentRunId: request.parent_run_id } });
    expect(service.candidates()).toHaveLength(0);
    expect(() => service.requestRecovery([{ mediaId: 1, failedRunId: "final-attempt" }])).toThrow();
  });
  it("allows one explicitly versioned HDR reassessment without queuing or deleting preservation history", () => {
    const { service, input } = fixture();
    service.record({ ...input, cq: undefined, comparisons: undefined, outputSizeBytes: undefined,
      preservationReason: "dynamic-hdr-protected", preservationDetail: "HDR base not recognized" });
    expect(service.candidates()).toHaveLength(0);
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, false, "bluray-hdr10-2026.19")).toThrow();
    expect(service.plan(input.sourcePath, "a".repeat(64), 100000, true, "bluray-hdr10-2026.19"))
      .toEqual({ attempt: 2, parentRunId: "run1", cq: null, reanalysis: true });
    expect(service.list()).toHaveLength(1);
    const next = { ...input, externalRunId: "run2", qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" } };
    service.record(next);
    expect(service.list()).toHaveLength(2);
    expect(service.candidates()).toMatchObject([{ external_run_id: "run2", next_cq: 40 }]);
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "bluray-hdr10-2026.19")).toThrow();
  });
  it("does not reopen size preservation through the HDR reassessment exception", () => {
    const { service, input } = fixture();
    service.record({ ...input, cq: undefined, comparisons: undefined, outputSizeBytes: undefined,
      preservationReason: "quality-size-tradeoff", preservationDetail: "No savings" });
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "bluray-hdr10-2026.19")).toThrow();
  });
  it("records once, requires dispatch and admission, and verifies the exact attempt/CQ chain", () => {
    const { service, input } = fixture();
    service.record(input); service.record(input);
    expect(service.list()).toHaveLength(1); expect(service.candidates()).toHaveLength(1);
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();
    expect(service.dispatch("run1")).toBe(true); expect(service.dispatch("run1")).toBe(false);
    service.delivery("run1", "submitted");
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, false)).toThrow();
    expect(() => service.plan(input.sourcePath, "b".repeat(64), 100000, true)).toThrow();
    expect(service.plan(input.sourcePath, "a".repeat(64), 100000, true)).toEqual({ attempt: 2, parentRunId: "run1", cq: 40 });
    const second = { ...input, externalRunId: "run2", cq: 40, qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" }, comparisons: [{ ...input.comparisons![0]!, meanScore: 94.6 }] };
    expect(() => service.record({ ...second, cq: 41 })).toThrow();
    service.record(second);
    expect(service.candidates()).toMatchObject([{ external_run_id: "run2", next_cq: 39 }]);
    service.dispatch("run2"); service.delivery("run2", "submitted");
    const third = { ...second, externalRunId: "run3", cq: 39, state: "processing" as const, qualityRetry: { ...second.qualityRetry, attempt: 3, parentRunId: "run2" }, comparisons: [{ ...second.comparisons[0]!, meanScore: 95.1, passed: true }] };
    service.record(third); service.record({ ...third, state: "completed" });
    expect(service.candidates()).toHaveLength(0); expect(service.list()).toHaveLength(3);
  });
  it("does not retrofit historical errors or retry technical/stream failures", () => {
    const { service, input } = fixture();
    service.record({ ...input, qualityRetry: undefined }); expect(service.list()).toHaveLength(0);
    service.record({ ...input, externalRunId: "technical", validation: { ...input.validation!, audioPassed: false } });
    expect(service.candidates()).toHaveLength(0);
  });
  it("blocks changed sources, stale assessments, disabled policy and interrupted delivery", () => {
    const { service, input, quality, db } = fixture(); service.record(input);
    vi.mocked(quality.getQualityRetryEligibility).mockReturnValue(false); expect(service.candidates()).toHaveLength(0);
    vi.mocked(quality.getQualityRetryEligibility).mockReturnValue(true);
    service.saveSettings({ enabled: false, maxAttempts: 6 }); expect(service.candidates()).toHaveLength(0);
    service.saveSettings({ enabled: true, maxAttempts: 6 }); service.dispatch("run1");
    const resumed = createQualityRetryService(db, quality);
    expect(resumed.list()[0]?.status).toBe("indeterminate"); expect(() => resumed.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();
    db.prepare("UPDATE quality_retry_attempts SET status='pending'").run();
    db.prepare("UPDATE media_items SET last_imported_at='2026-09-10T00:00:00Z'").run();
    expect(resumed.candidates()).toHaveLength(0); expect(resumed.list()[0]?.status).toBe("superseded");
  });
  it("reconciles an exact late retry result after indeterminate delivery without making the parent resubmittable", () => {
    const { service, input, quality, db } = fixture();
    service.record(input); service.dispatch("run1");
    const resumed = createQualityRetryService(db, quality);
    expect(resumed.list()[0]?.status).toBe("indeterminate");
    expect(resumed.candidates()).toHaveLength(0);
    expect(() => resumed.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();

    const second = { ...input, externalRunId: "run2", cq: 40,
      qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" },
      comparisons: [{ ...input.comparisons![0]!, meanScore: 94.6 }] };
    expect(() => resumed.record({ ...second, cq: 41 })).toThrow();
    expect(() => resumed.record({ ...second, cq: 39 })).toThrow();
    expect(() => resumed.record({ ...second, cq: undefined, comparisons: undefined, outputSizeBytes: undefined })).toThrow();
    expect(() => resumed.record({ ...second, qualityRetry: { ...second.qualityRetry, parentRunId: "wrong" } })).toThrow();
    expect(() => resumed.record({ ...second, qualityRetry: { ...second.qualityRetry, sourceFingerprint: "b".repeat(64) } })).toThrow();
    expect(resumed.list()).toMatchObject([{ external_run_id: "run1", status: "indeterminate" }]);

    resumed.record(second);
    expect(resumed.list()).toMatchObject([
      { external_run_id: "run2", status: "pending", next_cq: 39 },
      { external_run_id: "run1", status: "finished" },
    ]);
    expect(resumed.candidates()).toMatchObject([{ external_run_id: "run2", next_cq: 39 }]);
  });
  it("rejects late indeterminate evidence after the source generation changed", () => {
    const { service, input, quality, db } = fixture();
    service.record(input); service.dispatch("run1");
    const resumed = createQualityRetryService(db, quality);
    db.prepare("UPDATE media_items SET last_imported_at='2026-09-10T00:00:00Z'").run();
    const second = { ...input, externalRunId: "run2", cq: 40,
      qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" },
      comparisons: [{ ...input.comparisons![0]!, meanScore: 94.6 }] };
    expect(() => resumed.record(second)).toThrow();
    expect(resumed.list()).toMatchObject([{ external_run_id: "run1", status: "indeterminate" }]);
  });
  it("keeps history and run recording atomic when intake fails", () => {
    const { service, input, quality } = fixture();
    vi.spyOn(quality, "recordTranscodeResult").mockImplementation(() => { throw new Error("DB failure"); });
    expect(() => service.record(input)).toThrow("DB failure"); expect(service.list()).toHaveLength(0);
  });
  it("size preservation ends the dispatched chain without another queue write", () => {
    const { service, input } = fixture(); service.record(input); service.dispatch("run1"); service.delivery("run1", "submitted");
    service.record({ externalRunId: "retained", sourcePath: input.sourcePath, state: "failed", preservationReason: "quality-size-tradeoff",
      preservationDetail: "Actual output too large", qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" } });
    expect(service.list()[0]?.status).toBe("retained"); expect(service.candidates()).toHaveLength(0);
  });
  it("closes an exhausted measured quality retry as retained with source-upgrade advice", () => {
    const { service, input, quality } = fixture();
    service.saveSettings({ enabled: true, maxAttempts: 2 });
    service.record(input); service.dispatch("run1"); service.delivery("run1", "submitted");
    service.record({ ...input, externalRunId: "run2", cq: 40,
      qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" },
      comparisons: [{ ...input.comparisons![0]!, meanScore: 94.6 }] });
    expect(service.list()[0]).toMatchObject({ status: "retained", next_cq: null });
    expect(service.candidates()).toHaveLength(0);
    const latest = quality.getItemsByMediaIds([service.list()[0]!.media_id!])[0];
    expect(latest?.latestRun).toMatchObject({ terminalOutcome: "retained", preservationReason: "quality-size-tradeoff", preservationDetail: expect.stringContaining("Kwaliteitsdoel binnen") });
    const outcome = quality.listProcessingOutcomes().find(row => row.externalRunId === "run2");
    expect(outcome).toMatchObject({ status: "preserved", failureCode: "quality-limit-exhausted" });
    expect(classifyPreservation({ reason: outcome!.preservationReason ?? null, qualityThresholdUnmet: outcome!.failureCode === "quality-limit-exhausted",
      priority: 0, confidence: "high", sourceTier: "Blu-ray", recommendation: null })).toMatchObject({ code: "upgrade-recommended", reasonCode: "quality-threshold-unmet" });
  });
});

it('retains history without blocking removal of an obsolete library record', () => {
  const { db, service, input } = fixture(); service.record(input);
  db.prepare('DELETE FROM media_items').run();
  expect(service.list()[0]?.media_id).toBeNull(); expect(service.candidates()).toHaveLength(0);
});


describe("versioned lower-CQ search reassessment", () => {
  const evidence = { provenance: "tdarr-flow" as const, quality: "exact" as const, metric: "xpsnr" as const,
    threshold: 41, cqMin: 24, cqMax: 42, maximumSourcePercent: 100, sampleCount: 5,
    observations: [{ cq: 24, score: 37.41, predictedSourcePercent: 34 }] };
  function preserved(input: TranscodeResultInput, changes: Partial<NonNullable<TranscodeResultInput["preservationEvidence"]>> = {}): TranscodeResultInput {
    return { ...input, cq: undefined, comparisons: undefined, outputSizeBytes: undefined,
      preservationReason: "quality-size-tradeoff", preservationDetail: "Old bounded sample search",
      preservationEvidence: { ...evidence, ...changes } };
  }
  it.each([{ cqMin: 24, maximumSourcePercent: 100 }, { cqMin: 18, maximumSourcePercent: 85 }])("permits one explicit old-search reassessment for %j without queueing", bounds => {
    const { service, input } = fixture(); service.record(preserved(input, bounds));
    expect(service.candidates()).toHaveLength(0);
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true)).toThrow();
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "bluray-hdr10-2026.19")).toThrow();
    expect(service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22"))
      .toEqual({ attempt: 2, parentRunId: "run1", cq: null, reanalysis: true });
    expect(service.list()).toHaveLength(1);
    service.record({ ...input, externalRunId: "run2", cq: 20, qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" } });
    expect(service.list()).toHaveLength(2);
    expect(service.candidates()).toMatchObject([{ external_run_id: "run2", next_cq: 18 }]);
  });
  it.each([
    { cqMin: 18, maximumSourcePercent: 100 }, { decision: "actual-output-size-limit" as const },
    { outputSourcePercent: 110 }, { outputSizeBytes: 110000 }, { observations: [] }, { quality: "partial" as const },
  ])("does not reopen modern, full-output or insufficient evidence: %j", changes => {
    const { service, input, quality } = fixture(); service.record(preserved(input, changes));
    vi.spyOn(quality, "getOperatorReassessmentEligibility").mockReturnValue(true);
    expect(service.operatorReassessment(service.list()[0]!.media_id!)).toBeNull();
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
  });
  it("preserves HDR compatibility and permits a subsequent old search once within the total budget", () => {
    const { service, input } = fixture();
    service.record({ ...preserved(input), preservationReason: "dynamic-hdr-protected", preservationEvidence: undefined });
    expect(service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toMatchObject({ attempt: 2, reanalysis: true });
    const second = { ...preserved(input), externalRunId: "run2", qualityRetry: { ...input.qualityRetry!, attempt: 2, parentRunId: "run1" } };
    service.record(second);
    service.saveSettings({ enabled: true, maxAttempts: 2 });
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
    service.saveSettings({ enabled: true, maxAttempts: 6 });
    expect(service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22"))
      .toEqual({ attempt: 3, parentRunId: "run2", cq: null, reanalysis: true });
    service.record({ ...second, externalRunId: "run3", qualityRetry: { ...input.qualityRetry!, attempt: 3, parentRunId: "run2" } });
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
    expect(service.list()).toHaveLength(3);
    expect(service.candidates()).toHaveLength(0);
  });
  it("exposes a manual-only exception only while the latest preserved run and source assessment are eligible", () => {
    const { service, input, quality, db } = fixture(); service.record(preserved(input));
    const sourceGate = vi.spyOn(quality, "getOperatorReassessmentEligibility").mockReturnValue(true);
    const mediaId = service.list()[0]!.media_id!;
    expect(service.operatorReassessment(mediaId)).toMatchObject({ external_run_id: "run1" });
    expect(sourceGate).toHaveBeenCalledWith(mediaId, "run1");
    expect(service.candidates()).toHaveLength(0);
    expect(service.operatorReassessment(mediaId + 1)).toBeNull();
    sourceGate.mockReturnValue(false);
    expect(service.operatorReassessment(mediaId)).toBeNull();
    sourceGate.mockReturnValue(true);
    service.saveSettings({ enabled: false, maxAttempts: 6 });
    expect(service.operatorReassessment(mediaId)).toBeNull();
    service.saveSettings({ enabled: true, maxAttempts: 6 });
    db.prepare("UPDATE media_items SET last_imported_at='changed'").run();
    expect(service.operatorReassessment(mediaId)).toBeNull();
  });
  it("honours admission, policy, source generation and technical failures", () => {
    const { service, input, db } = fixture(); service.record(preserved(input));
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, false, "quality-search-2026.22")).toThrow();
    service.saveSettings({ enabled: false, maxAttempts: 6 });
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
    service.saveSettings({ enabled: true, maxAttempts: 6 });
    db.prepare("UPDATE media_items SET last_imported_at='changed'").run();
    expect(() => service.plan(input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
    const technical = fixture(); technical.service.record({ ...technical.input, comparisons: undefined, preservationReason: undefined });
    expect(() => technical.service.plan(technical.input.sourcePath, "a".repeat(64), 100000, true, "quality-search-2026.22")).toThrow();
  });
});

describe("an approved conversion that could not replace its original", () => {
  /** The run as the flow leaves it: approved output, replacement failed. */
  function failedReplacement(change: Partial<TranscodeResultInput> = {}) {
    const f = fixture();
    vi.spyOn(f.quality, "getOperatorRecoveryEligibility").mockReturnValue(true);
    f.quality.recordTranscodeResult({ ...f.input, qualityRetry: undefined, comparisons: undefined, validation: undefined,
      failureCode: "replacement-failed", failureRetryable: true, ...change });
    return f;
  }
  const handoff = (db: ReturnType<typeof fixture>["db"], reason: string | null, submittedAt = "2026-12-24T10:00:00.000Z") => {
    db.pragma("foreign_keys = OFF");
    db.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name,
      status, tdarr_status, submitted_at, last_checked_at, terminal_outcome, source_size_bytes, failure_reason_code)
      VALUES (?, 1, ?, '/Films/source.mkv', '/mnt/media/Films/source.mkv', 'lib', 'Films', 'failed', 'Transcode error', ?, ?, 'failed', 100000, ?)`)
      .run(submittedAt, `tdarr:${submittedAt}`, submittedAt, submittedAt, reason);
  };

  it("is offered again by itself, once per failed attempt", () => {
    const { service } = failedReplacement();
    expect(service.candidates()).toEqual([]);
    expect(service.offerFailedReplacements()).toBe(1);
    expect(service.recoveries()).toMatchObject([{ failed_run_id: "run1", status: "pending" }]);
    expect(service.candidates()).toMatchObject([{ media_id: 1, recovery: true }]);
    expect(service.offerFailedReplacements()).toBe(0);
    expect(service.recoveries()).toHaveLength(1);
  });

  it("stops after two automatic attempts for the same file, and starts afresh for a new one", () => {
    const { db, quality, service, input } = failedReplacement();
    const failAgain = (run: string) => {
      db.prepare("UPDATE quality_recovery_requests SET status = 'finished'").run();
      quality.recordTranscodeResult({ ...input, externalRunId: run, qualityRetry: undefined, comparisons: undefined, validation: undefined,
        sourceSizeBytes: (db.prepare("SELECT size_bytes FROM media_items WHERE id = 1").pluck().get() as number), failureCode: "replacement-failed", failureRetryable: true });
      // Only the file's last run counts; the real eligibility check compares it.
      vi.mocked(quality.getOperatorRecoveryEligibility).mockImplementation((_id, runId) => runId === run);
    };
    expect(service.offerFailedReplacements()).toBe(1);
    failAgain("run2");
    expect(service.offerFailedReplacements()).toBe(1);
    failAgain("run3");
    expect(service.offerFailedReplacements()).toBe(0);
    db.prepare("UPDATE media_items SET size_bytes = 200000, last_imported_at = '2026-12-24T12:00:00Z' WHERE id = 1").run();
    failAgain("run4");
    expect(service.offerFailedReplacements()).toBe(1);
  });

  it("also covers a job that a full disk ended earlier, but no other failure", () => {
    const full = failedReplacement({ failureCode: "ffmpeg-encode-failed" });
    handoff(full.db, "storage-full");
    expect(full.service.offerFailedReplacements()).toBe(1);

    const other = failedReplacement({ failureCode: "ffmpeg-encode-failed" });
    handoff(other.db, "encoder");
    expect(other.service.offerFailedReplacements()).toBe(0);

    // The full disk was an earlier handoff; the last one failed for its own reason.
    const later = failedReplacement({ failureCode: "ffmpeg-encode-failed" });
    handoff(later.db, "storage-full");
    handoff(later.db, "encoder", "2026-12-24T18:00:00.000Z");
    expect(later.service.offerFailedReplacements()).toBe(0);
  });

  it("offers a job that a full graphics card ended again after a quarter of an hour, up to six times", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T21:14:59.000Z") });
    try {
      const { db, quality, service, input } = failedReplacement({ failureCode: "ffmpeg-encode-failed" });
      handoff(db, "gpu-memory", "2026-12-24T21:00:00.000Z");
      expect(service.offerFailedReplacements()).toBe(0);
      vi.setSystemTime(new Date("2026-12-24T21:15:00.000Z"));
      expect(service.offerFailedReplacements()).toBe(1);
      for (let hour = 1; hour <= 6; hour += 1) {
        const at = `2026-12-25T0${hour}:00:00.000Z`;
        vi.setSystemTime(new Date(`2026-12-25T0${hour}:20:00.000Z`));
        db.prepare("UPDATE quality_recovery_requests SET status = 'finished'").run();
        quality.recordTranscodeResult({ ...input, externalRunId: `gpu${hour}`, qualityRetry: undefined, comparisons: undefined, validation: undefined,
          failureCode: "ffmpeg-encode-failed", failureRetryable: true });
        handoff(db, "gpu-memory", at);
        expect(service.offerFailedReplacements()).toBe(hour < 6 ? 1 : 0);
      }
      expect(service.recoveries()).toHaveLength(6);
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ["the file was replaced meanwhile", (f: ReturnType<typeof fixture>) => f.db.prepare("UPDATE media_items SET size_bytes = 200000").run()],
    ["the file is AV1 now", (f: ReturnType<typeof fixture>) => f.db.prepare("UPDATE media_items SET status = 'av1'").run()],
    ["the source is not approved", (f: ReturnType<typeof fixture>) => vi.mocked(f.quality.getOperatorRecoveryEligibility).mockReturnValue(false)],
    ["retrying is switched off", (f: ReturnType<typeof fixture>) => f.service.saveSettings({ enabled: false, maxAttempts: 6 })],
  ])("is left alone when %s", (_name, change) => {
    const f = failedReplacement();
    change(f);
    expect(f.service.offerFailedReplacements()).toBe(0);
    expect(f.service.recoveries()).toEqual([]);
  });
});
