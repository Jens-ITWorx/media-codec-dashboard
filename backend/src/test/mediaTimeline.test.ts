import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createMediaTimelineReader } from "../repositories/mediaTimeline";

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function setup() {
  const db = createDatabaseConnection(":memory:"); cleanup.push(() => db.close()); runMigrations(db);
  createMediaRepository(db).upsertMany([{ externalMediaId: "1", source: "radarr" as const, mediaType: "movie" as const, title: "Film", secondaryTitle: null,
    path: "/Films/Film (2024)/Film.mkv", sizeBytes: 4_000, codecRaw: "h264", codecNormalized: "h264" as const, status: "non-av1" as const,
    qualityProfile: null, resolution: "1080p", lastImportedAt: "2026-10-01T08:00:00Z", updatedAt: "2026-10-01T08:00:00Z" }]);
  const mediaId = (db.prepare("SELECT id FROM media_items").get() as { id: number }).id;
  db.prepare("INSERT INTO quality_scan_runs(id, generated_at, audit_version, imported_at, item_count) VALUES ('s1','2026-10-02T00:00:00Z','v','2026-10-02T00:00:00Z',1), ('s2','2026-10-03T00:00:00Z','v','2026-10-03T00:00:00Z',1), ('s3','2026-10-04T00:00:00Z','v','2026-10-04T00:00:00Z',1)").run();
  const assess = db.prepare(`INSERT INTO quality_assessments(scan_run_id, report_item_id, media_id, path, name, codec, resolution, hdr_type, source_tier, source_confidence,
    action_priority, heuristic_score, deep_analyzed, recommendation, reasons, probe_error, created_at, decision_code) VALUES (?, 'r1', ?, '/Films/Film (2024)/Film.mkv', 'Film.mkv', 'h264', '1080p', 'SDR', 'web', 'high', 50, 70, 1, ?, '[]', '', ?, ?)`);
  assess.run("s1", mediaId, "Geschikt", "2026-10-02T00:00:00Z", "ready-for-av1");
  assess.run("s2", mediaId, "Geschikt", "2026-10-03T00:00:00Z", "ready-for-av1"); // same verdict: no new event
  assess.run("s3", mediaId, "Geschikt", "2026-10-04T00:00:00Z", "ready-for-av1");
  db.prepare("INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key) VALUES ('b1','h1','[]','submitted','2026-10-05T00:00:00Z','2026-10-05T00:00:00Z','k1'), ('b2','h2','[]','submitted','2026-10-06T00:00:00Z','2026-10-06T00:00:00Z','k2')").run();
  db.prepare(`INSERT INTO tdarr_queue_items(batch_id,media_id,external_run_id,source_path,tdarr_path,tdarr_library_id,tdarr_library_name,status,terminal_outcome,tdarr_status,submitted_at,last_checked_at,failure_summary)
    VALUES ('b1', ?, 'run-1', '/Films/Film (2024)/Film.mkv', '/mnt/media/Films/Film.mkv', 'films', 'Films', 'failed', 'failed', 'Transcode error', '2026-10-05T10:00:00Z', '2026-10-05T11:00:00Z', 'De encoder of mediaverwerking is technisch mislukt.'),
           ('b2', ?, 'run-2', '/Films/Film (2024)/Film.mkv', '/mnt/media/Films/Film.mkv', 'films', 'Films', 'completed', 'completed', 'Transcode success', '2026-10-06T10:00:00Z', '2026-10-06T12:00:00Z', NULL)`).run(mediaId, mediaId);
  return { db, mediaId };
}

describe("media timeline", () => {
  it("tells import → audit → queue → encode → QC → final in order, and keeps the failed attempt as history", () => {
    const { db, mediaId } = setup();
    const run = db.prepare(`INSERT INTO transcode_runs(external_run_id, media_id, source_path, state, started_at, completed_at, created_at, updated_at, source_size_bytes, output_size_bytes, terminal_outcome)
      VALUES (?, ?, '/Films/Film (2024)/Film.mkv', ?, ?, ?, ?, ?, 4000, ?, ?)`);
    // Each handoff leaves a transport run under its own id (no QC); the reporter run carries the evidence.
    run.run("run-1", mediaId, "failed", "2026-10-05T10:00:00Z", "2026-10-05T11:00:00Z", "2026-10-05T10:00:00Z", "2026-10-05T11:00:00Z", null, "failed");
    run.run("run-2", mediaId, "completed", "2026-10-06T10:00:00Z", "2026-10-06T12:01:00Z", "2026-10-06T10:00:00Z", "2026-10-06T12:01:00Z", null, "completed");
    run.run("flow-1", mediaId, "failed", "2026-10-05T10:05:00Z", "2026-10-05T11:00:00Z", "2026-10-05T10:05:00Z", "2026-10-05T11:00:00Z", null, "failed");
    run.run("flow-2", mediaId, "completed", "2026-10-06T10:05:00Z", "2026-10-06T12:00:00Z", "2026-10-06T10:05:00Z", "2026-10-06T12:00:00Z", 1000, "completed");
    db.prepare("INSERT INTO quality_comparisons(external_run_id, metric, model, model_version, mean_score, threshold, passed, created_at) VALUES ('flow-2', 'XPSNR', 'xpsnr', '1', 43.21, 42, 1, '2026-10-06T11:58:00Z')").run();
    db.prepare("INSERT INTO stream_validations(external_run_id, hdr_metadata_passed, audio_passed, subtitles_passed, container_passed, details, created_at) VALUES ('flow-2', 1, 1, 1, 1, '{}', '2026-10-06T11:59:00Z')").run();

    const timeline = createMediaTimelineReader(db).timeline(mediaId)!;
    expect(timeline.events.map((event) => `${event.stage}:${event.title}`)).toEqual([
      "import:Geïmporteerd in de bibliotheek",
      "audit:Bronanalyse: klaar voor omzetting",
      "queue:Aangeboden aan Tdarr (overdracht #1)",
      "encode:Omzetting gestart",
      "queue:Tdarr: overdracht mislukt",
      "final:Omzetting mislukt",
      "queue:Aangeboden aan Tdarr (overdracht #2)",
      "encode:Omzetting gestart",
      "qc:Kwaliteitscontrole geslaagd",
      "qc:Streamcontrole geslaagd",
      "queue:Tdarr: verwerking afgerond",
      "final:Omgezet naar AV1",
    ]);
    expect(timeline.events.find((event) => event.title === "Tdarr: overdracht mislukt")?.detail).toBe("De encoder of mediaverwerking is technisch mislukt.");
    expect(timeline.events.at(-1)).toMatchObject({ tone: "good", detail: "75% kleiner dan de bron." });
    expect(createMediaTimelineReader(db).timeline(99_999)).toBeNull();
  });

  it("never calls a Tdarr completion a conversion without quality evidence", () => {
    const { db, mediaId } = setup();
    db.prepare(`INSERT INTO transcode_runs(external_run_id, media_id, source_path, state, started_at, completed_at, created_at, updated_at, terminal_outcome)
      VALUES ('flow-2', ?, '/Films/Film (2024)/Film.mkv', 'completed', '2026-10-06T10:05:00Z', '2026-10-06T12:00:00Z', '2026-10-06T10:00:00Z', '2026-10-06T12:00:00Z', 'completed')`).run(mediaId);
    const final = createMediaTimelineReader(db).timeline(mediaId)!.events.filter((event) => event.stage === "final");
    expect(final).toEqual([expect.objectContaining({ title: "Tdarr klaar; kwaliteitsoordeel ontbreekt", tone: "neutral" })]);
  });
});
