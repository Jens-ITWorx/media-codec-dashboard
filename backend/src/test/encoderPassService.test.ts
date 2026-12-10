import { afterEach, describe, expect, it } from "vitest";

import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";
import { createEncoderPassService, gpuPercentAtTarget, inNightWindow } from "../services/encoderPassService";
import { createQualityRetryService } from "../services/qualityRetryService";
import type { QualityControlRepository } from "../repositories/qualityControlRepository";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length > 0) cleanup.pop()?.(); });

const IMPORTED = "2026-10-01T00:00:00.000Z";
const evidence = (observations: Array<[number, number, number]>, metric = "vmaf") => JSON.stringify({
  provenance: "tdarr-flow", quality: "exact", metric, threshold: metric === "vmaf" ? 95 : 41, cqMin: 18, cqMax: 42, maximumSourcePercent: 100,
  sampleCount: 5, sampleDurationSeconds: 8, observations: observations.map(([cq, score, predictedSourcePercent]) => ({ cq, score, predictedSourcePercent })),
});

function fixture(options: { eligible?: boolean; at?: string } = {}) {
  const db = createDatabaseConnection(":memory:");
  runMigrations(db);
  cleanup.push(() => db.close());
  const media = createMediaRepository(db);
  const titles = ["close", "unknown", "far", "hdr", "actual"];
  media.upsertMany(titles.map((title, index) => ({
    source: "sonarr" as const, instanceId: "default", mediaType: "episode" as const, title, secondaryTitle: null, codecRaw: "H264", codecNormalized: "h264" as const,
    status: "non-av1" as const, resolution: "720p", sizeBytes: 1_000 * (index + 1), path: `/tv/${title}.mkv`, qualityProfile: "HD",
    externalMediaId: `e-${index}`, updatedAt: IMPORTED, lastImportedAt: IMPORTED,
  })));
  const id = (title: string) => (db.prepare("SELECT id, size_bytes FROM media_items WHERE title=?").get(title) as { id: number; size_bytes: number });
  const kept = (title: string, evidenceJson: string, created = "2026-10-20T00:00:00.000Z") => {
    const row = id(title);
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, preservation_reason, preservation_evidence_json, source_size_bytes, source_imported_at)
      VALUES (?, ?, ?, 'failed', ?, ?, 'quality-size-tradeoff', ?, ?, ?)`).run(`kept-${title}`, row.id, `/tv/${title}.mkv`, created, created, evidenceJson, row.size_bytes, IMPORTED);
  };
  kept("close", evidence([[30, 96.4, 112], [33, 94.1, 88]]));
  kept("unknown", evidence([[30, 95.0, 139]]));
  kept("far", evidence([[28, 96.2, 178]]));
  kept("hdr", evidence([[28, 41.6, 110]], "xpsnr"));
  kept("actual", JSON.stringify({ provenance: "tdarr-flow", quality: "exact", decision: "actual-output-size-limit", sourceSizeBytes: 5000, outputSizeBytes: 5600, outputSourcePercent: 112 }));
  db.prepare("INSERT INTO quality_scan_runs (id, generated_at, audit_version, imported_at, item_count, completed_at) VALUES ('s1', ?, 'v', ?, 1, ?)").run(IMPORTED, IMPORTED, IMPORTED);
  db.prepare(`INSERT INTO quality_assessments (scan_run_id, report_item_id, media_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
    action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at, decision_code)
    VALUES ('s1', 'r1', ?, '/tv/actual.mkv', 'actual.mkv', 'h264', '720p', 'SDR', 'web', 'high', 50, 70, 1, 'Geschikt', '[]', '', ?, 'ready-for-av1')`).run(id("actual").id, IMPORTED);
  let clock = new Date(options.at ?? "2026-10-24T01:30:00.000Z");
  const quality = { getOperatorReassessmentEligibility: () => options.eligible ?? true, getOperatorRecoveryEligibility: () => options.eligible ?? true } as unknown as QualityControlRepository;
  const operations = createOperationsRepository(db);
  const passes = createEncoderPassService(db, quality, {
    now: () => clock,
    getUnresolvedTargets: operations.getUnresolvedConversionTargets,
  });
  passes.saveSettings({ enabled: true, maxGpuPercent: 130, nightStartHour: 1, nightEndHour: 7 });
  passes.setFlowSupport(true);
  return { db, passes, quality, id, setNow: (value: string) => { clock = new Date(value); } };
}

describe("encoder passes", () => {
  it("reads the GPU size at the target from search evidence or from an actual full-size result", () => {
    expect(gpuPercentAtTarget(evidence([[30, 96.4, 112], [29, 96.9, 125], [33, 94.1, 88]])).percent).toBe(112);
    expect(gpuPercentAtTarget(evidence([[30, 95.0, 139]])).percent).toBeNull();
    expect(gpuPercentAtTarget(JSON.stringify({ decision: "actual-output-size-limit", outputSourcePercent: 112.8 })).percent).toBe(112.8);
  });

  it("plans SVT-AV1 when the GPU came within the limit, a GPU measurement when its search stopped early, and nothing for HDR or far misses", () => {
    const { db, passes } = fixture();
    expect(passes.plan().created).toBe(3);
    expect(passes.plan().created).toBe(0);
    const rows = db.prepare("SELECT kind, source_path, gpu_percent FROM encoder_passes ORDER BY source_path").all();
    expect(rows).toEqual([
      { kind: "svt-av1", source_path: "/tv/actual.mkv", gpu_percent: 112 },
      { kind: "svt-av1", source_path: "/tv/close.mkv", gpu_percent: 112 },
      { kind: "gpu-measure", source_path: "/tv/unknown.mkv", gpu_percent: null },
    ]);
  });

  it("offers one pass at a time, SVT-AV1 only inside the night window, and only for an eligible current source", () => {
    const day = fixture({ at: "2026-10-24T12:00:00.000Z" });
    expect(day.passes.candidates().map(row => row.encoderPass)).toEqual(["gpu-measure"]);
    const night = fixture();
    const [first] = night.passes.candidates();
    expect(first?.encoderPass).toBe("svt-av1");
    expect(night.passes.dispatch(first!.external_run_id)).toBe(true);
    expect(night.passes.candidates()).toEqual([]);
    expect(fixture({ eligible: false }).passes.candidates()).toEqual([]);
    const off = fixture();
    off.passes.saveSettings({ enabled: false, maxGpuPercent: 130, nightStartHour: 1, nightEndHour: 7 });
    expect(off.passes.candidates()).toEqual([]);
    const oldFlow = fixture();
    oldFlow.passes.setFlowSupport(false);
    expect(oldFlow.passes.candidates()).toEqual([]);
    expect(inNightWindow({ nightStartHour: 23, nightEndHour: 5 }, new Date("2026-10-24T22:30:00.000Z"))).toBe(true);
  });

  it("offers the next eligible pass when an older uncertain handoff blocks the first source", () => {
    const { db, passes, id } = fixture();
    const [first] = passes.candidates();
    expect(first?.source_path).toBe("/tv/actual.mkv");
    const otherId = id("far").id;
    db.prepare(`INSERT INTO conversion_batches (batch_id, selection_hash, media_ids_json, status, created_at, updated_at, idempotency_key, payload_json)
      VALUES ('uncertain', 'uncertain-hash', ?, 'indeterminate', ?, ?, 'uncertain-key', ?)`).run(
      JSON.stringify([otherId]), IMPORTED, IMPORTED, JSON.stringify({ items: [{ id: otherId, path: "/TV/ACTUAL.MKV" }] }),
    );
    expect(passes.candidates({ readOnly: true }).map(pass => pass.source_path)).toEqual(["/tv/close.mkv"]);
    expect(passes.candidates().map(pass => pass.source_path)).toEqual(["/tv/close.mkv"]);
    expect(db.prepare("SELECT status FROM conversion_batches WHERE batch_id='uncertain'").get()).toEqual({ status: "indeterminate" });
  });

  it("finds the daytime GPU pass even when more than 200 CPU passes are pending", () => {
    const { db, passes } = fixture({ at: "2026-10-24T12:00:00.000Z" });
    passes.plan();
    db.exec(`WITH RECURSIVE backlog(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM backlog WHERE n < 201)
      INSERT INTO encoder_passes (external_run_id, kind, source_path, source_size_bytes, basis_run_id, gpu_percent, status, created_at, updated_at)
      SELECT 'cpu-' || n, 'svt-av1', '/tv/cpu-' || n || '.mkv', 5000, 'old', 112, 'pending', '${IMPORTED}', '${IMPORTED}' FROM backlog`);
    expect(passes.candidates({ readOnly: true }).map(pass => pass.encoderPass)).toEqual(["gpu-measure"]);
  });

  it("gives the Flow the pass plan only for the delivered source generation and ends it with the first result", () => {
    const { db, passes, setNow } = fixture();
    const [pass] = passes.candidates();
    const path = pass!.source_path;
    const size = (db.prepare("SELECT size_bytes FROM media_items WHERE path=?").get(path) as { size_bytes: number }).size_bytes;
    expect(passes.planFor(path, size)).toBeNull();
    passes.dispatch(pass!.external_run_id);
    passes.delivery(pass!.external_run_id, "submitted");
    expect(passes.planFor(path, size)).toEqual({ attempt: 1, parentRunId: null, cq: null, mode: "svt-av1" });
    expect(passes.planFor(path, size + 1)).toBeNull();
    setNow("2026-10-24T03:00:00.000Z");
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, source_size_bytes)
      VALUES ('svt-result', (SELECT id FROM media_items WHERE path=?), ?, 'completed', '2026-10-24T02:50:00.000Z', '2026-10-24T02:55:00.000Z', ?)`).run(path, path, size);
    passes.reconcile();
    expect(db.prepare("SELECT status, outcome, result_run_id FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id))
      .toEqual({ status: "finished", outcome: "converted", result_run_id: "svt-result" });
    expect(passes.planFor(path, size)).toBeNull();
  });

  it("never plans SVT-AV1 for 4K and gives a pass priority only when the last handoff was not a pass", () => {
    const { db, passes } = fixture();
    db.prepare("UPDATE media_items SET resolution='2160p' WHERE title='close'").run();
    passes.plan();
    expect(db.prepare("SELECT COUNT(*) AS n FROM encoder_passes WHERE source_path='/tv/close.mkv'").get()).toEqual({ n: 0 });
    // An SVT-AV1 pass planned before the source counted as 4K is retired, not run.
    db.prepare("UPDATE media_items SET resolution='2160p' WHERE title='actual'").run();
    passes.reconcile();
    expect(db.prepare("SELECT status, outcome FROM encoder_passes WHERE source_path='/tv/actual.mkv'").get()).toEqual({ status: "superseded", outcome: "uhd-excluded" });
    const [first] = passes.candidates();
    expect(first).toMatchObject({ encoderPass: "gpu-measure", priority: true });
    passes.dispatch(first!.external_run_id);
    passes.delivery(first!.external_run_id, "submitted");
    db.prepare("INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key) VALUES ('b1','h1','[]','submitted','2026-10-24T01:31:00Z','2026-10-24T01:31:00Z','k1')").run();
    db.prepare(`INSERT INTO tdarr_queue_items (batch_id, media_id, external_run_id, source_path, tdarr_path, tdarr_library_id, tdarr_library_name, status, submitted_at)
      VALUES ('b1', ?, 'q1', ?, '/mnt/x.mkv', 'tv', 'TV', 'queued', '2026-10-24T01:31:00.000Z')`).run(first!.media_id, first!.source_path);
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
      VALUES ('measured', ?, ?, 'failed', '2026-10-24T01:40:00.000Z', '2026-10-24T01:50:00.000Z')`).run(first!.media_id, first!.source_path);
    passes.reconcile();
    expect(passes.candidates()[0]?.priority ?? false).toBe(false);
  });

  it("gives a source kept by a CRF-10 SVT-AV1 pass one pass from the lower floor, based on that kept result", () => {
    const { db, passes, setNow } = fixture();
    passes.plan();
    const old = db.prepare("SELECT external_run_id, media_id, source_path FROM encoder_passes WHERE source_path='/tv/close.mkv'").get() as { external_run_id: string; media_id: number; source_path: string };
    db.prepare("UPDATE encoder_passes SET revision=1, status='finished', outcome='retained', result_run_id='svt-kept' WHERE external_run_id=?").run(old.external_run_id);
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at, preservation_reason, source_size_bytes, source_imported_at)
      VALUES ('svt-kept', ?, ?, 'failed', '2026-10-24T02:00:00.000Z', '2026-10-24T02:10:00.000Z', 'quality-size-tradeoff', (SELECT size_bytes FROM media_items WHERE id=?), ?)`)
      .run(old.media_id, old.source_path, old.media_id, IMPORTED);
    setNow("2026-10-24T03:00:00.000Z");
    passes.plan();
    const rows = db.prepare("SELECT revision, status, basis_run_id, gpu_percent FROM encoder_passes WHERE source_path='/tv/close.mkv' ORDER BY revision").all();
    expect(rows).toEqual([
      { revision: 1, status: "finished", basis_run_id: "kept-close", gpu_percent: 112 },
      { revision: 2, status: "pending", basis_run_id: "svt-kept", gpu_percent: 112 },
    ]);
    passes.plan();
    expect(db.prepare("SELECT COUNT(*) AS n FROM encoder_passes WHERE source_path='/tv/close.mkv'").get()).toEqual({ n: 2 });
  });

  it("ends a pass on the Flow's own result run, not on the dashboard queue run, and relinks older passes", () => {
    const { db, passes, setNow } = fixture();
    const [pass] = passes.candidates();
    passes.dispatch(pass!.external_run_id);
    passes.delivery(pass!.external_run_id, "submitted");
    const run = (id: string, state: string, at: string, output: number | null) => db.prepare(`INSERT INTO transcode_runs
      (external_run_id, media_id, source_path, state, created_at, updated_at, output_size_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, pass!.media_id, pass!.source_path, state, at, at, output);
    run("tdarr:batch:1", "completed", "2026-10-24T02:00:00.000Z", null);
    setNow("2026-10-24T02:05:00.000Z");
    passes.reconcile();
    expect(db.prepare("SELECT status FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ status: "submitted" });
    run("tdarr-flow:abc", "completed", "2026-10-24T02:06:00.000Z", 740);
    setNow("2026-10-24T02:10:00.000Z");
    passes.reconcile();
    expect(db.prepare("SELECT outcome, result_run_id FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ outcome: "converted", result_run_id: "tdarr-flow:abc" });
    // A pass that was finished on the queue run before this rule gets the Flow run.
    db.prepare("UPDATE encoder_passes SET result_run_id='tdarr:batch:1' WHERE external_run_id=?").run(pass!.external_run_id);
    passes.reconcile();
    expect(db.prepare("SELECT result_run_id FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ result_run_id: "tdarr-flow:abc" });
  });

  it("requeues an interrupted pass once, but never one the Flow reported a result for", () => {
    const { db, passes, setNow } = fixture();
    const [pass] = passes.candidates();
    passes.dispatch(pass!.external_run_id);
    passes.delivery(pass!.external_run_id, "submitted");
    const run = (id: string, state: string, at: string) => db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, pass!.media_id, pass!.source_path, state, at, at);
    run("tdarr:batch:cut", "failed", "2026-10-24T02:00:00.000Z");
    setNow("2026-10-24T03:00:00.000Z");
    passes.reconcile();
    expect(db.prepare("SELECT status, outcome FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ status: "finished", outcome: "failed" });
    expect(passes.requeueInterrupted([pass!.external_run_id])).toEqual([{ id: pass!.external_run_id, requeued: true, reason: "Opnieuw in de wachtrij" }]);
    expect(db.prepare("SELECT status, basis_run_id, outcome, result_run_id FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id))
      .toEqual({ status: "pending", basis_run_id: "tdarr:batch:cut", outcome: null, result_run_id: null });
    expect(passes.candidates()[0]).toMatchObject({ external_run_id: pass!.external_run_id, handoffKey: `${pass!.external_run_id}@2026-10-24T03:00:00.000Z` });
    // Once only.
    db.prepare("UPDATE encoder_passes SET status='finished', outcome='failed' WHERE external_run_id=?").run(pass!.external_run_id);
    expect(passes.requeueInterrupted([pass!.external_run_id])[0]).toMatchObject({ requeued: false });
    // A Flow failure report means the job did end; that pass stays finished.
    const other = fixture();
    const [second] = other.passes.candidates();
    other.passes.dispatch(second!.external_run_id);
    other.passes.delivery(second!.external_run_id, "submitted");
    other.db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
      VALUES ('tdarr-failure:x', ?, ?, 'failed', '2026-10-24T02:00:00.000Z', '2026-10-24T02:00:00.000Z')`).run(second!.media_id, second!.source_path);
    other.setNow("2026-10-24T03:00:00.000Z");
    other.passes.reconcile();
    expect(other.passes.requeueInterrupted([second!.external_run_id])[0]).toMatchObject({ requeued: false, reason: expect.stringMatching(/eindresultaat/) });
    expect(other.passes.requeueInterrupted(["pass:00000000-0000-0000-0000-000000000000"])[0]).toMatchObject({ requeued: false, reason: "Onbekende pass" });
  });

  it("ends a delivered pass without a result after 48 hours and retires a pending pass once a newer result exists", () => {
    const { db, passes, setNow } = fixture();
    passes.plan();
    const [pass] = passes.candidates();
    passes.dispatch(pass!.external_run_id);
    passes.delivery(pass!.external_run_id, "submitted");
    // A job for the source is still queued in Tdarr: the pass stays in flight past 48 hours.
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
      VALUES ('queued-job', ?, ?, 'queued', '2026-10-24T01:31:00.000Z', '2026-10-24T01:31:00.000Z')`).run(pass!.media_id, pass!.source_path);
    setNow("2026-10-26T02:00:00.000Z");
    passes.reconcile();
    expect(db.prepare("SELECT status FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ status: "submitted" });
    expect(passes.candidates()).toEqual([]);
    setNow("2026-11-01T02:00:00.000Z");
    passes.reconcile();
    expect(db.prepare("SELECT outcome FROM encoder_passes WHERE external_run_id=?").get(pass!.external_run_id)).toEqual({ outcome: "no-result" });
    db.prepare(`INSERT INTO transcode_runs (external_run_id, media_id, source_path, state, created_at, updated_at)
      VALUES ('newer', (SELECT id FROM media_items WHERE path='/tv/unknown.mkv'), '/tv/unknown.mkv', 'queued', '2026-10-25T00:00:00.000Z', '2026-10-25T00:00:00.000Z')`).run();
    passes.reconcile();
    expect(db.prepare("SELECT status FROM encoder_passes WHERE source_path='/tv/unknown.mkv'").get()).toEqual({ status: "superseded" });
  });

  it("travels the quality retry admission route, also while CQ retries are switched off", () => {
    const { db, passes, quality } = fixture();
    const retries = createQualityRetryService(db, quality, passes);
    db.prepare("UPDATE quality_retry_settings SET enabled=0").run();
    const [candidate] = retries.candidates();
    expect(candidate).toMatchObject({ encoderPass: "svt-av1", sourceTier: "" });
    expect(retries.dispatch(candidate!.external_run_id)).toBe(true);
    retries.delivery(candidate!.external_run_id, "submitted");
    const size = (db.prepare("SELECT size_bytes FROM media_items WHERE path=?").get(candidate!.source_path) as { size_bytes: number }).size_bytes;
    expect(retries.plan(candidate!.source_path, "f".repeat(64), size, true)).toEqual({ attempt: 1, parentRunId: null, cq: null, mode: "svt-av1" });
    expect(() => retries.plan(candidate!.source_path, "f".repeat(64), size, false)).toThrow(/paused/);
  });
});
