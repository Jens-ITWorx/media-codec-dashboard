import { afterEach, expect, it } from "vitest";
import { createDatabaseConnection } from "../db/connection";
import { runMigrations } from "../db/migrate";
import { createMediaRepository } from "../repositories/mediaRepository";
import { createOperationsRepository } from "../repositories/operationsRepository";

const cleanup: Array<() => void> = [];
afterEach(() => cleanup.splice(0).forEach(close => close()));
function fixture() {
  const db = createDatabaseConnection(":memory:"); runMigrations(db); cleanup.push(() => db.close());
  const media = createMediaRepository(db), operations = createOperationsRepository(db);
  const record = { source: "radarr" as const, mediaType: "movie" as const, title: "Shared title", secondaryTitle: null,
    codecRaw: "HEVC", codecNormalized: "h265" as const, status: "non-av1" as const, resolution: "2160p", sizeBytes: 1000,
    path: "/Films/one.mkv", posterUrl: "https://image.tmdb.org/t/p/w500/one.jpg", qualityProfile: "Bluray", externalMediaId: "one",
    updatedAt: "2026-10-11T10:00:00Z", lastImportedAt: "2026-10-10T10:00:00Z" };
  media.upsertMany([record]);
  db.prepare(`INSERT INTO conversion_batches(batch_id,selection_hash,media_ids_json,status,created_at,updated_at,idempotency_key)
    VALUES ('batch','hash','[1]','submitted','2026-10-11T12:00:00Z','2026-10-11T12:00:00Z','key')`).run();
  operations.saveTdarrQueueItems([{ batchId: "batch", mediaId: 1, externalRunId: "queue-run", sourcePath: record.path,
    tdarrPath: `/mnt${record.path}`, tdarrLibraryId: "films", tdarrLibraryName: "Films", sourceSizeBytes: 1000,
    submittedAt: "2026-10-11T12:00:00Z" }]);
  db.prepare(`INSERT INTO transcode_runs(external_run_id,media_id,source_path,state,source_size_bytes,source_imported_at,created_at,updated_at)
    VALUES ('queue-run',1,?,'queued',1000,?,'2026-10-11T12:00:00Z','2026-10-11T12:00:00Z')`).run(record.path, record.lastImportedAt);
  return { db, media, operations, record };
}

it("projects artwork for the exact queue identity without writes in both queue views", () => {
  const { db, operations, record } = fixture();
  const changes = db.prepare("SELECT total_changes() AS n").get();
  const artwork = { mediaId: 1, path: record.path, posterUrl: record.posterUrl };
  expect(operations.listTdarrQueueItems()[0]?.artwork).toEqual(artwork);
  expect(operations.listActiveTdarrQueueItems()[0]?.artwork).toEqual(artwork);
  expect(db.prepare("SELECT total_changes() AS n").get()).toEqual(changes);
});

it.each([
  "UPDATE media_items SET size_bytes=2000",
  "UPDATE media_items SET last_imported_at='2026-10-12T00:00:00Z'",
  "UPDATE media_items SET path='/Films/replacement.mkv'",
  "UPDATE transcode_runs SET media_id=NULL",
  "UPDATE transcode_runs SET source_imported_at=NULL",
  "UPDATE transcode_runs SET source_path='/Films/another.mkv'",
  "UPDATE tdarr_queue_items SET source_size_bytes=NULL",
  "DELETE FROM transcode_runs",
])("withholds artwork for changed or unproven identity: %s", sql => {
  const { db, operations } = fixture(); db.exec(sql);
  expect(operations.listTdarrQueueItems()[0]?.artwork).toBeNull();
  expect(operations.listActiveTdarrQueueItems()[0]?.artwork).toBeNull();
});

it("never matches title and withholds conflicting physical aliases", () => {
  const { media, operations, record } = fixture();
  media.upsertMany([{ ...record, externalMediaId: "other", path: "/Films/other.mkv", posterUrl: "https://image.tmdb.org/t/p/w500/other.jpg" }]);
  expect(operations.listTdarrQueueItems()[0]?.artwork?.posterUrl).toBe(record.posterUrl);
  media.upsertMany([{ ...record, source: "sonarr", externalMediaId: "alias", posterUrl: "https://image.tmdb.org/t/p/w500/alias.jpg" }]);
  expect(operations.listTdarrQueueItems()[0]?.artwork).toBeNull();
});
